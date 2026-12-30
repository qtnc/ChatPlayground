// Page bodies (content of <main>). Wrapped by layout() in routes.js.

import { html } from './html.js';
import { renderMessages, formatNumber } from './messages.js';
import { renderPagination, buildUrl } from './pagination.js';
import { totalsBlock } from './totals.js';
import { formatSize } from '../attachments.js';
import { DEFAULTS } from '../config.js';

/**
 * Pagination of the messages, rendered above ("top") and below ("bottom")
 * the messages. Empty when there is a single page.
 * @param {object} ctx {t}
 * @param {object} p paginate() result
 * @param {object} options
 * @param {string|null} options.conversationId null on the new conversation page
 * @param {number} [options.cpage] page of the conversation list (kept in links)
 * @param {"top"|"bottom"} options.position
 */
export function messagePagination(ctx, p, { conversationId, cpage = 1, position }) {
  if (!conversationId) return '';
  return renderPagination(ctx, p, {
    label: ctx.t(position === 'top' ? 'pagination.messagesTop' : 'pagination.messagesBottom'),
    hrefFor: (page) => buildUrl(`/c/${conversationId}`, { page, cpage: cpage > 1 ? cpage : null }),
    className: 'message-pagination',
  });
}

/**
 * Conversation page: H1 = title, messages of the displayed page, waiting
 * notice, prompt form (send / stop).
 * @param {object} req
 * @param {object} options
 * @param {string} options.title
 * @param {Array} [options.messages] all stored messages of the conversation
 * @param {Array} [options.groups] displayGroups(messages) (pagination counts them)
 * @param {object} [options.display] displayOptions() of messages.js
 * @param {object} [options.pagination] paginate() result for the messages
 * @param {{index, html}|null} [options.live] answer being streamed
 *   (shown at the end of the messages when it belongs to the page)
 * @param {boolean} [options.pending] a request is in progress: rendered in
 *   the waiting state (stop button visible, send button hidden)
 * @param {string} [options.promptText] initial text of the prompt textarea
 * @param {string|null} [options.conversationId]
 * @param {number} [options.cpage] page of the conversation list (kept in links)
 * @param {*} [options.modelLine] lines after the prompt form (outside it, so
 *   they may hold forms): current model, generation parameters, system
 *   prompt (links opening their dialogs)
 * @param {object|null} [options.totals] conversationTotals() result (block
 *   at the end of the prompt options, hidden without answers)
 * @param {object} [options.attachments] file field (see attachmentsField)
 * @param {number} [options.maxMessageLength] characters (checked by app.js
 *   before sending, and by the server)
 */
export function conversationBody(req, {
  title, messages = [], groups = null, pagination = null, display = {}, pending = false, live = null, promptText = '', conversationId = null, cpage = 1, modelLine = '', totals = null,
  attachments = {}, maxMessageLength = DEFAULTS.maxMessageLength,
}) {
  const p = pagination ?? { page: 1, pageCount: 1, perPage: 20, total: 0, start: 0, end: 0 };
  const nav = (position) => messagePagination(req, p, { conversationId, cpage, position });
  return html`<h1 id="conversation-title">${title}</h1>
<div id="pagination-top">${nav('top')}</div>
<div id="messages" class="messages" data-page="${p.page}" data-page-count="${p.pageCount}" data-per-page="${p.perPage}" data-message-count="${p.total}" data-stored-count="${messages.length}">
${renderMessages(req, messages, p.start, p.end, { ...display, conversationId, groups: groups ?? undefined, inProgress: pending })}${live && live.index >= p.start && live.index < p.start + p.perPage ? live.html : ''}</div>
<div id="pagination-bottom">${nav('bottom')}</div>
<p id="new-messages-notice" class="notice" hidden></p>
<p id="waiting-notice" class="notice waiting-notice"${pending ? '' : html` hidden`}>${req.t('prompt.waiting')}</p>
<form id="prompt-form" class="prompt-form" method="post" action="#" data-max-length="${maxMessageLength}" data-max-length-text="${formatNumber(req, maxMessageLength)}">
<label for="prompt">${req.t('prompt.label')}</label>
<textarea id="prompt" name="text" rows="4" aria-describedby="prompt-help">
${promptText}</textarea>
<p id="prompt-help" class="help">${req.t('prompt.help')}</p>
${attachmentsField(req, attachments)}<div class="prompt-actions">
<button type="submit" id="send-button"${pending ? html` hidden` : ''}>${req.t('prompt.send')}</button>
<button type="button" id="stop-button"${pending ? '' : html` hidden`}>${req.t('prompt.stop')}</button>
</div>
</form>
<div id="prompt-options" class="prompt-options">
${modelLine}
${totalsBlock(req, totals)}
</div>`;
}

/**
 * File field of the prompt form and the list of attached files (filled by
 * app.js; hidden without JavaScript, like sending).
 * @param {object} req
 * @param {object} options
 * @param {number} [options.maxCount] files per message
 * @param {number} [options.maxSize] bytes per file
 * @param {number} [options.maxTotalSize] bytes for all the files of a message
 * @param {string[]} [options.modalities] input modalities of the selected
 *   model ([] = unknown: every kind accepted)
 * @param {Array} [options.initial] clientAttachment()s listed at load
 *   (attachments of an interrupted request)
 * @param {string|null} [options.workspaceFile] workspace file attached by
 *   app.js when the page loads (link "New conversation with this file")
 */
export function attachmentsField(req, {
  maxCount = DEFAULTS.maxAttachments, maxSize = DEFAULTS.maxAttachmentSize, maxTotalSize = DEFAULTS.maxAttachmentsTotalSize, modalities = [], initial = [], workspaceFile = null,
} = {}) {
  const sizeText = formatSize(req, maxSize);
  const totalText = formatSize(req, maxTotalSize);
  return html`<div id="attachments" class="attachments" hidden data-max-count="${maxCount}" data-max-size="${maxSize}" data-max-size-text="${sizeText}" data-max-total-size="${maxTotalSize}" data-max-total-size-text="${totalText}" data-modalities="${modalities.join(',')}" data-initial="${JSON.stringify(initial)}"${workspaceFile ? html` data-workspace-file="${workspaceFile}"` : ''}>
<label for="attachment-input">${req.t('attachments.label')}</label>
<input type="file" id="attachment-input" multiple aria-keyshortcuts="Control+U" aria-describedby="attachment-help attachment-error">
<p id="attachment-help" class="help">${req.t('attachments.help', { n: maxCount, size: sizeText, total: totalText })}</p>
<p id="attachment-error" class="field-error" hidden></p>
<p id="attachment-list-title" class="attachments-title" hidden></p>
<ul id="attachment-list" class="attachment-list" aria-labelledby="attachment-list-title" hidden></ul>
</div>
`;
}

/** 404 page body. */
export function notFoundBody(req, { title, text }) {
  return html`<h1>${title}</h1>
<p>${text}</p>
<p><a href="/">${req.t('notFound.home')}</a></p>`;
}

/** 500 page body (no details: they are logged on the server). */
export function errorBody(req) {
  return html`<h1>${req.t('error.title')}</h1>
<p>${req.t('error.text')}</p>
<p><a href="/">${req.t('notFound.home')}</a></p>`;
}

/**
 * Deletion confirmation page (used without JavaScript; app.js asks in a
 * modal dialog instead).
 * @param {object} req
 * @param {object} options {conversationId, title (display title), returnUrl}
 */
export function deleteConfirmBody(req, { conversationId, title, returnUrl }) {
  return html`<h1>${req.t('delete.title')}</h1>
<p>${req.t('delete.text', { title })}</p>
<form method="post" action="/c/${conversationId}/delete" class="dialog-actions">
<input type="hidden" name="return" value="${returnUrl}">
<button type="submit">${req.t('delete.confirm')}</button>
<a href="${returnUrl}">${req.t('delete.cancel')}</a>
</form>`;
}

/**
 * "Generate a title" page (used without JavaScript; app.js posts at once):
 * what will happen, then a form with the button and a cancel link; after a
 * failure, the error.
 * @param {object} req
 * @param {object} options {conversationId, title (current), model (title
 *   model name), error (message or null), returnUrl}
 */
export function generateTitleBody(req, { conversationId, title, model, error = null, returnUrl }) {
  return html`<h1>${req.t('generateTitle.title')}</h1>
<p>${req.t('generateTitle.text', { title, model })}</p>
${error ? html`<p class="field-error" role="alert">${error}</p>` : ''}
<form method="post" action="/c/${conversationId}/title">
<input type="hidden" name="return" value="${returnUrl}">
<div class="dialog-actions">
<button type="submit">${req.t('generateTitle.submit')}</button>
<a href="${returnUrl}">${req.t('generateTitle.cancel')}</a>
</div>
</form>`;
}

/**
 * Rename page (used without JavaScript; app.js uses a modal dialog).
 * @param {object} req
 * @param {object} options {conversationId, value (field content),
 *   error (message or null), returnUrl, maxLength (characters)}
 */
export function renameBody(req, { conversationId, value, error = null, returnUrl, maxLength = DEFAULTS.maxTitleLength }) {
  return html`<h1>${req.t('rename.title')}</h1>
<form method="post" action="/c/${conversationId}/rename">
<input type="hidden" name="return" value="${returnUrl}">
<label for="rename-title">${req.t('rename.label')}</label>
<input type="text" id="rename-title" name="title" value="${value}" required maxlength="${maxLength}"${error ? html` aria-invalid="true" aria-describedby="rename-error"` : ''}>
${error ? html`<p id="rename-error" class="field-error">${error}</p>` : ''}
<div class="dialog-actions">
<button type="submit">${req.t('rename.submit')}</button>
<a href="${returnUrl}">${req.t('rename.cancel')}</a>
</div>
</form>`;
}
