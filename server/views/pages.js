// Page bodies (content of <main>). Wrapped by layout() in routes.js.

import { html } from './html.js';
import { renderMessages } from './messages.js';

/**
 * Conversation page: H1 = title, messages of the displayed page, waiting
 * notice, prompt form (send / stop).
 * @param {object} req
 * @param {object} options
 * @param {string} options.title
 * @param {Array} [options.messages] stored messages of the displayed page
 * @param {object} [options.pagination] paginate() result for the messages
 * @param {boolean} [options.pending] a request is in progress: rendered in
 *   the waiting state (stop button visible, send button hidden)
 * @param {string} [options.promptText] initial text of the prompt textarea
 */
export function conversationBody(req, { title, messages = [], pagination = null, pending = false, promptText = '' }) {
  const p = pagination ?? { page: 1, pageCount: 1, perPage: 20, total: 0, start: 0 };
  return html`<h1 id="conversation-title">${title}</h1>
<div id="messages" class="messages" data-page="${p.page}" data-page-count="${p.pageCount}" data-per-page="${p.perPage}" data-message-count="${p.total}">
${renderMessages(req, messages, p.start)}</div>
<p id="new-messages-notice" class="notice" hidden></p>
<p id="waiting-notice" class="notice waiting-notice"${pending ? '' : html` hidden`}>${req.t('prompt.waiting')}</p>
<form id="prompt-form" class="prompt-form" method="post" action="#">
<label for="prompt">${req.t('prompt.label')}</label>
<textarea id="prompt" name="text" rows="4" aria-describedby="prompt-help">
${promptText}</textarea>
<p id="prompt-help" class="help">${req.t('prompt.help')}</p>
<div class="prompt-actions">
<button type="submit" id="send-button"${pending ? html` hidden` : ''}>${req.t('prompt.send')}</button>
<button type="button" id="stop-button"${pending ? '' : html` hidden`}>${req.t('prompt.stop')}</button>
</div>
</form>`;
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
