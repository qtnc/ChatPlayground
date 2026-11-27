// Page bodies (content of <main>). Wrapped by layout() in routes.js.

import { html } from './html.js';

/**
 * Conversation page: H1 = title, messages area, prompt form.
 * Message rendering comes in step 9, sending in step 8.
 */
export function conversationBody(req, { title }) {
  return html`<h1 id="conversation-title">${title}</h1>
<div id="messages" class="messages"></div>
<form id="prompt-form" class="prompt-form" method="post" action="#">
<label for="prompt">${req.t('prompt.label')}</label>
<textarea id="prompt" name="text" rows="4"></textarea>
<div class="prompt-actions">
<button type="submit" id="send-button">${req.t('prompt.send')}</button>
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
