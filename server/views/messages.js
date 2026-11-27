// Message rendering. The same functions render a full page and the fragments
// pushed over the WebSocket (single rendering code path).
// `ctx` is anything with `t(key, params)` and `locale` (an express request,
// or the per-socket context built in ws.js).
//
// Step 8: plain text content. Markdown, dates, stats, reasoning and grouping
// of consecutive same-role messages come in step 9.

import { html } from './html.js';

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

/** Page (1-based) holding the message at `index`. */
export function pageOfIndex(index, perPage) {
  return Math.floor(index / perPage) + 1;
}

/**
 * One message.
 * @param {object} ctx {t}
 * @param {object} message stored message
 * @param {number} index position in the conversation (0-based)
 */
export function renderMessage(ctx, message, index) {
  const role = message.role === 'user' ? 'user' : 'assistant';
  const heading = ctx.t(role === 'user' ? 'message.user' : 'message.assistant');
  return html`<div class="message message-${role}" id="message-${index}" data-index="${index}" data-role="${role}">
<h2 id="message-${index}-heading" tabindex="-1">${heading}</h2>
<div class="message-content message-text">${messageText(message)}</div>
</div>
`;
}

/** Messages of one page. */
export function renderMessages(ctx, messages, start) {
  return messages.map((m, i) => renderMessage(ctx, m, start + i));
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
