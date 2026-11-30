// Message rendering. The same functions render a full page and the fragments
// pushed over the WebSocket (single rendering code path).
// `ctx` is anything with `t(key, params)` and `locale` (an express request,
// or the per-socket context built in ws.js).
//
// Layout of one message:
//   <div class="message message-<role>" id="message-N">
//     <h2>N. Your message | Assistant, date</h2>  (omitted in a continued group)
//     [assistant] <details class="reasoning"> (reasoning, collapsed)
//     <div class="message-content markdown"> (user messages: line breaks kept;
//       assistant messages: ```buttons blocks become suggested replies)
//     [attachments] <div class="message-attachments"> "Attached files (N)" and
//       a list: link to the file (download), kind and size, small image
//     <details class="message-details"> "Details of message N": copy button
//       (shown by app.js), "Create a branch from message N" form, [assistant] model, system prompt, and a list:
//       tokens, cost, duration
// data-source holds the Markdown source (copy, text restored on stop);
// data-attachments the attached files (JSON, restored on stop).
//
// Consecutive messages of the same role (possible later with tools) form one
// display group: only the first one has a heading; storage keeps them apart.
// A group never spans two pages (the first message of a page has a heading).

import { html, raw } from './html.js';
import { renderMarkdown, renderCompleteBlocks } from '../markdown.js';
import { normalizeUsage } from '../llm.js';
import { clientAttachment } from '../attachments.js';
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

/** True if the message at `index` continues the group of the previous one. */
export function isContinued(messages, index, perPage = Infinity) {
  if (index <= 0) return false;
  const previous = messages[index - 1];
  if (!previous || previous.role !== messages[index]?.role) return false;
  return pageOfIndex(index - 1, perPage) === pageOfIndex(index, perPage);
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
    info.push(message.provider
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

/**
 * One message.
 * @param {object} ctx {t, locale, formatLocale}
 * @param {object} message stored message
 * @param {number} index position in the conversation (0-based)
 * @param {object} [options]
 * @param {boolean} [options.showReasoning] display returned reasoning
 * @param {boolean} [options.continued] continues the group of the previous
 *   message: no heading (the message itself is the focus target)
 * @param {string|null} [options.conversationId] adds the "Create a branch
 *   from message N" form (POST /c/<id>/branch)
 */
export function renderMessage(ctx, message, index, { showReasoning = true, continued = false, conversationId = null, code = {} } = {}) {
  const role = message.role === 'user' ? 'user' : 'assistant';
  const text = messageText(message);
  const reasoning = role === 'assistant' && showReasoning ? reasoningText(message) : null;
  const { info, list } = messageStats(ctx, message);
  const date = formatDate(ctx, message.date);
  const attachments = Array.isArray(message.attachments) && message.attachments.length ? message.attachments : null;
  const heading = continued
    ? ''
    : html`<h2 id="message-${index}-heading" tabindex="-1">${messageHeading(ctx, message, index)}</h2>
`;
  // A continued message has no heading: its date goes in the details.
  const continuedDate = continued && date
    ? html`<p><time datetime="${message.date}">${date}</time></p>
` : '';
  return html`<div class="message message-${role}${continued ? ' message-continued' : ''}" id="message-${index}" data-index="${index}" data-role="${role}" data-source="${text}"${attachments ? html` data-attachments="${JSON.stringify(attachments.map((a) => clientAttachment(ctx, a)))}"` : ''}${continued ? html` tabindex="-1"` : ''}>
${heading}${role === 'assistant' && message.incomplete ? html`<p class="notice message-incomplete">${ctx.t(message.incomplete === 'stopped' ? 'message.incompleteStopped' : 'message.incompleteError')}</p>
` : ''}${reasoning ? html`<details class="reasoning">
<summary>${ctx.t('message.reasoning')}</summary>
<div class="reasoning-content markdown">${raw(renderMarkdown(reasoning, { code: codeOptions(ctx, code, `message-${index + 1}-reasoning-code`) }))}</div>
</details>
` : ''}<div class="message-content markdown">${raw(renderMarkdown(text, { breaks: role === 'user', replies: role === 'assistant' ? repliesOptions(ctx, index) : null, code: codeOptions(ctx, code, `message-${index + 1}-code`) }))}</div>
${renderAttachments(ctx, attachments, index, conversationId)}${role === 'assistant' ? renderGenerated(ctx, message, index, conversationId) : ''}<details class="message-details">
<summary>${ctx.t('message.details', { n: index + 1 })}</summary>
${continuedDate}<div class="message-actions"><button type="button" class="copy-button">${ctx.t('message.copy')}</button>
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
 */
export function renderLiveMessage(ctx, texts, index, options = {}) {
  const { content, reasoning } = renderLiveBlocks(ctx, texts, index, undefined, options);
  return html`<div class="message message-assistant message-live" id="answer-in-progress" data-index="${index}">
<h2 id="answer-in-progress-heading" tabindex="-1">${ctx.t('message.headingLive', { n: index + 1, role: ctx.t('message.assistant') })}</h2>
<details class="reasoning"${reasoning.blocks.length ? '' : html` hidden`}>
<summary>${ctx.t('message.reasoningLive')}</summary>
<div class="reasoning-content markdown" data-blocks="${reasoning.blocks.length}">${raw(reasoning.blocks.join(''))}</div>
</details>
<div class="message-content markdown" data-blocks="${content.blocks.length}">${raw(content.blocks.join(''))}</div>
</div>
`;
}

/**
 * Message at `index` of a conversation, grouped with its predecessor if needed.
 * @param {object} [options] displayOptions() + conversationId (branch form)
 */
export function renderMessageAt(ctx, messages, index, options = {}) {
  return renderMessage(ctx, messages[index], index, {
    showReasoning: options.showReasoning,
    conversationId: options.conversationId ?? null,
    continued: isContinued(messages, index, options.perPage),
    code: options.code,
  });
}

/** Messages allMessages[start..end) (one page). */
export function renderMessages(ctx, allMessages, start, end, options = {}) {
  const out = [];
  for (let i = start; i < end; i++) out.push(renderMessageAt(ctx, allMessages, i, options));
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
