// Message rendering. The same functions render a full page and the fragments
// pushed over the WebSocket (single rendering code path).
// `ctx` is anything with `t(key, params)` and `locale` (an express request,
// or the per-socket context built in ws.js).
//
// Layout of one message:
//   <div class="message message-<role>" id="message-N">
//     <h2>N. Your message | Assistant, date</h2>  (omitted in a continued group)
//     [assistant] <details class="reasoning"> (reasoning, collapsed)
//     [tools] <details class="tool-actions"> "Actions (N)": one line per tool call
//     <div class="message-content markdown"> (user messages: line breaks kept;
//       assistant messages: ```buttons blocks become suggested replies)
//     [attachments] <div class="message-attachments"> "Attached files (N)" and
//       a list: link to the file (download), kind and size, small image
//     <details class="message-details"> "Details of message N": copy button
//       (shown by app.js), "Create a branch from message N" form, [assistant] model, system prompt, and a list:
//       tokens, cost, duration (summed over the requests of a tool loop)
// data-source holds the Markdown source (copy, text restored on stop);
// data-attachments the attached files (JSON, restored on stop).
//
// Display groups (step 25): storage keeps every message apart, the display
// shows one message per exchange. A user message is a group of its own; a
// run of other messages (assistant rounds with tool_calls, tool results,
// final answer) is one group. Indexes seen by pages, the browser
// (message-N, pagination, branch form) are display indexes (0-based group
// numbers); storage indexes stay in chat.js / storage.

import { html, raw } from './html.js';
import { renderMarkdown, renderCompleteBlocks } from '../markdown.js';
import { normalizeUsage } from '../llm.js';
import { clientAttachment, formatSize } from '../attachments.js';
import { audioTranscript } from '../generated.js';

/** Display options from the server config. */
export function displayOptions(config = {}) {
  return {
    showReasoning: config.showReasoning ?? true,
    perPage: config.messagesPerPage ?? 20,
    code: { openLines: config.codeBlockOpenLines ?? 20, highlight: config.syntaxHighlight ?? true },
  };
}

/** Text of a message content (string, or array of parts as in the API). */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.type === 'text' ? part.text ?? '' : '')).join('');
  }
  return '';
}

/** Stored message -> displayed text. */
export function messageText(message) {
  return contentText(message.raw ? message.raw.content : message.content);
}

/** Reasoning text returned with an assistant message, or null. */
export function reasoningText(message) {
  const r = message.raw;
  if (!r) return null;
  if (typeof r.reasoning === 'string' && r.reasoning.trim()) return r.reasoning;
  if (Array.isArray(r.reasoning_details)) {
    const text = r.reasoning_details
      .map((d) => (typeof d?.text === 'string' ? d.text : typeof d?.summary === 'string' ? d.summary : ''))
      .filter(Boolean)
      .join('\n\n');
    if (text.trim()) return text;
  }
  return null;
}

/** Page (1-based) holding the message at `index`. */
export function pageOfIndex(index, perPage) {
  return Math.floor(index / perPage) + 1;
}

/**
 * Display groups of stored messages (see the top of this file).
 * @returns {Array<{start: number, end: number}>} storage ranges [start, end)
 */
export function displayGroups(messages) {
  const groups = [];
  (messages ?? []).forEach((m, i) => {
    const last = groups.at(-1);
    if (m?.role !== 'user' && last && messages[last.start]?.role !== 'user') last.end = i + 1;
    else groups.push({ start: i, end: i + 1 });
  });
  return groups;
}

/** Number of displayed messages. */
export const displayCount = (messages) => displayGroups(messages).length;

/** Display index of the group holding the stored message at `storageIndex` (-1 if none). */
export function displayIndexOf(messages, storageIndex) {
  return displayGroups(messages).findIndex((g) => storageIndex >= g.start && storageIndex < g.end);
}

/** The assistant message asked for tool calls (executed: followed by their results). */
const hasToolCalls = (m) => m?.role === 'assistant' && Array.isArray(m.raw?.tool_calls) && m.raw.tool_calls.length > 0 && !m.incomplete;

const sumOf = (values) => {
  const known = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

/** Usage of several requests, summed (raw field names, as stored). */
function sumUsage(messages) {
  const usages = messages.map((m) => m.usage).filter((u) => u && typeof u === 'object');
  if (!usages.length) return null;
  const pick = (f) => sumOf(usages.map(f)) ?? undefined;
  const server = usages.some((u) => u.server_tool_use_details && typeof u.server_tool_use_details === 'object');
  return {
    ...(server ? {
      server_tool_use_details: {
        web_search_requests: pick((u) => u.server_tool_use_details?.web_search_requests),
        tool_calls_requested: pick((u) => u.server_tool_use_details?.tool_calls_requested),
        tool_calls_executed: pick((u) => u.server_tool_use_details?.tool_calls_executed),
      },
    } : {}),
    prompt_tokens: pick((u) => u.prompt_tokens),
    completion_tokens: pick((u) => u.completion_tokens),
    total_tokens: pick((u) => u.total_tokens),
    prompt_tokens_details: { cached_tokens: pick((u) => u.prompt_tokens_details?.cached_tokens), cache_write_tokens: pick((u) => u.prompt_tokens_details?.cache_write_tokens) },
    completion_tokens_details: { reasoning_tokens: pick((u) => u.completion_tokens_details?.reasoning_tokens) },
  };
}

const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);

/**
 * Calls of OpenRouter server tools (step 27), from the usage of the
 * requests (their calls never come back to us): web searches, and the
 * other calls (date, web page fetch: not told apart by OpenRouter).
 * @returns {Array<object>} actions {tool: 'web_search' | 'server_tools', count}
 */
export function serverToolActions(messages) {
  let searches = 0;
  let calls = 0;
  for (const m of messages) {
    const d = m?.role === 'assistant' ? m.usage?.server_tool_use_details : null;
    if (!d || typeof d !== 'object') continue;
    const s = count(d.web_search_requests);
    searches += s;
    calls += Math.max(0, (count(d.tool_calls_executed) || count(d.tool_calls_requested)) - s);
  }
  const out = [];
  if (searches) out.push({ tool: 'web_search', count: searches });
  if (calls) out.push({ tool: 'server_tools', count: calls });
  return out;
}

/** Web citations of several answers, without duplicate URLs. */
function citationsOf(messages) {
  const seen = new Set();
  const out = [];
  for (const m of messages) {
    for (const c of Array.isArray(m.citations) ? m.citations : []) {
      if (!c?.url || seen.has(c.url)) continue;
      seen.add(c.url);
      out.push(c);
    }
  }
  return out;
}

/**
 * The message displayed for a group of stored messages: the message itself
 * for a user message or a plain answer (with the actions of server tools); for a tool loop, one assistant
 * message holding the texts and reasoning of every round, the actions
 * (tool messages), the generated files, summed usage / cost / duration,
 * `requests` (number of requests) and `unfinished` (no final answer:
 * stopped or failed after some rounds, or still running).
 */
export function groupMessage(list) {
  if (list.length === 1 && !hasToolCalls(list[0]) && list[0].role !== 'tool') {
    const server = serverToolActions(list);
    return server.length ? { ...list[0], actions: server } : list[0];
  }
  const assistants = list.filter((m) => m.role === 'assistant');
  const last = list.at(-1);
  const final = last.role === 'assistant' && !hasToolCalls(last) ? last : null;
  const main = final ?? assistants.at(-1) ?? {};
  const texts = assistants.map((m) => contentText(m.raw?.content)).filter((t) => t.trim());
  const reasonings = assistants.map((m) => reasoningText(m)).filter(Boolean);
  const raw = { ...(final?.raw ?? {}), content: texts.join('\n\n') };
  delete raw.tool_calls;
  delete raw.reasoning_details;
  if (reasonings.length) raw.reasoning = reasonings.join('\n\n');
  else delete raw.reasoning;
  const merged = {
    role: 'assistant',
    date: main.date ?? last.date,
    raw,
    model: main.model,
    provider: main.provider,
    providerName: main.providerName,
    systemPromptName: main.systemPromptName,
    usage: sumUsage(assistants),
    cost: sumOf(assistants.map((m) => (typeof m.cost === 'number' ? m.cost : m.usage?.cost))),
    durationMs: sumOf(assistants.map((m) => m.durationMs)) ?? undefined,
    firstTokenMs: assistants[0]?.firstTokenMs,
    generated: assistants.flatMap((m) => (Array.isArray(m.generated) ? m.generated : [])),
    droppedFiles: sumOf(assistants.map((m) => m.droppedFiles)) ?? undefined,
    actions: [
      ...list.filter((m) => m.role === 'tool').map((m) => m.tool?.action ?? { tool: m.tool?.name ?? 'unknown' }),
      ...serverToolActions(assistants),
    ],
    citations: citationsOf(assistants),
    requests: assistants.length,
    unfinished: !final,
  };
  if (final?.incomplete) merged.incomplete = final.incomplete;
  if (merged.cost === null) delete merged.cost;
  return merged;
}

/** Key of the failure text of a tool ("Edit of {file} failed"). */
const FAILED_KEYS = new Set([
  'list_files', 'read_file', 'search_files', 'get_datetime', 'write_file', 'append_file', 'edit_file', 'rename_file', 'delete_file',
  'list_conversations', 'search_conversations', 'read_conversation', 'rename_conversation',
]);

/** One line of the "Actions" list (plain text). */
export function actionText(ctx, action) {
  const a = action ?? {};
  const file = a.file ?? '?';
  if (a.error) {
    const what = FAILED_KEYS.has(a.tool) ? ctx.t(`actions.failed.${a.tool}`, { file }) : ctx.t('actions.failed.unknown', { tool: a.tool ?? '?' });
    const reasonKey = `actions.error.${a.error}`;
    const reason = ctx.t(reasonKey, { n: a.count ?? '?' });
    return ctx.t('actions.failedLine', { what, reason: reason === reasonKey ? a.error : reason });
  }
  const n = (v) => formatNumber(ctx, v ?? 0);
  switch (a.tool) {
    case 'list_files': return a.pattern ? ctx.t('actions.listPattern', { pattern: a.pattern, n: n(a.count) }) : ctx.t('actions.list', { n: n(a.count) });
    case 'read_file': return a.total ? ctx.t('actions.read', { file, from: n(a.from), to: n(a.to), total: n(a.total) }) : ctx.t('actions.readEmpty', { file });
    case 'search_files': return ctx.t(a.more ? 'actions.searchMore' : 'actions.search', { query: a.query ?? '', n: n(a.count) });
    case 'get_datetime': return ctx.t('actions.datetime');
    case 'write_file': return ctx.t(a.created ? 'actions.create' : 'actions.write', { file, size: formatSize(ctx, a.size ?? 0) });
    case 'append_file': return ctx.t('actions.append', { file, size: formatSize(ctx, a.added ?? 0) });
    case 'edit_file': return ctx.t(a.count === 1 ? 'actions.editOne' : 'actions.edit', { file, n: n(a.count) });
    case 'rename_file': return ctx.t('actions.rename', { file, newFile: a.newFile ?? '?' });
    case 'delete_file': return ctx.t('actions.delete', { file });
    case 'list_conversations': return ctx.t('actions.conversations.list', { n: n(a.count), total: n(a.total) });
    case 'search_conversations': return ctx.t(a.more ? 'actions.conversations.searchMore' : 'actions.conversations.search', { query: a.query ?? '', n: n(a.count) });
    case 'read_conversation': return a.total
      ? ctx.t('actions.conversations.read', { title: a.title ?? '?', from: n(a.from), to: n(a.to), total: n(a.total) })
      : ctx.t('actions.conversations.readEmpty', { title: a.title ?? '?' });
    case 'rename_conversation': return ctx.t('actions.conversations.rename', { title: a.title ?? '?' });
    case 'web_search': return a.count === 1 ? ctx.t('actions.webSearchOne') : ctx.t('actions.webSearch', { n: n(a.count) });
    case 'server_tools': return ctx.t('actions.serverTools', { n: n(a.count) });
    default: return ctx.t('actions.unknown', { tool: a.tool ?? '?' });
  }
}

/** "Actions (N)" of a tool loop, collapsed. */
function renderActions(ctx, actions, index) {
  if (!Array.isArray(actions) || !actions.length) return '';
  return html`<details class="tool-actions" id="message-${index}-actions">
<summary>${ctx.t('actions.title', { n: actions.length })}</summary>
<ul>
${actions.map((a) => html`<li${a.error ? html` class="action-failed"` : ''}>${actionText(ctx, a)}</li>
`)}</ul>
</details>
`;
}

const DAY_MS = 24 * 3600 * 1000;

/** Calendar days between two dates in the server time zone (b - a). */
export function calendarDaysBetween(a, b) {
  const day = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(b) - day(a)) / DAY_MS);
}

/**
 * Localised date and time of an ISO date, or null. Uses ctx.formatLocale
 * (regional variant from the browser) and the server time zone.
 * Recent dates are relative to ctx.now (default: now):
 *   today 17:43 / yesterday 19:11 / friday 13:38 (2 to 6 days ago: a weekday
 *   name never means today) / 27.11.2026 16:58 (older, or in the future)
 * Texts start in lower case (they follow a comma in headings; the sidebar
 * capitalises them with CSS).
 */
export function formatDate(ctx, iso) {
  if (typeof iso !== 'string') return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const locale = ctx.formatLocale ?? ctx.locale;
  const days = calendarDaysBetween(date, ctx.now ?? new Date());
  if (days >= 0 && days <= 6) {
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
    if (days === 0) return ctx.t('date.today', { time });
    if (days === 1) return ctx.t('date.yesterday', { time });
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(date);
    return ctx.t('date.weekday', { weekday, time });
  }
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

/**
 * Locale for numbers and costs: config.numberLocale when set (ctx.numberLocale;
 * a web page cannot read the operating system's regional settings, and the
 * CLDR format of e.g. fr-CH differs from Windows'), else the format locale.
 */
export const numberLocale = (ctx) => ctx.numberLocale || ctx.formatLocale || ctx.locale;

export function formatNumber(ctx, n) {
  return new Intl.NumberFormat(numberLocale(ctx)).format(n);
}

/** Cost in USD with at most 3 significant digits ($0.000123, $1.23, $0). */
export function formatCost(ctx, cost) {
  return new Intl.NumberFormat(numberLocale(ctx), {
    style: 'currency', currency: 'USD', maximumSignificantDigits: 3,
  }).format(cost);
}

function formatSeconds(ctx, ms) {
  return new Intl.NumberFormat(numberLocale(ctx), { maximumFractionDigits: 1 }).format(ms / 1000);
}

/**
 * Statistics of an assistant message (available values only).
 * @returns {{info: string[], list: string[]}} plain texts (escaped when
 *   rendered): info = model, system prompt; list = tokens, cost, duration
 */
export function messageStats(ctx, message) {
  const info = [];
  const list = [];
  if (message.role === 'user') return { info, list };
  if (message.model) {
    // Our provider (config), then the upstream one a router used.
    const { model, provider, providerName } = message;
    if (providerName) {
      info.push(provider && provider !== providerName
        ? ctx.t('stats.modelVia', { model, provider: providerName, upstream: provider })
        : ctx.t('stats.modelProvider', { model, provider: providerName }));
    } else info.push(message.provider
      ? ctx.t('stats.modelProvider', { model: message.model, provider: message.provider })
      : ctx.t('stats.model', { model: message.model }));
  }
  if (message.systemPromptName) info.push(ctx.t('stats.systemPrompt', { name: message.systemPromptName }));
  const u = normalizeUsage(message.usage);
  if (u) {
    const parts = [];
    if (u.promptTokens !== null) parts.push(ctx.t('stats.tokensIn', { n: formatNumber(ctx, u.promptTokens) }));
    if (u.completionTokens !== null) parts.push(ctx.t('stats.tokensOut', { n: formatNumber(ctx, u.completionTokens) }));
    if (u.cachedTokens) parts.push(ctx.t('stats.tokensCached', { n: formatNumber(ctx, u.cachedTokens) }));
    if (u.cacheWriteTokens) parts.push(ctx.t('stats.tokensCacheWrite', { n: formatNumber(ctx, u.cacheWriteTokens) }));
    if (u.reasoningTokens) parts.push(ctx.t('stats.tokensReasoning', { n: formatNumber(ctx, u.reasoningTokens) }));
    if (parts.length) list.push(ctx.t('stats.tokens', { list: parts.join(', ') }));
  }
  const cost = typeof message.cost === 'number' ? message.cost : u?.cost ?? null;
  if (cost !== null && Number.isFinite(cost)) list.push(ctx.t('stats.cost', { cost: formatCost(ctx, cost) }));
  if (typeof message.durationMs === 'number') list.push(ctx.t('stats.duration', { seconds: formatSeconds(ctx, message.durationMs) }));
  if (typeof message.firstTokenMs === 'number') list.push(ctx.t('stats.firstToken', { seconds: formatSeconds(ctx, message.firstTokenMs) }));
  if (Number.isInteger(message.requests) && message.requests > 1) list.push(ctx.t('stats.requests', { n: formatNumber(ctx, message.requests) }));
  const searches = count(message.usage?.server_tool_use_details?.web_search_requests);
  if (searches) list.push(ctx.t('stats.webSearches', { n: formatNumber(ctx, searches) }));
  return { info, list };
}

/** Heading text: "1. Your message, 27.11.2026 16:58". */
export function messageHeading(ctx, message, index) {
  const role = ctx.t(message.role === 'user' ? 'message.user' : 'message.assistant');
  const date = formatDate(ctx, message.date);
  return date
    ? ctx.t('message.heading', { n: index + 1, role, date })
    : ctx.t('message.headingNoDate', { n: index + 1, role });
}

/** Suggested replies (```buttons blocks) of an assistant message: see markdown.js. */
function repliesOptions(ctx, index) {
  return {
    idPrefix: `message-${index}-replies`,
    groupLabel: ctx.t('message.suggestedReplies'),
    sendsText: (text) => ctx.t('message.replySends', { text }),
  };
}

/**
 * Code blocks (details, Copy and Download buttons): see markdown.js.
 * @param {object} [display] displayOptions().code: {openLines, highlight}
 * @param {string} [namePrefix] default download names: <prefix>-<k>.<ext>
 */
export function codeOptions(ctx, { openLines = 20, highlight = true } = {}, namePrefix = 'code') {
  return {
    label: (lang, fileName, lines) => {
      const name = lang ? ctx.t('code.label', { lang }) : ctx.t('code.labelNoLang');
      const withFile = fileName ? ctx.t('code.labelFile', { label: name, file: fileName }) : name;
      return ctx.t(lines === 1 ? 'code.summaryOneLine' : 'code.summary', { label: withFile, lines });
    },
    copyLabel: (lang) => (lang ? ctx.t('code.copyLabel', { lang }) : ctx.t('code.copyLabelNoLang')),
    copyText: ctx.t('code.copy'),
    downloadLabel: (lang, file) => (lang ? ctx.t('code.downloadLabel', { lang, file }) : ctx.t('code.downloadLabelNoLang', { file })),
    downloadText: ctx.t('code.download'),
    openLines,
    highlight,
    namePrefix,
  };
}

/**
 * Attached files of a user message: links to download them (images are
 * also shown small, alt = file name).
 * @param {string|null} conversationId no links when null
 */
export function renderAttachments(ctx, attachments, index, conversationId) {
  if (!Array.isArray(attachments) || !attachments.length) return '';
  const titleId = `message-${index}-attachments`;
  return html`<div class="message-attachments">
<p id="${titleId}" class="attachments-title">${ctx.t('attachments.messageTitle', { n: attachments.length })}</p>
<ul aria-labelledby="${titleId}">
${attachments.map((a) => {
    const info = clientAttachment(ctx, a);
    const href = conversationId ? `/attachments/${conversationId}/${a.id}` : null;
    return html`<li>${href ? html`<a href="${href}">${a.name}</a>` : a.name} ${ctx.t('attachments.info', { kind: info.kindText, size: info.sizeText })}${a.kind === 'image' && href ? html`
<img class="attachment-image" src="${href}" alt="${a.name}" loading="lazy">` : ''}</li>
`;
  })}</ul>
</div>
`;
}

/**
 * Files generated by the model in an answer (step 21): list with download
 * links, kind and size; images shown (alt "Generated image N": the model
 * gives no description, the answer text comes right before), audio in a
 * native player with its transcript in a <details>.
 * @param {string|null} conversationId no links / media when null
 */
export function renderGenerated(ctx, message, index, conversationId) {
  const generated = Array.isArray(message.generated) ? message.generated : [];
  const dropped = Number.isInteger(message.droppedFiles) && message.droppedFiles > 0 ? message.droppedFiles : 0;
  if (!generated.length && !dropped) return '';
  const titleId = `message-${index}-generated`;
  const transcript = audioTranscript(message.raw);
  let images = 0;
  const items = generated.map((g) => {
    const info = clientAttachment(ctx, g);
    const href = conversationId ? `/attachments/${conversationId}/${g.id}` : null;
    let media = '';
    if (href && g.kind === 'image') {
      images++;
      media = html`
<img class="generated-image" src="${href}" alt="${ctx.t('generated.imageAlt', { n: images })}" loading="lazy">`;
    } else if (href && g.kind === 'audio') {
      media = html`
<audio class="generated-audio" controls preload="metadata" src="${href}" aria-label="${g.name}"></audio>${transcript ? html`
<details class="generated-transcript"><summary>${ctx.t('generated.transcript', { name: g.name })}</summary>
<p>${transcript}</p>
</details>` : ''}`;
    }
    return html`<li>${href ? html`<a href="${href}" download="${g.name}">${g.name}</a>` : g.name} ${ctx.t('attachments.info', { kind: info.kindText, size: info.sizeText })}${media}</li>
`;
  });
  return html`<div class="message-generated">
${generated.length ? html`<p id="${titleId}" class="generated-title">${ctx.t('generated.title', { n: generated.length })}</p>
<ul aria-labelledby="${titleId}">
${items}</ul>
` : ''}${dropped ? html`<p class="notice">${ctx.t('generated.dropped', { n: dropped })}</p>
` : ''}</div>
`;
}

/** Short form of a URL for a link without title: host and path. */
function shortUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname;
    return `${u.hostname}${path}`;
  } catch {
    return url;
  }
}

/** Host name of a URL ('' when invalid). */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Web sources of an answer (step 27): list of links after the content
 * (same tab, like the links of the content).
 */
export function renderCitations(ctx, citations, index) {
  if (!Array.isArray(citations) || !citations.length) return '';
  const titleId = `message-${index}-sources`;
  return html`<div class="message-sources">
<p id="${titleId}" class="sources-title">${ctx.t('sources.title', { n: citations.length })}</p>
<ul aria-labelledby="${titleId}">
${citations.map((c) => {
    const host = hostOf(c.url);
    return html`<li><a href="${c.url}" rel="noopener noreferrer">${c.title || shortUrl(c.url)}</a>${c.title && host ? ` (${host})` : ''}</li>
`;
  })}</ul>
</div>
`;
}

/**
 * One message.
 * @param {object} ctx {t, locale, formatLocale}
 * @param {object} message stored message
 * @param {number} index position in the conversation (0-based)
 * @param {object} [options]
 * @param {boolean} [options.showReasoning] display returned reasoning
 * @param {string|null} [options.conversationId] adds the "Create a branch
 *   from message N" form (POST /c/<id>/branch)
 * @param {boolean} [options.inProgress] a tool loop still running: no
 *   "no final answer" notice
 */
export function renderMessage(ctx, message, index, { showReasoning = true, conversationId = null, code = {}, inProgress = false } = {}) {
  const role = message.role === 'user' ? 'user' : 'assistant';
  const text = messageText(message);
  const reasoning = role === 'assistant' && showReasoning ? reasoningText(message) : null;
  const { info, list } = messageStats(ctx, message);
  const attachments = Array.isArray(message.attachments) && message.attachments.length ? message.attachments : null;
  const heading = html`<h2 id="message-${index}-heading" tabindex="-1">${messageHeading(ctx, message, index)}</h2>
`;
  const unfinished = role === 'assistant' && message.unfinished && !inProgress
    ? html`<p class="notice message-unfinished">${ctx.t('message.noFinalAnswer')}</p>
` : '';
  return html`<div class="message message-${role}" id="message-${index}" data-index="${index}" data-role="${role}" data-source="${text}"${attachments ? html` data-attachments="${JSON.stringify(attachments.map((a) => clientAttachment(ctx, a)))}"` : ''}>
${heading}${unfinished}${role === 'assistant' && message.incomplete ? html`<p class="notice message-incomplete">${ctx.t(message.incomplete === 'stopped' ? 'message.incompleteStopped' : 'message.incompleteError')}</p>
` : ''}${reasoning ? html`<details class="reasoning">
<summary>${ctx.t('message.reasoning')}</summary>
<div class="reasoning-content markdown">${raw(renderMarkdown(reasoning, { code: codeOptions(ctx, code, `message-${index + 1}-reasoning-code`) }))}</div>
</details>
` : ''}${role === 'assistant' ? renderActions(ctx, message.actions, index) : ''}<div class="message-content markdown">${raw(renderMarkdown(text, { breaks: role === 'user', replies: role === 'assistant' ? repliesOptions(ctx, index) : null, code: codeOptions(ctx, code, `message-${index + 1}-code`) }))}</div>
${renderAttachments(ctx, attachments, index, conversationId)}${role === 'assistant' ? renderGenerated(ctx, message, index, conversationId) : ''}${role === 'assistant' ? renderCitations(ctx, message.citations, index) : ''}<details class="message-details">
<summary>${ctx.t('message.details', { n: index + 1 })}</summary>
<div class="message-actions"><button type="button" class="copy-button">${ctx.t('message.copy')}</button>
${conversationId ? html`<form class="branch-form" method="post" action="/c/${conversationId}/branch"><input type="hidden" name="index" value="${index}"><button type="submit" class="branch-button">${ctx.t('message.branch', { n: index + 1 })}</button></form>
` : ''}</div>
${info.map((line) => html`<p class="message-info">${line}</p>
`)}${list.length ? html`<ul class="message-stats">
${list.map((line) => html`<li>${line}</li>
`)}</ul>
` : ''}</details>
</div>
`;
}

/**
 * Texts of an answer being streamed (message rebuilt by llm.js).
 * @returns {{content: string, reasoning: string}} reasoning '' when none
 */
export function liveTexts(message) {
  if (!message) return { content: '', reasoning: '' };
  return { content: contentText(message.content), reasoning: reasoningText({ raw: message }) ?? '' };
}

/** Number of complete blocks of an answer being streamed (see renderCompleteBlocks). */
export function liveBlockCounts(texts, { showReasoning = true } = {}) {
  return {
    content: renderCompleteBlocks(texts.content, {}, Infinity).count,
    reasoning: showReasoning ? renderCompleteBlocks(texts.reasoning, {}, Infinity).count : 0,
  };
}

/**
 * Complete blocks of an answer being streamed, rendered as in the final
 * message (same options), from the given block numbers.
 * @param {{content, reasoning}} texts see liveTexts()
 * @param {number} index index the answer will have
 * @param {{content: number, reasoning: number}} [from]
 * @param {object} [options] displayOptions()
 * @returns {{content: {start, blocks: string[]}, reasoning: {start, blocks: string[]}}}
 */
export function renderLiveBlocks(ctx, texts, index, from = { content: 0, reasoning: 0 }, { showReasoning = true, code = {} } = {}) {
  const content = renderCompleteBlocks(texts.content, {
    replies: repliesOptions(ctx, index), code: codeOptions(ctx, code, `message-${index + 1}-code`),
  }, from.content);
  const reasoning = showReasoning
    ? renderCompleteBlocks(texts.reasoning, { code: codeOptions(ctx, code, `message-${index + 1}-reasoning-code`) }, from.reasoning)
    : { blocks: [] };
  return {
    content: { start: from.content, blocks: content.blocks },
    reasoning: { start: from.reasoning, blocks: reasoning.blocks },
  };
}

/**
 * Block of an answer being streamed (#answer-in-progress): H2 "N.
 * Assistant, answer in progress", reasoning <details> (only once it has a
 * complete block), content. data-blocks = number of blocks shown (app.js
 * appends the next ones). Replaced by the stored message at the end.
 * After a tool round (options.continued: message N is already shown with
 * its actions) the block has no heading of its own.
 */
export function renderLiveMessage(ctx, texts, index, options = {}) {
  const { content, reasoning } = renderLiveBlocks(ctx, texts, index, undefined, options);
  return html`<div class="message message-assistant message-live" id="answer-in-progress" data-index="${index}"${options.continued ? html` data-continued="true"` : ''}>
${options.continued ? '' : html`<h2 id="answer-in-progress-heading" tabindex="-1">${ctx.t('message.headingLive', { n: index + 1, role: ctx.t('message.assistant') })}</h2>`}
<details class="reasoning"${reasoning.blocks.length ? '' : html` hidden`}>
<summary>${ctx.t('message.reasoningLive')}</summary>
<div class="reasoning-content markdown" data-blocks="${reasoning.blocks.length}">${raw(reasoning.blocks.join(''))}</div>
</details>
<div class="message-content markdown" data-blocks="${content.blocks.length}">${raw(content.blocks.join(''))}</div>
</div>
`;
}

/**
 * Displayed message at display index `index` (see displayGroups).
 * @param {Array} messages stored messages
 * @param {object} [options] displayOptions() + conversationId (branch
 *   form), groups (displayGroups(messages), computed when absent),
 *   inProgress (a tool loop still running: applies to the last group)
 */
export function renderMessageAt(ctx, messages, index, options = {}) {
  const groups = options.groups ?? displayGroups(messages);
  const g = groups[index];
  if (!g) return '';
  return renderMessage(ctx, groupMessage(messages.slice(g.start, g.end)), index, {
    showReasoning: options.showReasoning,
    conversationId: options.conversationId ?? null,
    code: options.code,
    inProgress: Boolean(options.inProgress) && index === groups.length - 1,
  });
}

/** Displayed messages [start..end) (one page), display indexes. */
export function renderMessages(ctx, allMessages, start, end, options = {}) {
  const groups = options.groups ?? displayGroups(allMessages);
  const out = [];
  for (let i = start; i < Math.min(end, groups.length); i++) out.push(renderMessageAt(ctx, allMessages, i, { ...options, groups }));
  return out;
}

const ERROR_SUMMARY_KEYS = {
  http: 'error.kind.http',
  provider: 'error.kind.provider',
  network: 'error.kind.network',
  timeout: 'error.kind.timeout',
  invalid_response: 'error.kind.invalidResponse',
};

/**
 * Error block (displayed, never stored).
 * @param {object} ctx {t}
 * @param {object} error {kind, message, status, details} (LlmError.toJSON()
 *   or {kind: 'internal', message})
 */
export function renderError(ctx, error) {
  const summaryKey = ERROR_SUMMARY_KEYS[error.kind] ?? 'error.kind.internal';
  const details = error.details === null || error.details === undefined
    ? null
    : typeof error.details === 'string' ? error.details : JSON.stringify(error.details, null, 2);
  return html`<div class="message message-error" data-role="error">
<h2 tabindex="-1">${ctx.t('message.error')}</h2>
<p>${ctx.t(summaryKey, { status: error.status ?? '?' })}</p>
${error.message ? html`<p class="error-message">${error.message}</p>` : ''}
${details ? html`<details>
<summary>${ctx.t('error.details')}</summary>
<pre class="error-details">${details}</pre>
</details>` : ''}
</div>
`;
}
