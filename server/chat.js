// Chat logic: storing the user message, running the upstream request as a
// job, storing the answer, or removing the user message on stop/error.
// Tool loop (step 25): when the answer asks for tool calls they are run,
// the round (assistant message + one tool message per call) is stored at
// once and the request is sent again, at most maxToolRounds times.
// Indexes given to pages and sockets are display indexes (one displayed
// message per exchange, see views/messages.js); storage indexes stay here.
// Independent of sockets: results are pushed through notify(), which sends a
// message (built per socket, for its language) to every socket subscribed to
// the conversation.

import { randomUUID } from 'node:crypto';
import {
  renderMessageAt, renderError, displayOptions, liveTexts, liveBlockCounts, renderLiveBlocks, renderLiveMessage,
  displayGroups, displayCount, displayIndexOf,
} from './views/messages.js';
import { LlmError } from './llm.js';
import { layoutTitle, conversationOptionsLabel } from './views/layout.js';
import { effectiveSettings } from './parameters.js';
import { tokenPricing } from './models.js';
import { snapshotOf } from './system-prompts.js';
import { unsupportedKinds, attachmentIds, clientAttachment } from './attachments.js';
import { isValidId } from './storage/index.js';
import { extractGenerated } from './generated.js';
import { DEFAULTS, serverToolsEnabled } from './config.js';
import { findProvider, modelRef } from './providers.js';
import { createTitler, addTitleUsage, AUTO_TITLE_MAX_LENGTH } from './titles.js';
import { createWorkspace, DEFAULT_WORKSPACE } from './workspace.js';
import { createToolRunner, toolDefinitions, toolsPrompt, accessOf, notRunResult } from './tools.js';
import { extractCitations } from './citations.js';

/**
 * Tool calls of an answer that can be run (a function name). Calls without
 * an id get one (written into the message, so the stored assistant message
 * and the tool results match).
 */
export function toolCallsOf(message) {
  if (!Array.isArray(message?.tool_calls)) return [];
  return message.tool_calls.filter((call, i) => {
    if (!call || typeof call !== 'object' || typeof call.function?.name !== 'string' || !call.function.name) return false;
    if (typeof call.id !== 'string' || !call.id) call.id = `call_${i}_${randomUUID().slice(0, 8)}`;
    if (!call.type) call.type = 'function';
    return true;
  });
}

/** Number of displayed answers (groups that are not a user message). */
const answerCount = (messages) => displayGroups(messages).filter((g) => messages[g.start].role !== 'user').length;

/**
 * Output modalities to ask for: only for a model listing image output
 * (OpenRouter: modalities ["image", "text"]) or audio output (["text",
 * "audio"]; only when streaming: OpenRouter returns audio only then).
 */
export function requestModalities(model, { audio = false } = {}) {
  const out = Array.isArray(model?.outputModalities) ? model.outputModalities : [];
  if (out.includes('image')) return out.includes('text') ? ['image', 'text'] : ['image'];
  if (audio && out.includes('audio')) return out.includes('text') ? ['text', 'audio'] : ['audio'];
  return null;
}


export class ChatError extends Error {
  /**
   * code: invalid_request | not_found | busy | too_long | empty_title |
   * unknown_prompt | too_many_attachments | attachments_too_large |
   * attachment_not_found | unsupported_attachment | title_disabled |
   * provider_unavailable (provider of the model renamed, removed or without
   * its key) | no_message (nothing to make a title from) | title_failed
   */
  constructor(code, message = code) {
    super(message);
    this.name = 'ChatError';
    this.code = code;
  }
}

/** Title from the first words of a message. */
export function makeTitle(text, maxWords = 8, maxLength = 80) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let title = words.slice(0, maxWords).join(' ');
  let truncated = words.length > maxWords;
  if (title.length > maxLength) {
    title = title.slice(0, maxLength).trimEnd();
    truncated = true;
  }
  return truncated ? `${title}…` : title;
}

/**
 * A conversation ending with a user message while no job is pending was
 * interrupted by a server crash or a hard kill (a clean shutdown removes the
 * message, like stop). Remove that message, as stop would have done; its
 * attachments go back to the pending area (listed again near the prompt).
 * @returns {Promise<{text: string|null, attachments: Array}|null>} what
 *   was removed, or null
 */
export async function repairInterrupted(storage, jobs, conversation) {
  const last = conversation.messages.at(-1);
  if (!last || last.role !== 'user' || jobs?.isPending(conversation.id) !== false) return null;
  conversation.messages.pop();
  conversation.updatedAt = conversation.messages.at(-1)?.date ?? conversation.createdAt;
  await storage.saveConversation(conversation);
  const attachments = await releaseOf(storage, conversation.id, last);
  return { text: typeof last.content === 'string' ? last.content : null, attachments };
}

/** Move the attachments of a removed user message back to pending. */
async function releaseOf(storage, conversationId, message) {
  const ids = Array.isArray(message.attachments) ? message.attachments.map((a) => a.id) : [];
  if (!ids.length || !storage.releaseAttachments) return [];
  try {
    return await storage.releaseAttachments(conversationId, ids);
  } catch (err) {
    console.error(`Chat: cannot release the attachments of ${conversationId}:`, err.message);
    return [];
  }
}

/** Stored form of an attachment in a message. */
const storedAttachment = ({ id, name, type, size, kind }) => ({ id, name, type, size, kind });

export function defaultSettings(config) {
  return { ...modelRef(config, null), temperature: null, maxTokens: null, reasoningEffort: null, workspaceAccess: 'none', webAccess: false, conversationsAccess: false };
}

/** Stored settings completed with the defaults (provider and model go together). */
export function withDefaultSettings(config, stored) {
  return { ...defaultSettings(config), ...stored, ...modelRef(config, stored) };
}

/**
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.storage
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {{complete: Function}} deps.llm
 * @param {(conversationId: string, build: (ctx) => object) => void} deps.notify
 * @param {{peek(ref): object|null}} [deps.models] models in memory: parameters
 *   the model does not accept are not sent
 * @param {(message: object) => void} [deps.notifyAll] message for every
 *   socket (workspace changes)
 * @param {object} [deps.workspace] createWorkspace() instance (created here
 *   when absent)
 */
export function createChat({ config, storage, jobs, llm, notify, models = null, notifyAll = () => {}, workspace: givenWorkspace = null }) {
  const display = displayOptions(config);
  const locks = new Map(); // conversationId -> tail promise
  const finishing = new Set(); // promises of jobs not fully handled yet
  const maxAttachments = config.maxAttachments ?? DEFAULTS.maxAttachments;
  const maxAttachmentsTotalSize = config.maxAttachmentsTotalSize ?? DEFAULTS.maxAttachmentsTotalSize;
  const maxMessageLength = config.maxMessageLength ?? DEFAULTS.maxMessageLength;
  const maxTitleLength = config.maxTitleLength ?? DEFAULTS.maxTitleLength;
  const streaming = config.stream ?? DEFAULTS.stream;
  const keepPartialAnswer = config.keepPartialAnswer ?? DEFAULTS.keepPartialAnswer;
  // Progressive display (step 23): conversationId -> {index, message (live,
  // rebuilt by llm.js), sent: block counts already published, timer, last}.
  const streamToBrowser = streaming && (config.streamToBrowser ?? DEFAULTS.streamToBrowser);
  const liveInterval = config.streamToBrowserIntervalMs ?? DEFAULTS.streamToBrowserIntervalMs;
  const live = new Map();
  const titler = createTitler({ config, llm, models });
  const titleRequests = new Set(); // AbortControllers of running title requests
  const maxToolRounds = config.maxToolRounds ?? DEFAULTS.maxToolRounds;
  // Workspace changes (model tools now, pages in step 26) are pushed to
  // every socket.
  const workspace = givenWorkspace ?? createWorkspace({
    storage, config, onChange: (change) => notifyAll({ type: 'workspace', ...change }),
  });
  const toolRunner = createToolRunner({
    workspace,
    config,
    conversations: {
      list: (options) => storage.listConversations(options),
      get: (conversationId) => storage.getConversation(conversationId),
      rename: (conversationId, title) => rename(conversationId, title),
    },
  });

  /** New output of a streamed answer: publish at most every liveInterval. */
  function progress(id, message) {
    const entry = live.get(id);
    if (!entry) return;
    entry.message = message;
    if (entry.timer) return;
    entry.timer = setTimeout(() => publishLive(id), Math.max(0, entry.last + liveInterval - Date.now()));
    entry.timer.unref?.();
  }

  /**
   * Publish the blocks completed since the last time (`partial`); nothing
   * when no block was completed. Blocks are never re-sent or changed.
   */
  function publishLive(id) {
    const entry = live.get(id);
    if (!entry) return;
    entry.timer = null;
    entry.last = Date.now();
    const texts = liveTexts(entry.message);
    const counts = liveBlockCounts(texts, display);
    if (counts.content <= entry.sent.content && counts.reasoning <= entry.sent.reasoning) return;
    const from = entry.sent;
    entry.sent = counts;
    const cache = new Map(); // rendered once per language
    notify(id, (ctx) => {
      if (!cache.has(ctx.locale)) cache.set(ctx.locale, renderLiveBlocks(ctx, texts, entry.index, from, display));
      return { type: 'partial', conversationId: id, index: entry.index, continued: entry.continued, ...cache.get(ctx.locale) };
    });
  }

  function endLive(id) {
    const entry = live.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    live.delete(id);
  }

  /**
   * Answer being streamed, for a page or a socket catching up (hello):
   * every complete block so far. Null when none (or option off).
   * @param {'blocks'|'html'} [as] blocks (`partial` message fields) or the
   *   whole #answer-in-progress markup
   */
  function liveAnswer(id, ctx, as = 'blocks') {
    const entry = live.get(id);
    if (!entry?.message) return null;
    const texts = liveTexts(entry.message);
    if (as === 'html') {
      const counts = liveBlockCounts(texts, display);
      if (!counts.content && !counts.reasoning) return null;
      return { index: entry.index, html: renderLiveMessage(ctx, texts, entry.index, { ...display, continued: entry.continued }) };
    }
    return { index: entry.index, continued: entry.continued, ...renderLiveBlocks(ctx, texts, entry.index, undefined, display) };
  }

  /** Contents of every attachment of the messages: id -> Buffer (missing: absent). */
  async function loadFiles(conversationId, messages) {
    const files = new Map();
    for (const id of attachmentIds(messages)) {
      const data = await storage.getAttachmentData(conversationId, id);
      if (data) files.set(id, data);
    }
    return files;
  }

  /** Run fn() after previous operations on the same conversation. */
  function withLock(id, fn) {
    const previous = locks.get(id) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => {});
    locks.set(id, tail);
    tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return run;
  }

  /**
   * Store a user message and start the upstream request.
   * @param {object} params {conversationId: string|null, text, attachments:
   *   ids of pending uploads (the text may then be empty)}
   * @returns {Promise<{conversation, created: boolean, index: number}>}
   *   index: display index of the user message
   * @throws {ChatError}
   */
  async function send({ conversationId, text, attachments = [] }) {
    if (!Array.isArray(attachments) || !attachments.every(isValidId) || new Set(attachments).size !== attachments.length) {
      throw new ChatError('invalid_request');
    }
    if (attachments.length > maxAttachments) throw new ChatError('too_many_attachments');
    if (typeof text !== 'string' || (!text.trim() && !attachments.length)) throw new ChatError('invalid_request', 'Empty message');
    if (text.length > maxMessageLength) throw new ChatError('too_long');
    if (conversationId !== null && typeof conversationId !== 'string') throw new ChatError('invalid_request');

    const created = conversationId === null;
    const id = created ? randomUUID() : conversationId;
    return withLock(id, async () => {
      const now = new Date().toISOString();
      let conversation;
      if (created) {
        // The last used system prompt is copied in (none if it was deleted).
        const { systemPromptId = null, ...last } = (await storage.getLastSettings()) ?? {};
        conversation = {
          id,
          title: '', // set below (may come from the file names)
          createdAt: now,
          updatedAt: now,
          settings: withDefaultSettings(config, last),
          systemPrompt: systemPromptId ? snapshotOf(await storage.getSystemPrompt(systemPromptId)) : null,
          messages: [],
        };
      } else {
        conversation = await storage.getConversation(id);
        if (!conversation) throw new ChatError('not_found');
        if (jobs.isPending(id)) throw new ChatError('busy');
      }
      const ref = modelRef(config, conversation.settings);
      const provider = findProvider(config, ref.provider);
      if (!provider) throw new ChatError('provider_unavailable');
      const model = models?.peek(ref) ?? null;

      // Attachments: uploaded (pending), readable by the model (when its
      // input modalities are known), then moved to the conversation.
      const metas = [];
      for (const attachmentId of attachments) {
        const meta = await storage.getAttachment(null, attachmentId);
        if (!meta) throw new ChatError('attachment_not_found');
        metas.push(meta);
      }
      if (metas.reduce((sum, m) => sum + (m.size ?? 0), 0) > maxAttachmentsTotalSize) {
        throw new ChatError('attachments_too_large');
      }
      if (unsupportedKinds(metas, model?.inputModalities).length) {
        throw new ChatError('unsupported_attachment');
      }
      if (metas.length) {
        try {
          await storage.claimAttachments(id, attachments);
        } catch {
          throw new ChatError('attachment_not_found'); // e.g. sent from another tab meanwhile
        }
      }
      if (created) {
        conversation.title = makeTitle(text.trim() ? text : metas.map((m) => m.name).join(' '), config.titleWords, Math.min(AUTO_TITLE_MAX_LENGTH, maxTitleLength));
        conversation.titleSource = 'words';
      }

      const userMessage = { role: 'user', content: text, date: now };
      if (metas.length) userMessage.attachments = metas.map(storedAttachment);
      conversation.messages.push(userMessage);
      conversation.updatedAt = now;
      await storage.saveConversation(conversation);
      const index = conversation.messages.length - 1;
      const displayIndex = displayCount(conversation.messages) - 1;

      // OpenRouter server tools (step 27): web access, date.
      const serverTools = serverToolsEnabled(provider);
      const settings = effectiveSettings(conversation.settings, model, { serverTools });
      // Tools: only with an access and a model supporting them; the system
      // prompt sent then says what the accesses give (workspace,
      // conversations, web).
      const access = accessOf(settings, serverTools);
      const tools = toolDefinitions(access, config);
      const baseSystem = conversation.systemPrompt?.content ?? null;
      const systemPrompt = tools ? [baseSystem, toolsPrompt(access)].filter((s) => typeof s === 'string' && s.trim()).join('\n\n') : baseSystem;
      const request = {
        ...ref,
        messages: conversation.messages,
        systemPrompt,
        settings,
        sessionId: conversation.id,
        // Cost computed from the model prices when the answer has no usage.cost.
        pricing: tokenPricing(model),
        modalities: requestModalities(model, { audio: streaming }),
        audio: { voice: config.audioVoice ?? DEFAULTS.audioVoice, format: config.audioFormat ?? DEFAULTS.audioFormat },
        maxToolCalls: config.maxServerToolCalls ?? DEFAULTS.maxServerToolCalls,
      };
      const systemPromptName = conversation.systemPrompt?.name ?? null;
      if (streamToBrowser) live.set(id, { index: displayIndex + 1, message: null, sent: { content: 0, reasoning: 0 }, timer: null, last: 0, continued: false });
      const onProgress = streamToBrowser ? (message) => progress(id, message) : null;
      const turn = { index, userMessage, systemPromptName, request, tools, access, onProgress };
      const done = jobs.start(id, (signal) => runTurn(id, turn, signal))
        .then((end) => withLock(id, () => finish(id, turn, end)))
        .catch((err) => console.error(`Chat: cannot finish request of ${id}:`, err));
      finishing.add(done);
      done.finally(() => finishing.delete(done));

      return { conversation, created, index: displayIndex };
    });
  }

  /**
   * The upstream requests of one turn: one, or several with tools (each
   * round stored as soon as it is done). Stop is checked between tool calls
   * (calls not run get a "not run" result, so the stored round stays valid)
   * and after each round.
   * @returns {Promise<object>} result of the last request (llm.complete)
   */
  async function runTurn(id, turn, signal) {
    const messages = [...turn.request.messages];
    const files = await loadFiles(id, messages);
    for (let round = 1; ; round++) {
      const last = round >= maxToolRounds;
      const r = await llm.complete({
        ...turn.request, messages, files, tools: turn.tools, toolChoice: turn.tools && last ? 'none' : null,
      }, signal, { onProgress: turn.onProgress });
      const calls = turn.tools && !last ? toolCallsOf(r.message) : [];
      if (!calls.length) return r;
      const results = [];
      for (const call of calls) {
        results.push(signal.aborted ? notRunResult(call) : await toolRunner.run(call, { access: turn.access, workspaceId: DEFAULT_WORKSPACE, conversationId: id }));
      }
      const stored = await withLock(id, () => storeRound(id, turn, r, calls, results));
      if (!stored) throw new LlmError('aborted', 'The conversation no longer exists');
      messages.push(...stored);
      for (const m of stored) {
        for (const g of [...(m.generated ?? []), ...(m.reasoningData ?? [])]) {
          const data = await storage.getAttachmentData(id, g.id);
          if (data) files.set(g.id, data);
        }
      }
      if (signal.aborted) throw new LlmError('aborted', 'Request stopped');
    }
  }

  /** Stored assistant message of a result (raw message as returned). */
  async function assistantRecord(id, r, systemPromptName, { incomplete = null } = {}) {
    const stored = await storeGenerated(id, r.message);
    const { generated, dropped, reasoningData } = stored;
    // Web citations (step 27) are kept apart: shown as "Sources", never re-sent.
    const { raw, citations } = extractCitations(stored.raw);
    const answer = {
      role: 'assistant',
      date: new Date().toISOString(),
      raw,
      model: r.model,
      provider: r.provider,
      providerName: r.providerName,
      systemPromptName,
      usage: r.usage,
      cost: r.cost,
      finishReason: r.finishReason,
      durationMs: r.durationMs,
    };
    if (typeof r.firstTokenMs === 'number') answer.firstTokenMs = r.firstTokenMs;
    if (incomplete) answer.incomplete = incomplete;
    if (generated.length) answer.generated = generated;
    if (dropped) answer.droppedFiles = dropped;
    if (reasoningData.length) answer.reasoningData = reasoningData;
    if (citations.length) answer.citations = citations;
    return answer;
  }

  /**
   * Store a finished tool round (assistant message with its tool_calls, then
   * one tool message per call) and push it (`round`: the displayed message
   * of the exchange so far). The answer being streamed starts again empty,
   * after the message (continued).
   * @returns {Promise<Array|null>} the stored messages, null when the
   *   conversation or its user message is gone
   */
  async function storeRound(id, turn, r, calls, results) {
    const conversation = await storage.getConversation(id);
    const user = conversation?.messages[turn.index];
    if (!user || user.role !== 'user' || user.date !== turn.userMessage.date) return null;
    const answer = await assistantRecord(id, r, turn.systemPromptName);
    const date = new Date().toISOString();
    const toolMessages = calls.map((call, i) => ({
      role: 'tool',
      date,
      tool_call_id: call.id,
      content: results[i].content,
      tool: { name: call.function.name, action: results[i].action, error: results[i].error },
    }));
    conversation.messages.push(answer, ...toolMessages);
    conversation.updatedAt = date;
    await storage.saveConversation(conversation);
    const entry = live.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      Object.assign(entry, { message: null, sent: { content: 0, reasoning: 0 }, timer: null, continued: true });
    }
    const index = displayCount(conversation.messages) - 1;
    notify(id, (ctx) => ({
      type: 'round', conversationId: id, index, messageCount: index + 1, storedCount: conversation.messages.length,
      html: String(renderMessageAt(ctx, conversation.messages, index, { ...display, conversationId: id, inProgress: true })),
    }));
    return [answer, ...toolMessages];
  }

  /**
   * Remove the unanswered user message (stop/error); its attachments go
   * back to pending.
   * @returns {Promise<Array|null>} released attachments, null if not removed
   */
  async function removeUserMessage(conversation, index, userMessage) {
    const m = conversation.messages[index];
    if (!m || m.role !== 'user' || m.date !== userMessage.date || index !== conversation.messages.length - 1) return null;
    conversation.messages.splice(index, 1);
    conversation.updatedAt = conversation.messages.at(-1)?.date ?? conversation.createdAt;
    await storage.saveConversation(conversation);
    return releaseOf(storage, conversation.id, m);
  }

  /**
   * Store the files generated in an answer (attachment storage, moved to
   * the conversation at once). Files that cannot be kept are counted.
   * Large encrypted reasoning blocks go to the same storage
   * (`reasoningData`); one that cannot be stored stays in raw.
   * @returns {Promise<{raw, generated: Array, dropped: number, reasoningData: Array<{id, index, size}>}>}
   */
  async function storeGenerated(id, message) {
    const { raw, files, dropped, reasoning } = extractGenerated(message, { maxSize: config.maxGeneratedFileSize ?? 20 * 1024 * 1024 });
    const reasoningData = [];
    for (const block of reasoning) {
      try {
        const meta = await storage.saveAttachment({ name: `reasoning-${block.index}.txt`, type: 'text/plain', kind: 'reasoning', data: block.data });
        await storage.claimAttachments(id, [meta.id]);
        reasoningData.push({ id: meta.id, index: block.index, size: meta.size });
      } catch (err) {
        console.error(`Chat: cannot store a reasoning block of ${id}:`, err.message);
        raw.reasoning_details[block.index] = { ...raw.reasoning_details[block.index], data: block.data.toString('utf8') };
      }
    }
    for (const d of dropped) console.warn(`Chat: generated ${d.kind} of ${id} not kept (${d.error}).`);
    let generated = [];
    let failed = 0;
    if (files.length) {
      try {
        const ids = [];
        for (const file of files) ids.push((await storage.saveAttachment(file)).id);
        generated = (await storage.claimAttachments(id, ids)).map(storedAttachment);
      } catch (err) {
        console.error(`Chat: cannot store the generated files of ${id}:`, err.message);
        failed = files.length - generated.length;
      }
    }
    return { raw, generated, dropped: dropped.length + failed, reasoningData };
  }

  /**
   * Store an answer (complete, or partial with `incomplete`) and notify the
   * subscribers (`answer`; a partial answer after an error also carries
   * the error block in `errorHtml`).
   * @param {object} r result of llm.complete() (or LlmError.partial)
   * @param {object} [options] {incomplete: 'stopped' | 'error', error: error JSON}
   */
  async function storeAnswer(id, conversation, r, systemPromptName, { incomplete = null, error = null } = {}) {
    // Tool calls not run (no tools sent, or last round of a tool loop) are
    // dropped: an assistant message with tool_calls must be followed by
    // their results in the next requests.
    let result = r;
    const ignored = Array.isArray(r.message?.tool_calls) ? r.message.tool_calls.length : 0;
    if (ignored) {
      const message = { ...r.message };
      delete message.tool_calls;
      result = { ...r, message };
    }
    const answer = await assistantRecord(id, result, systemPromptName, { incomplete });
    if (ignored) answer.ignoredToolCalls = ignored;
    conversation.messages.push(answer);
    conversation.updatedAt = answer.date;
    try {
      await storage.saveConversation(conversation);
    } catch (err) {
      console.error(`Chat: cannot store the answer of ${id}:`, err);
      notify(id, (ctx) => ({
        type: 'error', conversationId: id, removedIndex: null, text: null,
        html: String(renderError(ctx, { kind: 'internal', message: err.message })),
      }));
      return;
    }
    const answerIndex = displayCount(conversation.messages) - 1;
    notify(id, (ctx) => ({
      type: 'answer', conversationId: id, index: answerIndex,
      messageCount: answerIndex + 1, storedCount: conversation.messages.length,
      html: String(renderMessageAt(ctx, conversation.messages, answerIndex, { ...display, conversationId: id })),
      ...(incomplete ? { incomplete } : {}),
      ...(error ? { errorHtml: String(renderError(ctx, error)) } : {}),
    }));
    // First answer of a conversation still titled with its first words: a
    // title is asked for in the background (never blocks the next message).
    if (titler.enabled && (conversation.titleSource ?? 'words') === 'words'
      && answerCount(conversation.messages) === 1) {
      generateTitle(id, { force: false }).catch((err) => {
        console.warn(`Chat: no generated title for ${id}: ${err.cause?.message ?? err.message}`);
      });
    }
  }

  /** Title request for a conversation's first user message (no lock held while waiting). */
  async function requestTitle(conversation) {
    const first = conversation.messages.find((m) => m.role === 'user');
    if (!first) throw new ChatError('no_message');
    const controller = new AbortController();
    titleRequests.add(controller);
    try {
      return await titler.generate(first, controller.signal);
    } finally {
      titleRequests.delete(controller);
    }
  }

  /**
   * Generate the title of a conversation with the title model (config
   * titleModel). The usage is added to conversation.titleUsage even when
   * the title is not applied. Automatic (force false): applied only while
   * the title still comes from the first words (titleSource "words",
   * checked when the result arrives: a rename meanwhile wins). Requested
   * by the user (force true): always applied. Applying it sets titleSource
   * "model" and notifies subscribers with `renamed` (+ titleGenerated);
   * updatedAt is kept.
   * @returns {Promise<{conversation, applied: boolean}>}
   * @throws {ChatError} invalid_request | title_disabled | not_found |
   *   no_message | title_failed (cause: the TitleError)
   */
  async function generateTitle(conversationId, { force = true } = {}) {
    if (typeof conversationId !== 'string') throw new ChatError('invalid_request');
    if (!titler.enabled) throw new ChatError('title_disabled');
    const current = await withLock(conversationId, () => storage.getConversation(conversationId));
    if (!current) throw new ChatError('not_found');
    let generated = null;
    let failure = null;
    try {
      generated = await requestTitle(current);
    } catch (err) {
      if (err instanceof ChatError) throw err;
      failure = err;
    }
    const result = generated?.result ?? failure?.result ?? null;
    return withLock(conversationId, async () => {
      const conversation = await storage.getConversation(conversationId);
      if (!conversation) throw new ChatError('not_found');
      const apply = Boolean(generated) && (force || (conversation.titleSource ?? 'words') === 'words');
      if (result) conversation.titleUsage = addTitleUsage(conversation.titleUsage, result);
      if (apply) {
        conversation.title = generated.title;
        conversation.titleSource = 'model';
      }
      if (result || apply) await storage.saveConversation(conversation);
      if (apply) {
        notify(conversationId, (ctx) => ({
          type: 'renamed', conversationId, title: conversation.title, titleGenerated: true,
          documentTitle: layoutTitle(ctx, conversation.title), optionsLabel: conversationOptionsLabel(ctx, conversation),
        }));
      }
      if (failure) {
        const error = new ChatError('title_failed', failure.message);
        error.cause = failure;
        throw error;
      }
      return { conversation, applied: apply };
    });
  }

  async function finish(id, { index, userMessage, systemPromptName }, end) {
    endLive(id);
    const conversation = await storage.getConversation(id);
    if (!conversation) return; // deleted meanwhile
    const text = userMessage.content;
    const user = conversation.messages[index];
    const ours = user?.role === 'user' && user.date === userMessage.date;
    // Tool rounds stored after the user message (step 25).
    const roundsKept = ours && conversation.messages.length - 1 > index;

    if (end.status === 'done') {
      await storeAnswer(id, conversation, end.result, systemPromptName);
      return;
    }

    const error = end.error instanceof LlmError
      ? end.error.toJSON()
      : { kind: 'internal', message: end.error?.message ?? String(end.error) };
    if (end.status === 'error' && !(end.error instanceof LlmError)) console.error(`Chat: request of ${id} failed:`, end.error);

    // Streamed answer stopped or failed after some output: kept, marked
    // incomplete, when the option is on and the question is still last.
    const partial = keepPartialAnswer && end.error instanceof LlmError ? end.error.partial : null;
    if (partial && ours) {
      const incomplete = end.status === 'stopped' ? 'stopped' : 'error';
      await storeAnswer(id, conversation, partial, systemPromptName, { incomplete, error: incomplete === 'error' ? error : null });
      return;
    }

    if (roundsKept) {
      // Error or stop after finished rounds: the question and the rounds
      // are kept, nothing goes back to the prompt.
      const shown = displayCount(conversation.messages) - 1;
      const groupOf = (ctx) => String(renderMessageAt(ctx, conversation.messages, shown, { ...display, conversationId: id }));
      notify(id, (ctx) => ({
        type: end.status === 'stopped' ? 'stopped' : 'error', conversationId: id, removedIndex: null, text: null, attachments: [],
        messageCount: shown + 1, storedCount: conversation.messages.length, index: shown, groupHtml: groupOf(ctx),
        ...(end.status === 'stopped' ? {} : { html: String(renderError(ctx, error)) }),
      }));
      return;
    }

    const userDisplayIndex = displayIndexOf(conversation.messages, index);
    const released = await removeUserMessage(conversation, index, userMessage);
    const removedIndex = released ? userDisplayIndex : null;
    const messageCount = displayCount(conversation.messages);
    const attachmentsOf = (ctx) => (released ?? []).map((meta) => clientAttachment(ctx, meta));
    if (end.status === 'stopped') {
      notify(id, (ctx) => ({
        type: 'stopped', conversationId: id, removedIndex, text, attachments: attachmentsOf(ctx), messageCount, storedCount: conversation.messages.length,
      }));
      return;
    }
    notify(id, (ctx) => ({
      type: 'error', conversationId: id, removedIndex, text, attachments: attachmentsOf(ctx), messageCount, storedCount: conversation.messages.length,
      html: String(renderError(ctx, error)),
    }));
  }

  /**
   * Load a conversation for display (page or hello), first repairing an
   * interrupted request (see repairInterrupted). Runs under the conversation
   * lock so it never sees a message stored by send() before its job starts.
   * @returns {Promise<{conversation, removedText: string|null, removedAttachments: Array}|null>}
   *   removedAttachments: metas back in the pending area
   */
  function loadForDisplay(id) {
    return withLock(id, async () => {
      const conversation = await storage.getConversation(id);
      if (!conversation) return null;
      const removed = await repairInterrupted(storage, jobs, conversation);
      return { conversation, removedText: removed?.text ?? null, removedAttachments: removed?.attachments ?? [] };
    });
  }

  /** Abort the pending request of a conversation. */
  function stop(conversationId) {
    return jobs.stop(conversationId);
  }

  /**
   * Displayed messages from display index `from` (catching up after a
   * reconnection).
   * @returns {Promise<{messageCount, storedCount, items: Array<{index, role}>, all: Array, groups: Array}>}
   *   all: every stored message; groups: displayGroups(all)
   */
  async function messagesFrom(conversationId, from) {
    const conversation = await storage.getConversation(conversationId);
    if (!conversation) throw new ChatError('not_found');
    const groups = displayGroups(conversation.messages);
    const start = Number.isInteger(from) && from >= 0 ? from : 0;
    return {
      messageCount: groups.length,
      storedCount: conversation.messages.length,
      items: groups.slice(start).map((g, i) => ({ index: start + i, role: conversation.messages[g.start].role === 'user' ? 'user' : 'assistant' })),
      all: conversation.messages,
      groups,
    };
  }

  /**
   * Rename a conversation (its updatedAt, i.e. its place in the list, is
   * kept). Subscribers are notified with `renamed`.
   * @returns {Promise<{conversation}>}
   * @throws {ChatError} invalid_request | empty_title | too_long | not_found
   */
  async function rename(conversationId, title) {
    if (typeof conversationId !== 'string' || typeof title !== 'string') throw new ChatError('invalid_request');
    const clean = title.replace(/\s+/g, ' ').trim();
    if (!clean) throw new ChatError('empty_title');
    if (clean.length > maxTitleLength) throw new ChatError('too_long');
    return withLock(conversationId, async () => {
      const conversation = await storage.getConversation(conversationId);
      if (!conversation) throw new ChatError('not_found');
      conversation.title = clean;
      conversation.titleSource = 'user';
      await storage.saveConversation(conversation);
      notify(conversationId, (ctx) => ({
        type: 'renamed', conversationId, title: clean,
        documentTitle: layoutTitle(ctx, clean), optionsLabel: conversationOptionsLabel(ctx, conversation),
      }));
      return { conversation };
    });
  }

  /**
   * Branch: a new conversation holding a copy of messages 0..index, the
   * settings and the system prompt snapshot of the original, which is not
   * changed (a pending request goes on; only stored messages are copied).
   * Placed first in the list (updatedAt = now). A copy ending with a user
   * message is repaired on display like an interrupted request: its text
   * goes back to the textarea (edit and resend).
   * @param {string} conversationId
   * @param {number} index display index (0-based) of the last copied
   *   message (an answer is copied with all its tool rounds)
   * @param {(title: string) => string} [titleOf] title of the branch from
   *   the original title (localised by the caller)
   * @returns {Promise<{conversation}>} the new conversation
   * @throws {ChatError} invalid_request | not_found (conversation or message)
   */
  async function branch(conversationId, index, titleOf = (title) => title) {
    if (typeof conversationId !== 'string' || !Number.isInteger(index) || index < 0) throw new ChatError('invalid_request');
    const original = await withLock(conversationId, () => storage.getConversation(conversationId));
    if (!original) throw new ChatError('not_found');
    const group = displayGroups(original.messages)[index];
    if (!group) throw new ChatError('invalid_request');
    const now = new Date().toISOString();
    const title = titleOf(original.title ?? '').slice(0, maxTitleLength);
    const conversation = {
      id: randomUUID(),
      title,
      titleSource: original.titleSource ?? 'words',
      createdAt: now,
      updatedAt: now,
      settings: structuredClone(original.settings ?? defaultSettings(config)),
      systemPrompt: structuredClone(original.systemPrompt ?? null),
      messages: structuredClone(original.messages.slice(0, group.end)),
    };
    await withLock(conversation.id, async () => {
      await storage.copyAttachments(original.id, conversation.id, attachmentIds(conversation.messages));
      await storage.saveConversation(conversation);
    });
    return { conversation };
  }

  /**
   * Delete a conversation, stopping its pending request first. Subscribers
   * are notified with `deleted`.
   * @throws {ChatError} invalid_request | not_found
   */
  async function remove(conversationId) {
    if (typeof conversationId !== 'string') throw new ChatError('invalid_request');
    jobs.stop(conversationId);
    return withLock(conversationId, async () => {
      const existed = await storage.deleteConversation(conversationId);
      await storage.deleteAttachments(conversationId);
      if (!existed) throw new ChatError('not_found');
      notify(conversationId, () => ({ type: 'deleted', conversationId }));
    });
  }

  /**
   * Change settings (e.g. {model}) of a conversation, or of the next new
   * conversation when conversationId is null. Either way they become the
   * last used settings, inherited by new conversations. Effective from the
   * next request (a pending one is not affected). Subscribers get
   * `settings {conversationId, settings, ...extra}`.
   * @param {string|null} conversationId
   * @param {object} patch validated by the caller
   * @param {object|((ctx) => object)} [extra] fields added to the push (e.g.
   *   modelName), or a function (ctx, settings) building them for each
   *   socket (its language)
   * @returns {Promise<object>} the new settings
   * @throws {ChatError} invalid_request | not_found
   */
  async function updateSettings(conversationId, patch, extra = {}) {
    if (conversationId !== null && typeof conversationId !== 'string') throw new ChatError('invalid_request');
    if (!patch || typeof patch !== 'object') throw new ChatError('invalid_request');
    if (conversationId === null) {
      const settings = { ...withDefaultSettings(config, await storage.getLastSettings()), ...patch };
      await storage.saveLastSettings(settings);
      return settings;
    }
    return withLock(conversationId, async () => {
      const conversation = await storage.getConversation(conversationId);
      if (!conversation) throw new ChatError('not_found');
      conversation.settings = { ...withDefaultSettings(config, conversation.settings), ...patch };
      await storage.saveConversation(conversation);
      await storage.saveLastSettings(lastSettingsOf(conversation));
      const settings = conversation.settings;
      notify(conversationId, (ctx) => ({ type: 'settings', conversationId, settings, ...(typeof extra === 'function' ? extra(ctx, settings) : extra) }));
      return conversation.settings;
    });
  }

  /** Last used settings: the conversation settings + its system prompt id. */
  function lastSettingsOf(conversation) {
    return { ...conversation.settings, systemPromptId: conversation.systemPrompt?.id ?? null };
  }

  /**
   * Choose the system prompt of a conversation (a copy is stored in it), or
   * of the next new conversation when conversationId is null; promptId null
   * means none. It also becomes the last used one. Effective from the next
   * request. Subscribers get `systemPrompt {conversationId}`.
   * @returns {Promise<object|null>} the snapshot (null for none)
   * @throws {ChatError} invalid_request | not_found | unknown_prompt
   */
  async function setSystemPrompt(conversationId, promptId) {
    if (conversationId !== null && typeof conversationId !== 'string') throw new ChatError('invalid_request');
    if (promptId !== null && typeof promptId !== 'string') throw new ChatError('invalid_request');
    const prompt = promptId === null ? null : await storage.getSystemPrompt(promptId);
    if (promptId !== null && !prompt) throw new ChatError('unknown_prompt');
    if (conversationId === null) {
      const settings = { ...withDefaultSettings(config, await storage.getLastSettings()), systemPromptId: promptId };
      await storage.saveLastSettings(settings);
      return snapshotOf(prompt);
    }
    return withLock(conversationId, async () => {
      const conversation = await storage.getConversation(conversationId);
      if (!conversation) throw new ChatError('not_found');
      conversation.systemPrompt = snapshotOf(prompt);
      await storage.saveConversation(conversation);
      await storage.saveLastSettings(lastSettingsOf(conversation));
      notify(conversationId, () => ({ type: 'systemPrompt', conversationId }));
      return conversation.systemPrompt;
    });
  }

  /**
   * Replace the copy of a conversation's system prompt with the current
   * version of its original. Subscribers get `systemPrompt {conversationId}`.
   * @returns {Promise<object>} the new snapshot
   * @throws {ChatError} invalid_request | not_found | unknown_prompt (no
   *   prompt, or its original was deleted)
   */
  async function applySystemPromptUpdate(conversationId) {
    if (typeof conversationId !== 'string') throw new ChatError('invalid_request');
    return withLock(conversationId, async () => {
      const conversation = await storage.getConversation(conversationId);
      if (!conversation) throw new ChatError('not_found');
      const original = conversation.systemPrompt?.id ? await storage.getSystemPrompt(conversation.systemPrompt.id) : null;
      if (!original) throw new ChatError('unknown_prompt');
      conversation.systemPrompt = snapshotOf(original);
      await storage.saveConversation(conversation);
      notify(conversationId, () => ({ type: 'systemPrompt', conversationId }));
      return conversation.systemPrompt;
    });
  }

  /** Settings shown on the new conversation page (what send() will use). */
  async function newConversationSettings() {
    return withDefaultSettings(config, await storage.getLastSettings());
  }

  /** Stop every job and wait until stop handling (message removal) is done. */
  async function shutdown(timeoutMs = 3000) {
    jobs.stopAll();
    for (const controller of titleRequests) controller.abort();
    await Promise.race([
      Promise.allSettled([...finishing]),
      new Promise((resolve) => setTimeout(resolve, timeoutMs).unref()),
    ]);
  }

  return {
    workspace, send, stop, liveAnswer, rename, generateTitle, titleEnabled: titler.enabled, remove, branch, updateSettings, setSystemPrompt, applySystemPromptUpdate, newConversationSettings, messagesFrom, loadForDisplay, shutdown,
  };
}
