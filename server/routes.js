// HTTP routes (pages and form endpoints).

import express from 'express';
import { layout, sidebar, conversationTitle, layoutTitle, conversationOptionsLabel } from './views/layout.js';
import { conversationTotals, contextLengthFor } from './totals.js';
import { conversationBody, notFoundBody, errorBody, deleteConfirmBody, renameBody, generateTitleBody } from './views/pages.js';
import { LANG_COOKIE } from './i18n.js';
import { paginate } from './pagination.js';
import { displayOptions, formatNumber, displayGroups } from './views/messages.js';
import { buildUrl } from './views/pagination.js';
import { ChatError } from './chat.js';
import { isValidId } from './storage/index.js';
import { modelLine, modelFragment, modelPageBody } from './views/models.js';
import { parseModelFilters, filterModels } from './models.js';
import { balanceBody } from './views/balance.js';
import { parametersLine, parametersForm, parametersPageBody, parametersSummary } from './views/parameters.js';
import { parseParametersForm, effectiveSettings } from './parameters.js';
import { exportConversation, exportFileName } from './export.js';
import { findProvider, modelRef, parseModelKey, providerNames } from './providers.js';
import { html } from './views/html.js';
import {
  systemPromptArea, systemPromptList, systemPromptPageBody, systemPromptForm, systemPromptDeleteForm,
} from './views/system-prompts.js';
import { isModified, parseSystemPromptForm } from './system-prompts.js';
import { cleanFileName, detectKind, clientAttachment, formatSize, decodeText } from './attachments.js';
import { DEFAULTS, serverToolsEnabled } from './config.js';
import { WorkspaceError, DEFAULT_WORKSPACE, toWorkspaceName, isTextData } from './workspace.js';
import {
  filesBody, fileDialogs, fileRenameBody, fileDeleteBody, workspaceErrorText, fileLinkId,
} from './views/files.js';

const ONE_YEAR_SECONDS = 365 * 24 * 3600;
const DEFAULT_CONVERSATIONS_PER_PAGE = 25;
const DEFAULT_MESSAGES_PER_PAGE = 20;
const FILES_PER_PAGE = 50;

/** File name for Content-Disposition's filename* (RFC 5987). */
export function encodeFileName(name) {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** After deleting a conversation, never go back to one of its pages. */
export function returnAfterDelete(returnUrl, conversationId) {
  const url = safeReturnUrl(returnUrl);
  const own = `/c/${conversationId}`;
  return url === own || url.startsWith(`${own}?`) || url.startsWith(`${own}/`) || url.startsWith(`${own}#`) ? '/' : url;
}

/** Only allow local redirect targets ("/path", not "//host" or "http://…"). */
export function safeReturnUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value;
}

/** Models stand-in when the app is created without a models instance (tests). */
const NO_MODELS = { labelOf: (ref) => ref?.model ?? '', peek: () => null, load: async () => ({ models: [], unavailable: [] }), get: async () => null };

export function createRouter({ config = {}, storage, jobs = null, chat = null, models = NO_MODELS, balances = null, i18n, workspace = chat?.workspace ?? null }) {
  const router = express.Router();
  const perPage = config.conversationsPerPage ?? DEFAULT_CONVERSATIONS_PER_PAGE;
  const messagesPerPage = config.messagesPerPage ?? DEFAULT_MESSAGES_PER_PAGE;
  // Streamed answers shown progressively: the focus never moves (the user
  // may already be reading the answer).
  const streamToBrowser = (config.stream ?? DEFAULTS.stream) && (config.streamToBrowser ?? DEFAULTS.streamToBrowser);
  const providers = providerNames(config);
  // Web access is offered only with OpenRouter server tools (step 27),
  // which depend on the provider of the model.
  const featuresOf = (ref) => ({ serverTools: serverToolsEnabled(findProvider(config, ref.provider)) });
  const clientConfig = { focusOnAnswer: streamToBrowser ? 'never' : config.focusOnAnswer ?? 'auto' };
  const display = { ...displayOptions(config), perPage: messagesPerPage };
  const limit = (key) => config[key] ?? DEFAULTS[key];
  const maxAttachmentSize = limit('maxAttachmentSize');
  const maxAttachments = limit('maxAttachments');
  const maxAttachmentsTotalSize = limit('maxAttachmentsTotalSize');
  const maxMessageLength = limit('maxMessageLength');
  const maxTitleLength = limit('maxTitleLength');
  const maxSystemPromptLength = limit('maxSystemPromptLength');

  /** Options of the file field (limits, modalities of the selected model). */
  function attachmentsOptions(req, settings, initial = []) {
    const model = models.peek(modelRef(config, settings));
    return {
      maxCount: maxAttachments, maxSize: maxAttachmentSize, maxTotalSize: maxAttachmentsTotalSize, modalities: model?.inputModalities ?? [],
      initial: initial.map((meta) => clientAttachment(req, meta)),
    };
  }

  /**
   * Sidebar showing the list page ?cpage=N.
   * @param {string} path path of the page (list page links stay on it)
   * @param {object} [keep] other query parameters kept in list page links
   * @returns {Promise<{html, cpage: number}>} cpage: effective list page
   */
  async function sidebarFor(req, currentId, path = '/', keep = {}) {
    const list = await storage.listConversations({ page: req.query.cpage, perPage });
    const html = sidebar(req, {
      conversations: list.items,
      currentId,
      pagination: list,
      hrefFor: (n) => buildUrl(path, { ...keep, cpage: n > 1 ? n : null }),
      canGenerateTitle: Boolean(chat?.titleEnabled),
    });
    return { html, cpage: list.page };
  }

  function send(req, res, status, options) {
    res.status(status).type('html').send(String(layout(req, { clientConfig, maxTitleLength, providers, balanceLink: Boolean(balances?.available), ...options, i18n })));
  }

  async function sendNotFound(req, res, kind) {
    const key = { conversation: 'conversation', file: 'file' }[kind] ?? '';
    const title = req.t(key ? `notFound.${key}Title` : 'notFound.title');
    const text = req.t(key ? `notFound.${key}Text` : 'notFound.text');
    send(req, res, 404, { title, body: notFoundBody(req, { title, text }), sidebar: (await sidebarFor(req, undefined)).html });
  }

  /**
   * Lines near the prompt: link naming the current model (opens the model
   * choice), then link naming the generation parameters in effect.
   */
  async function promptLinesFor(req, conversationId, settings) {
    const ref = modelRef(config, settings);
    const base = conversationId ? `/c/${conversationId}` : '';
    const target = await systemPromptTarget(req, conversationId);
    return html`${modelLine(req, { modelName: models.labelOf(ref), href: buildUrl(`${base}/model`, { return: req.originalUrl }) })}
${parametersLine(req, { summary: parametersSummary(req, settings, models.peek(ref), featuresOf(ref)), href: buildUrl(`${base}/parameters`, { return: req.originalUrl }) })}
${await systemPromptAreaFor(req, target, req.originalUrl)}`;
  }

  /**
   * What a system prompt choice applies to: a conversation (its copy), or
   * the next new conversation (conversationId null: last used prompt).
   * @returns {Promise<{conversationId, conversation, currentId, currentName, base}|null>}
   *   null if the conversation does not exist
   */
  async function systemPromptTarget(req, conversationId) {
    if (conversationId === null) {
      const settings = await newConversationSettings();
      const prompt = settings.systemPromptId ? await storage.getSystemPrompt(settings.systemPromptId) : null;
      return { conversationId: null, conversation: null, currentId: prompt?.id ?? null, currentName: prompt?.name ?? null, base: '' };
    }
    const conversation = isValidId(conversationId) ? await storage.getConversation(conversationId) : null;
    if (!conversation) return null;
    const snapshot = conversation.systemPrompt ?? null;
    return { conversationId: conversation.id, conversation, currentId: snapshot?.id ?? null, currentName: snapshot?.name ?? null, base: `/c/${conversation.id}` };
  }

  /** Line "System prompt: name" (+ notice when the original was edited). */
  async function systemPromptAreaFor(req, target, returnUrl) {
    const snapshot = target.conversation?.systemPrompt ?? null;
    const original = snapshot?.id ? await storage.getSystemPrompt(snapshot.id) : null;
    return systemPromptArea(req, {
      name: target.currentName,
      href: buildUrl(`${target.base}/system-prompt`, { return: returnUrl }),
      modified: isModified(snapshot, original),
      applyAction: `${target.base}/system-prompt/apply`,
      returnUrl,
    });
  }

  async function newConversationSettings() {
    return chat ? chat.newConversationSettings() : modelRef(config, null);
  }

  router.get('/', async (req, res) => {
    const title = req.t('conversation.new');
    const settings = await newConversationSettings();
    const model = await promptLinesFor(req, null, settings);
    // ?attach=<workspace file name>: app.js attaches a copy of the file
    // (POST /attachments/workspace) when the page loads.
    const workspaceFile = typeof req.query.attach === 'string' && req.query.attach ? req.query.attach : null;
    send(req, res, 200, {
      title,
      body: conversationBody(req, { title, pagination: paginate(0, 1, messagesPerPage), modelLine: model, attachments: { ...attachmentsOptions(req, settings), workspaceFile }, maxMessageLength }),
      sidebar: (await sidebarFor(req, null)).html, hasPrompt: true, conversationId: null,
    });
  });

  router.get('/c/:id', async (req, res) => {
    // With chat: an interrupted request is repaired first and its text put
    // back into the prompt.
    const loaded = chat
      ? await chat.loadForDisplay(req.params.id)
      : { conversation: await storage.getConversation(req.params.id), removedText: null, removedAttachments: [] };
    const conversation = loaded?.conversation;
    if (!conversation) return sendNotFound(req, res, 'conversation');
    const title = conversationTitle(req, conversation);
    // Opens on the last page; ?page=N shows another one. Pages count
    // displayed messages (an answer with its tool rounds is one).
    const groups = displayGroups(conversation.messages);
    const pagination = paginate(groups.length, req.query.page, messagesPerPage, 'last');
    const pending = jobs?.isPending(conversation.id) ?? false;
    const path = `/c/${conversation.id}`;
    const side = await sidebarFor(req, conversation.id, path, { page: req.query.page === undefined ? null : pagination.page });
    const body = conversationBody(req, {
      conversationId: conversation.id,
      cpage: side.cpage,
      title,
      messages: conversation.messages,
      groups,
      pagination,
      display,
      pending,
      live: chat?.liveAnswer?.(conversation.id, req, 'html') ?? null,
      promptText: loaded.removedText ?? '',
      attachments: attachmentsOptions(req, conversation.settings, loaded.removedAttachments ?? []),
      maxMessageLength,
      modelLine: await promptLinesFor(req, conversation.id, conversation.settings),
      totals: conversationTotals(conversation.messages, { contextLength: contextLengthFor(conversation, models), titleUsage: conversation.titleUsage }),
    });
    send(req, res, 200, {
      title, body, sidebar: side.html, hasPrompt: true, conversationId: conversation.id,
    });
  });

  // ---- Conversation management (rename / delete). Without JavaScript the
  // sidebar links lead to a rename page and a delete confirmation page whose
  // forms redirect (303) to the "return" page. app.js opens dialogs instead
  // and posts with fetch and "Accept: application/json" to get JSON back:
  // {ok: true, ...} or {error: code} with status 400/404.

  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const wantsJson = (req) => req.accepts(['html', 'json']) === 'json';
  const RENAME_ERRORS = { empty_title: 'rename.emptyTitle', too_long: 'rename.titleTooLong' };

  async function findConversation(id) {
    return isValidId(id) ? storage.getConversation(id) : null;
  }

  async function sendRenamePage(req, res, status, { conversation, value, error = null, returnUrl }) {
    const title = req.t('rename.title');
    send(req, res, status, {
      title,
      body: renameBody(req, { conversationId: conversation.id, value, error, returnUrl, maxLength: maxTitleLength }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  router.get('/c/:id/rename', async (req, res) => {
    const conversation = await findConversation(req.params.id);
    if (!conversation) return sendNotFound(req, res, 'conversation');
    await sendRenamePage(req, res, 200, { conversation, value: conversationTitle(req, conversation), returnUrl: safeReturnUrl(req.query.return) });
  });

  router.post('/c/:id/rename', form, async (req, res, next) => {
    if (!chat) return next();
    const returnUrl = safeReturnUrl(req.body?.return);
    try {
      const { conversation } = await chat.rename(req.params.id, req.body?.title);
      if (!wantsJson(req)) return res.redirect(303, returnUrl);
      res.json({
        ok: true,
        title: conversation.title,
        documentTitle: layoutTitle(req, conversation.title),
        optionsLabel: conversationOptionsLabel(req, conversation),
      });
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      const status = err.code === 'not_found' ? 404 : 400;
      if (wantsJson(req)) return res.status(status).json({ error: err.code });
      const conversation = status === 404 ? null : await findConversation(req.params.id);
      if (!conversation) return sendNotFound(req, res, 'conversation');
      // The form again, with the typed value and the error.
      const value = typeof req.body?.title === 'string' ? req.body.title : '';
      await sendRenamePage(req, res, 400, { conversation, value, error: req.t(RENAME_ERRORS[err.code] ?? 'rename.invalid', { max: formatNumber(req, maxTitleLength) }), returnUrl });
    }
  });

  // Export as a Markdown file (download link, with or without JavaScript).
  router.get('/c/:id/export', async (req, res) => {
    const conversation = await findConversation(req.params.id);
    if (!conversation) return sendNotFound(req, res, 'conversation');
    const title = conversationTitle(req, conversation);
    const ref = modelRef(config, conversation.settings);
    const text = exportConversation(conversation, {
      title,
      ref,
      settings: effectiveSettings(conversation.settings, models.peek(ref), featuresOf(ref)),
      totals: conversationTotals(conversation.messages, { contextLength: contextLengthFor(conversation, models), titleUsage: conversation.titleUsage }),
    });
    res.set({
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeFileName(exportFileName(title))}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.send(text);
  });

  // ---- Generated title ("Generate a title" in the conversation options,
  // only with a title model): GET = confirmation page (without JavaScript),
  // POST = generate and apply (waits for the title model), then JSON
  // {ok, title, documentTitle, optionsLabel} or a redirect.
  const TITLE_ERRORS = { no_message: 'generateTitle.noMessage', title_failed: 'generateTitle.failed' };

  async function sendTitlePage(req, res, status, { conversation, error = null, returnUrl }) {
    const title = req.t('generateTitle.title');
    send(req, res, status, {
      title,
      body: generateTitleBody(req, {
        conversationId: conversation.id, title: conversationTitle(req, conversation), model: models.labelOf(config.titleModel), error, returnUrl,
      }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  router.get('/c/:id/title', async (req, res, next) => {
    if (!chat?.titleEnabled) return next();
    const conversation = await findConversation(req.params.id);
    if (!conversation) return sendNotFound(req, res, 'conversation');
    await sendTitlePage(req, res, 200, { conversation, returnUrl: safeReturnUrl(req.query.return) });
  });

  router.post('/c/:id/title', form, async (req, res, next) => {
    if (!chat?.titleEnabled) return next();
    const returnUrl = safeReturnUrl(req.body?.return);
    if (!isValidId(req.params.id)) return wantsJson(req) ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'conversation');
    try {
      const { conversation } = await chat.generateTitle(req.params.id, { force: true });
      if (!wantsJson(req)) return res.redirect(303, returnUrl);
      res.json({
        ok: true,
        title: conversation.title,
        documentTitle: layoutTitle(req, conversation.title),
        optionsLabel: conversationOptionsLabel(req, conversation),
      });
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      if (err.code === 'title_failed') console.warn(`Title of ${req.params.id} not generated: ${err.message}`);
      const status = err.code === 'not_found' ? 404 : err.code === 'title_failed' ? 502 : 400;
      if (wantsJson(req)) return res.status(status).json({ error: err.code });
      const conversation = status === 404 ? null : await findConversation(req.params.id);
      if (!conversation) return sendNotFound(req, res, 'conversation');
      await sendTitlePage(req, res, status, { conversation, error: req.t(TITLE_ERRORS[err.code] ?? 'generateTitle.failed'), returnUrl });
    }
  });

  router.get('/c/:id/delete', async (req, res) => {
    const conversation = await findConversation(req.params.id);
    if (!conversation) return sendNotFound(req, res, 'conversation');
    const title = req.t('delete.title');
    const returnUrl = safeReturnUrl(req.query.return);
    send(req, res, 200, {
      title,
      body: deleteConfirmBody(req, { conversationId: conversation.id, title: conversationTitle(req, conversation), returnUrl }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  });

  router.post('/c/:id/delete', form, async (req, res, next) => {
    if (!chat) return next();
    try {
      await chat.remove(req.params.id);
      if (!wantsJson(req)) return res.redirect(303, returnAfterDelete(req.body?.return, req.params.id));
      res.json({ ok: true });
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      const status = err.code === 'not_found' ? 404 : 400;
      if (wantsJson(req)) return res.status(status).json({ error: err.code });
      return sendNotFound(req, res, 'conversation');
    }
  });

  // Branch from a message ("Details of message N" button): a new
  // conversation with messages 0..index, then go to it. JSON for app.js
  // ({ok, url, title}), else a redirect.
  router.post('/c/:id/branch', form, async (req, res, next) => {
    if (!chat) return next();
    if (!isValidId(req.params.id)) return wantsJson(req) ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'conversation');
    const index = /^[0-9]{1,9}$/.test(req.body?.index ?? '') ? Number(req.body.index) : -1;
    try {
      const { conversation } = await chat.branch(req.params.id, index, (title) =>
        req.t('branch.title', { title: title.trim() || req.t('conversation.untitled') }));
      const url = `/c/${conversation.id}`;
      if (!wantsJson(req)) return res.redirect(303, url);
      res.json({ ok: true, url, title: conversation.title });
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      const status = err.code === 'not_found' ? 404 : 400;
      if (wantsJson(req)) return res.status(status).json({ error: err.code });
      return sendNotFound(req, res, status === 404 ? 'conversation' : 'page');
    }
  });

  // ---- Attachments. POST /attachments: raw file body, name in the
  // X-File-Name header (URI-encoded), type in Content-Type; the file waits
  // in the pending area until a message is sent with it. Reply (JSON):
  // clientAttachment() or {error: too_large | empty, maxSize (text)}.
  // DELETE /attachments/:id removes a pending upload ("Remove" button).
  // GET /attachments/:conversationId/:id downloads a sent file.

  const rawBody = express.raw({ type: () => true, limit: maxAttachmentSize });

  router.post('/attachments', (req, res, next) => {
    rawBody(req, res, async (err) => {
      try {
        if (err) {
          if (err.type === 'entity.too.large' || err.status === 413) {
            return res.status(413).json({ error: 'too_large', maxSize: formatSize(req, maxAttachmentSize) });
          }
          return res.status(400).json({ error: 'invalid_request' });
        }
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (data.length === 0) return res.status(400).json({ error: 'empty' });
        let name = '';
        try { name = decodeURIComponent(req.get('X-File-Name') ?? ''); } catch { name = ''; }
        name = cleanFileName(name);
        const { kind, type } = detectKind({ name, type: req.get('Content-Type'), data });
        const meta = await storage.saveAttachment({ name, type, kind, data });
        res.status(201).json({ ...clientAttachment(req, meta), workspace: await saveToWorkspace(req, name, data) });
      } catch (error) {
        next(error);
      }
    });
  });

  /**
   * Every attached file is also written to the shared workspace (step 26,
   * user decision): same name = replaced. The attachment works anyway.
   * @returns {Promise<{name, replaced: boolean}|{error, text}|null>}
   */
  async function saveToWorkspace(req, name, data) {
    if (!workspace) return null;
    try {
      const result = await workspace.write(DEFAULT_WORKSPACE, toWorkspaceName(name), data);
      return { name: result.name, replaced: !result.created };
    } catch (err) {
      if (!(err instanceof WorkspaceError)) throw err;
      return { error: err.code, text: workspaceErrorText(req, err) };
    }
  }

  /**
   * A workspace file attached to the next message (pending attachment,
   * a copy: the workspace file may change later). Form field "name";
   * JSON reply like an upload (without `workspace`: the file is there
   * already), or {error: not_found | too_large | empty | invalid_request}.
   */
  router.post('/attachments/workspace', form, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    if (!workspace || !name) return res.status(400).json({ error: 'invalid_request' });
    let file;
    try {
      file = await workspace.read(DEFAULT_WORKSPACE, name);
    } catch (err) {
      if (!(err instanceof WorkspaceError)) throw err;
      return res.status(404).json({ error: 'not_found' });
    }
    if (file.size > maxAttachmentSize) return res.status(413).json({ error: 'too_large', maxSize: formatSize(req, maxAttachmentSize) });
    if (file.size === 0) return res.status(400).json({ error: 'empty' });
    const attachmentName = cleanFileName(file.name);
    const { kind, type } = detectKind({ name: attachmentName, type: file.type, data: file.data });
    const meta = await storage.saveAttachment({ name: attachmentName, type, kind, data: file.data });
    res.status(201).json(clientAttachment(req, meta));
  });

  router.delete('/attachments/:id', async (req, res) => {
    const existed = await storage.deletePendingAttachment(req.params.id);
    res.status(existed ? 200 : 404).json(existed ? { ok: true } : { error: 'not_found' });
  });

  // Raster images are shown inline (thumbnails in messages); anything else
  // is downloaded, never rendered by the browser on this origin.
  const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

  router.get('/attachments/:cid/:id', async (req, res) => {
    const { cid, id } = req.params;
    const meta = isValidId(cid) && isValidId(id) ? await storage.getAttachment(cid, id) : null;
    const data = meta ? await storage.getAttachmentData(cid, id) : null;
    if (!data) return sendNotFound(req, res, 'page');
    const inline = INLINE_TYPES.has(meta.type);
    res.set({
      'Content-Type': inline ? meta.type : (meta.type || 'application/octet-stream'),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    });
    res.send(data);
  });

  // Language menu links: store the choice in a cookie, go back to the page.
  // A GET with a side effect, acceptable for a display preference (links
  // work everywhere, no form needed).
  // ---- Model choice. GET /c/:id/model (or /model for the next new
  // conversation) is the choice page without JavaScript; with ?fragment=1
  // it returns only the list (one H2 per model), loaded into the dialog by
  // app.js. POST selects a model (303 to "return", or JSON for app.js).

  async function modelTarget(req) {
    if (req.params.id === undefined) return { conversationId: null, current: modelRef(config, await newConversationSettings()), action: '/model' };
    const conversation = isValidId(req.params.id) ? await storage.getConversation(req.params.id) : null;
    if (!conversation) return null;
    return { conversationId: conversation.id, current: modelRef(config, conversation.settings), action: `/c/${conversation.id}/model` };
  }

  async function modelPage(req, res) {
    const target = await modelTarget(req);
    if (!target) return sendNotFound(req, res, 'conversation');
    const { models: list, unavailable } = await models.load();
    const returnUrl = safeReturnUrl(req.query.return);
    // Filters, sort and page from the query (GET form, or app.js for the dialog).
    const filters = parseModelFilters(req.query, providers);
    const filtered = filterModels(list, filters);
    const page = paginate(filtered.length, req.query.page, config.modelsPerPage ?? DEFAULTS.modelsPerPage);
    const shown = {
      models: filtered.slice(page.start, page.end), page, unavailable, current: target.current, action: target.action, returnUrl,
      hrefFor: (n) => buildUrl(req.path, {
        return: returnUrl, q: filters.text || null, provider: filters.providers, in: filters.input, out: filters.output, sort: filters.sort === 'name' ? null : filters.sort, page: n,
      }),
    };
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(modelFragment(req, { ...shown, emptyText: list.length ? req.t('model.countZero') : null })));
    }
    const title = req.t('model.title');
    send(req, res, 200, {
      title,
      body: modelPageBody(req, {
        ...shown, currentName: models.labelOf(target.current), providers, filters, pagePath: req.path, total: list.length,
      }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  async function selectModel(req, res, next) {
    if (!chat) return next();
    const target = await modelTarget(req);
    const json = wantsJson(req);
    if (!target) return json ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'conversation');
    const ref = parseModelKey(req.body?.model);
    // Only a listed model (or the configured default) can be chosen.
    const model = ref ? await models.get(ref) : null;
    const isDefault = Boolean(ref) && ref.model === config.defaultModel?.model && ref.provider === config.defaultModel?.provider;
    if (!model && !(isDefault && findProvider(config, ref.provider))) {
      if (json) return res.status(400).json({ error: 'unknown_model' });
      return res.redirect(303, safeReturnUrl(req.body?.return));
    }
    const modelName = models.labelOf(ref);
    const features = featuresOf(ref);
    let settings;
    try {
      // The parameters in effect depend on the model: their summary is pushed too.
      settings = await chat.updateSettings(target.conversationId, ref, (ctx, pushed) => ({
        modelName, parametersSummary: parametersSummary(ctx, pushed, model, features), inputModalities: model?.inputModalities ?? [],
      }));
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      return json ? res.status(err.code === 'not_found' ? 404 : 400).json({ error: err.code }) : sendNotFound(req, res, 'conversation');
    }
    if (!json) return res.redirect(303, safeReturnUrl(req.body?.return));
    res.json({ ok: true, ...ref, modelName, parametersSummary: parametersSummary(req, settings, model, features), inputModalities: model?.inputModalities ?? [] });
  }

  router.get('/model', modelPage);
  router.get('/c/:id/model', modelPage);
  router.post('/model', form, selectModel);
  router.post('/c/:id/model', form, selectModel);

  // ---- Generation parameters. GET /c/:id/parameters (or /parameters for
  // the next new conversation) is the form page without JavaScript; with
  // ?fragment=1 it returns only the form, loaded into the dialog by app.js.
  // POST saves: 303 to "return" (or the page again with the errors), or
  // JSON for app.js: {ok, settings, summary} / {error: "invalid", fields,
  // html (the form with its errors)} / {error: "not_found"}.

  async function parametersTarget(req) {
    if (req.params.id === undefined) return { conversationId: null, settings: await newConversationSettings(), action: '/parameters' };
    const conversation = isValidId(req.params.id) ? await storage.getConversation(req.params.id) : null;
    if (!conversation) return null;
    return { conversationId: conversation.id, settings: conversation.settings ?? {}, action: `/c/${conversation.id}/parameters` };
  }

  async function parametersOptions(target, returnUrl) {
    const ref = modelRef(config, target.settings);
    return { settings: target.settings, model: await models.get(ref), modelName: models.labelOf(ref), action: target.action, returnUrl, features: featuresOf(ref) };
  }

  async function sendParametersPage(req, res, status, options) {
    const title = req.t('parameters.title');
    send(req, res, status, { title, body: parametersPageBody(req, options), sidebar: (await sidebarFor(req, undefined)).html });
  }

  async function parametersPage(req, res) {
    const target = await parametersTarget(req);
    if (!target) return sendNotFound(req, res, 'conversation');
    const options = await parametersOptions(target, safeReturnUrl(req.query.return));
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(parametersForm(req, { ...options, dialog: true })));
    }
    await sendParametersPage(req, res, 200, options);
  }

  async function saveParameters(req, res, next) {
    if (!chat) return next();
    const json = wantsJson(req);
    const target = await parametersTarget(req);
    if (!target) return json ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'conversation');
    const options = await parametersOptions(target, safeReturnUrl(req.body?.return));
    const { patch, errors, values } = parseParametersForm(req.body, options.model, options.features);
    if (Object.keys(errors).length) {
      if (json) {
        return res.status(400).json({
          error: 'invalid', fields: Object.keys(errors), html: String(parametersForm(req, { ...options, values, errors, dialog: true })),
        });
      }
      return sendParametersPage(req, res, 400, { ...options, values, errors });
    }
    let settings;
    try {
      settings = await chat.updateSettings(target.conversationId, patch, (ctx, pushed) => ({
        modelName: options.modelName, parametersSummary: parametersSummary(ctx, pushed, options.model, options.features),
      }));
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      return json ? res.status(err.code === 'not_found' ? 404 : 400).json({ error: err.code }) : sendNotFound(req, res, 'conversation');
    }
    if (!json) return res.redirect(303, options.returnUrl);
    res.json({ ok: true, settings, summary: parametersSummary(req, settings, options.model, options.features) });
  }

  router.get('/parameters', parametersPage);
  router.get('/c/:id/parameters', parametersPage);
  router.post('/parameters', form, saveParameters);
  router.post('/c/:id/parameters', form, saveParameters);

  // ---- System prompts. GET /c/:id/system-prompt (or /system-prompt for
  // the next new conversation) is the choice page without JavaScript; with
  // ?fragment=1 it returns only the list (loaded into the dialog by app.js),
  // with ?fragment=line the line near the prompt (+ "modified" notice). POST
  // chooses ("none" or a prompt id): 303 to "return", or JSON {ok, name}.
  // POST /c/:id/system-prompt/apply copies the new version of the original.
  // Create / edit / delete: /system-prompts/new, /system-prompts/:pid/edit,
  // /system-prompts/:pid/delete, pages (?fragment=1: the form only) whose
  // forms redirect to "return" (the choice page) or answer JSON: {ok, id,
  // name} / {error: "invalid", fields, html (the form with its errors)}.

  async function systemPromptChoicePage(req, res) {
    const target = await systemPromptTarget(req, req.params.id ?? null);
    if (!target) return sendNotFound(req, res, 'conversation');
    const returnUrl = safeReturnUrl(req.query.return);
    const path = `${target.base}/system-prompt`;
    if (req.query.fragment === 'line') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(await systemPromptAreaFor(req, target, returnUrl)));
    }
    const options = {
      prompts: await storage.listSystemPrompts(), currentId: target.currentId, action: path, returnUrl,
      listUrl: buildUrl(path, { return: returnUrl }),
    };
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(systemPromptList(req, options)));
    }
    send(req, res, 200, {
      title: req.t('systemPrompt.title'),
      body: systemPromptPageBody(req, { ...options, currentName: target.currentName }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  /** Reply after a choice or an update; errors as JSON or a 404 page. */
  async function systemPromptChange(req, res, next, change) {
    if (!chat) return next();
    const json = wantsJson(req);
    let snapshot;
    try {
      snapshot = await change();
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      if (json) return res.status(err.code === 'not_found' ? 404 : 400).json({ error: err.code });
      if (err.code === 'not_found') return sendNotFound(req, res, 'conversation');
      return res.redirect(303, safeReturnUrl(req.body?.return));
    }
    if (!json) return res.redirect(303, safeReturnUrl(req.body?.return));
    res.json({ ok: true, id: snapshot?.id ?? null, name: snapshot?.name ?? null });
  }

  function chooseSystemPrompt(req, res, next) {
    const value = req.body?.systemPrompt;
    const promptId = value === 'none' ? null : typeof value === 'string' ? value : undefined;
    return systemPromptChange(req, res, next, () => {
      if (promptId === undefined) throw new ChatError('invalid_request');
      return chat.setSystemPrompt(req.params.id ?? null, promptId);
    });
  }

  router.get('/system-prompt', systemPromptChoicePage);
  router.get('/c/:id/system-prompt', systemPromptChoicePage);
  router.post('/system-prompt', form, chooseSystemPrompt);
  router.post('/c/:id/system-prompt', form, chooseSystemPrompt);
  router.post('/c/:id/system-prompt/apply', form, (req, res, next) => systemPromptChange(req, res, next, () => chat.applySystemPromptUpdate(req.params.id)));

  async function findSystemPrompt(pid) {
    return isValidId(pid) ? storage.getSystemPrompt(pid) : null;
  }

  /** Create / edit form with the configured content limit. */
  const promptForm = (req, options) => systemPromptForm(req, { ...options, maxContentLength: maxSystemPromptLength });

  // Body limit of the create / edit forms: a character typed in the
  // textarea takes up to 9 bytes once form-encoded (3 UTF-8 bytes, each
  // %XX; a line end is sent as CRLF = %0D%0A), plus the name and margin.
  // A larger body (far beyond the limit) is answered with the form and a
  // content_too_long error, without the typed text (not received).
  const promptFormBody = express.urlencoded({ extended: false, limit: maxSystemPromptLength * 9 + 16 * 1024 });
  function systemPromptBody(req, res, next) {
    promptFormBody(req, res, (err) => {
      if (err && (err.type === 'entity.too.large' || err.status === 413)) {
        req.body = {};
        req.bodyTooLarge = true;
        return next();
      }
      next(err);
    });
  }

  async function sendSystemPromptPage(req, res, status, body) {
    send(req, res, status, { title: req.t('systemPrompt.title'), body, sidebar: (await sidebarFor(req, undefined)).html });
  }

  async function systemPromptFormPage(req, res) {
    const prompt = req.params.pid === undefined ? null : await findSystemPrompt(req.params.pid);
    if (req.params.pid !== undefined && !prompt) return sendNotFound(req, res, 'page');
    const options = { prompt, action: req.path, returnUrl: safeReturnUrl(req.query.return) };
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(promptForm(req, { ...options, dialog: true })));
    }
    await sendSystemPromptPage(req, res, 200, promptForm(req, options));
  }

  async function saveSystemPromptForm(req, res) {
    const json = wantsJson(req);
    const id = req.params.pid ?? null;
    const prompt = id === null ? null : await findSystemPrompt(id);
    if (id !== null && !prompt) return json ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'page');
    const returnUrl = safeReturnUrl(req.body?.return);
    if (req.bodyTooLarge) {
      const values = { name: prompt?.name ?? '', content: prompt?.content ?? '' };
      const options = { prompt, values, errors: { content: 'content_too_long' }, action: req.path, returnUrl: '/' };
      if (json) return res.status(413).json({ error: 'invalid', fields: ['content'], html: String(promptForm(req, { ...options, dialog: true })) });
      return sendSystemPromptPage(req, res, 413, promptForm(req, options));
    }
    const { value, errors, values } = parseSystemPromptForm(req.body, await storage.listSystemPrompts(), id, { maxContentLength: maxSystemPromptLength });
    if (Object.keys(errors).length) {
      const options = { prompt, values, errors, action: req.path, returnUrl };
      if (json) return res.status(400).json({ error: 'invalid', fields: Object.keys(errors), html: String(promptForm(req, { ...options, dialog: true })) });
      return sendSystemPromptPage(req, res, 400, promptForm(req, options));
    }
    const saved = await storage.saveSystemPrompt({ id, ...value });
    if (!json) return res.redirect(303, returnUrl);
    res.json({ ok: true, id: saved.id, name: saved.name });
  }

  router.get('/system-prompts/new', systemPromptFormPage);
  router.get('/system-prompts/:pid/edit', systemPromptFormPage);
  router.post('/system-prompts/new', systemPromptBody, saveSystemPromptForm);
  router.post('/system-prompts/:pid/edit', systemPromptBody, saveSystemPromptForm);

  router.get('/system-prompts/:pid/delete', async (req, res) => {
    const prompt = await findSystemPrompt(req.params.pid);
    if (!prompt) return sendNotFound(req, res, 'page');
    const options = { prompt, action: req.path, returnUrl: safeReturnUrl(req.query.return) };
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(systemPromptDeleteForm(req, { ...options, dialog: true })));
    }
    await sendSystemPromptPage(req, res, 200, systemPromptDeleteForm(req, options));
  });

  // Conversations using a deleted prompt keep their copy.
  router.post('/system-prompts/:pid/delete', form, async (req, res) => {
    const json = wantsJson(req);
    const prompt = await findSystemPrompt(req.params.pid);
    if (!prompt) return json ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'page');
    await storage.deleteSystemPrompt(prompt.id);
    if (!json) return res.redirect(303, safeReturnUrl(req.body?.return));
    res.json({ ok: true, id: prompt.id, name: prompt.name });
  });

  // ---- Workspace page (step 26). GET /files lists the files (?page=N);
  // POST /files uploads one file (raw body, name in X-File-Name, like
  // attachments; JSON reply); GET /files/<name> opens a file in the
  // browser, /download downloads it; rename and delete: GET = page
  // (without JavaScript), POST = action (JSON for app.js, else a redirect).

  const filesReturn = (value) => (typeof value === 'string' && value ? safeReturnUrl(value) : '/files');

  /** A workspace file (with its data), or null (missing or invalid name). */
  async function findFile(name) {
    try {
      return await workspace.read(DEFAULT_WORKSPACE, name);
    } catch (err) {
      if (err instanceof WorkspaceError) return null;
      throw err;
    }
  }

  router.get('/files', async (req, res, next) => {
    if (!workspace) return next();
    const all = await workspace.list(DEFAULT_WORKSPACE);
    const usage = await workspace.usage(DEFAULT_WORKSPACE);
    const pagination = paginate(all.length, req.query.page, FILES_PER_PAGE);
    send(req, res, 200, {
      title: req.t('files.title'),
      body: filesBody(req, { files: all.slice(pagination.start, pagination.end), usage, pagination, returnUrl: req.originalUrl }),
      sidebar: (await sidebarFor(req, undefined, '/files', { page: pagination.page > 1 ? pagination.page : null })).html,
      filesPage: true,
      dialogs: fileDialogs(req),
    });
  });

  router.post('/files', (req, res, next) => {
    if (!workspace) return next();
    const maxSize = workspace.limits.maxFileSize;
    express.raw({ type: () => true, limit: maxSize })(req, res, async (err) => {
      try {
        if (err) {
          const tooLarge = err.type === 'entity.too.large' || err.status === 413;
          const error = tooLarge ? new WorkspaceError('too_large', { max: maxSize }) : null;
          return res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'too_large' : 'invalid_request', text: workspaceErrorText(req, error) });
        }
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        let name = '';
        try { name = decodeURIComponent(req.get('X-File-Name') ?? ''); } catch { name = ''; }
        if (data.length === 0) return res.status(400).json({ error: 'empty', text: workspaceErrorText(req, { code: 'empty' }) });
        try {
          const result = await workspace.write(DEFAULT_WORKSPACE, toWorkspaceName(name), data);
          res.status(result.created ? 201 : 200).json({ ok: true, name: result.name, replaced: !result.created, focusId: fileLinkId(result.name) });
        } catch (error) {
          if (!(error instanceof WorkspaceError)) throw error;
          res.status(400).json({ error: error.code, text: workspaceErrorText(req, error) });
        }
      } catch (error) {
        next(error);
      }
    });
  });

  // Opened in the browser: text as plain text (Markdown and HTML show their
  // source; never rendered as a page of this origin), images (SVG
  // included), audio and video with their type, all sandboxed; PDF without
  // the sandbox (the browser's viewer does not work in one); other binary
  // files are downloaded.
  const MEDIA_KINDS = new Set(['image', 'audio', 'video']);
  const SANDBOX = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";

  function sendFile(res, file, { download = false } = {}) {
    // SVG is text for the model, but shown as an image (scripts blocked by the sandbox).
    const media = MEDIA_KINDS.has(file.kind) || file.type === 'image/svg+xml';
    const isText = !media && (file.kind === 'text' || (file.kind === 'other' && isTextData(file.data)));
    const inline = !download && (isText || media || file.kind === 'pdf');
    res.set({
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeFileName(file.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    if (!(inline && file.kind === 'pdf')) res.set('Content-Security-Policy', SANDBOX);
    if (inline && isText) {
      // Any text encoding shown as UTF-8 (Windows-1252 when not UTF-8).
      return res.type('text/plain; charset=utf-8').send(Buffer.from(decodeText(file.data), 'utf8'));
    }
    res.type(file.kind === 'other' ? 'application/octet-stream' : file.type).send(file.data);
  }

  router.get('/files/:name', async (req, res, next) => {
    if (!workspace) return next();
    const file = await findFile(req.params.name);
    if (!file) return sendNotFound(req, res, 'file');
    sendFile(res, file);
  });

  router.get('/files/:name/download', async (req, res, next) => {
    if (!workspace) return next();
    const file = await findFile(req.params.name);
    if (!file) return sendNotFound(req, res, 'file');
    sendFile(res, file, { download: true });
  });

  async function sendFileRenamePage(req, res, status, { name, value, error = null, returnUrl }) {
    send(req, res, status, {
      title: req.t('files.renameTitle', { name }),
      body: fileRenameBody(req, { name, value, error, returnUrl }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  router.get('/files/:name/rename', async (req, res, next) => {
    if (!workspace) return next();
    const file = await findFile(req.params.name);
    if (!file) return sendNotFound(req, res, 'file');
    await sendFileRenamePage(req, res, 200, { name: file.name, value: file.name, returnUrl: filesReturn(req.query.return) });
  });

  router.post('/files/:name/rename', form, async (req, res, next) => {
    if (!workspace) return next();
    const returnUrl = filesReturn(req.body?.return);
    const value = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    try {
      const result = await workspace.rename(DEFAULT_WORKSPACE, req.params.name, value);
      if (!wantsJson(req)) return res.redirect(303, returnUrl);
      res.json({ ok: true, name: result.name, newName: result.newName, focusId: fileLinkId(result.newName) });
    } catch (err) {
      if (!(err instanceof WorkspaceError)) throw err;
      // The current name is invalid or missing: the file does not exist.
      const missing = err.code === 'not_found' || (err.code === 'invalid_name' && err.params?.name !== value);
      if (wantsJson(req)) return res.status(missing ? 404 : 400).json({ error: err.code, text: workspaceErrorText(req, err) });
      if (missing) return sendNotFound(req, res, 'file');
      await sendFileRenamePage(req, res, 400, { name: req.params.name, value, error: workspaceErrorText(req, err), returnUrl });
    }
  });

  router.get('/files/:name/delete', async (req, res, next) => {
    if (!workspace) return next();
    const file = await findFile(req.params.name);
    if (!file) return sendNotFound(req, res, 'file');
    send(req, res, 200, {
      title: req.t('files.deleteTitle'),
      body: fileDeleteBody(req, { name: file.name, returnUrl: filesReturn(req.query.return) }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  });

  router.post('/files/:name/delete', form, async (req, res, next) => {
    if (!workspace) return next();
    try {
      const result = await workspace.remove(DEFAULT_WORKSPACE, req.params.name);
      if (!wantsJson(req)) return res.redirect(303, filesReturn(req.body?.return));
      res.json({ ok: true, name: result.name });
    } catch (err) {
      if (!(err instanceof WorkspaceError)) throw err;
      if (wantsJson(req)) return res.status(404).json({ error: err.code, text: workspaceErrorText(req, err) });
      return sendNotFound(req, res, 'file');
    }
  });

  // ---- Balance at the providers, asked each time the page is opened.

  router.get('/balance', async (req, res, next) => {
    if (!balances?.available) return next();
    const list = await balances.load();
    res.set('Cache-Control', 'no-store');
    send(req, res, 200, {
      title: req.t('balance.title'),
      body: balanceBody(req, list),
      sidebar: (await sidebarFor(req, undefined)).html,
      balancePage: true,
    });
  });

  router.get('/lang/:code', (req, res) => {
    const lang = req.params.code;
    if (i18n.supported.includes(lang)) {
      res.cookie(LANG_COOKIE, lang, { maxAge: ONE_YEAR_SECONDS * 1000, sameSite: 'lax', httpOnly: true, path: '/' });
    }
    res.set('Cache-Control', 'no-store');
    res.redirect(303, safeReturnUrl(req.query.return));
  });

  router.use((req, res) => sendNotFound(req, res, 'page'));

  // Express error handler (4 arguments). Details are logged, never shown.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    console.error(`Error on ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return res.end();
    send(req, res, 500, { title: req.t('error.title'), body: errorBody(req) });
  });

  return router;
}
