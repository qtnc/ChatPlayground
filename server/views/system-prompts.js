// System prompts: the line near the prompt (link naming the prompt in effect,
// and the "modified" notice), the choice list, the create / edit form and
// the delete confirmation. Each is used in a page (without JavaScript) and
// as a fragment loaded into the system prompt dialog by app.js. In the
// dialog the dialog title is the H1 and the contents start at H2.

import { html } from './html.js';
import { buildUrl } from './pagination.js';
import { MAX_NAME_LENGTH } from '../system-prompts.js';
import { DEFAULTS } from '../config.js';
import { formatNumber } from './messages.js';

/**
 * Line(s) near the prompt: link "System prompt: name" opening the dialog
 * (choice page without JavaScript), then, when the original of the
 * conversation's copy was edited, a notice with a button applying the new
 * version (a real form: it works without JavaScript).
 * @param {object} ctx
 * @param {object} options
 * @param {string|null} options.name name of the prompt in effect (null: none)
 * @param {string} options.href choice page
 * @param {boolean} [options.modified] show the notice
 * @param {string} [options.applyAction] URL applying the new version
 * @param {string} [options.returnUrl] page to come back to (without JavaScript)
 */
export function systemPromptArea(ctx, { name, href, modified = false, applyAction = '', returnUrl = '/' }) {
  return html`<div id="system-prompt-area">
<p class="system-prompt-line"><a id="system-prompt-link" role="button" href="${href}">${ctx.t('systemPrompt.line')} <span id="current-system-prompt">${name ?? ctx.t('systemPrompt.none')}</span></a></p>
${modified ? html`<form id="system-prompt-notice" class="system-prompt-notice" method="post" action="${applyAction}">
<input type="hidden" name="return" value="${returnUrl}">
<p class="notice">${ctx.t('systemPrompt.modified', { name })}</p>
<button type="submit">${ctx.t('systemPrompt.apply')}</button>
</form>
` : ''}</div>`;
}

/**
 * Choice list as one form: "No system prompt", then one H2 per prompt
 * holding the button that selects it, its content (collapsed) and links to
 * edit / delete it; a link to create one comes first.
 * @param {object} ctx
 * @param {object} options
 * @param {Array} options.prompts stored prompts, sorted by name
 * @param {string|null} options.currentId id of the prompt in effect (null: none)
 * @param {string} options.action URL the choice is posted to
 * @param {string} options.returnUrl page to go back to after choosing
 * @param {string} options.listUrl this choice page (edit / delete pages come back to it)
 */
export function systemPromptList(ctx, { prompts, currentId, action, returnUrl, listUrl }) {
  const currentTag = (on) => (on ? html` <span class="item-current">${ctx.t('systemPrompt.currentTag')}</span>` : '');
  const hidden = (name) => html`<span class="visually-hidden"> ${ctx.t('systemPrompt.quoted', { name })}</span>`;
  return html`<p><a class="system-prompt-create" href="${buildUrl('/system-prompts/new', { return: listUrl })}">${ctx.t('systemPrompt.create')}</a></p>
<form id="system-prompt-list-form" class="choice-list" method="post" action="${action}">
<input type="hidden" name="return" value="${returnUrl}">
<div class="choice-item${currentId === null ? ' is-current' : ''}">
<h2><button type="submit" name="systemPrompt" value="none" class="choice-select">${ctx.t('systemPrompt.noneButton')}</button>${currentTag(currentId === null)}</h2>
</div>
${prompts.length ? '' : html`<p>${ctx.t('systemPrompt.empty')}</p>
`}${prompts.map((p) => html`<div class="choice-item${p.id === currentId ? ' is-current' : ''}" data-id="${p.id}">
<h2><button type="submit" name="systemPrompt" value="${p.id}" class="choice-select">${p.name}</button>${currentTag(p.id === currentId)}</h2>
<details class="system-prompt-content">
<summary>${ctx.t('systemPrompt.contentOf', { name: p.name })}</summary>
<div class="system-prompt-text">${p.content}</div>
</details>
<ul class="system-prompt-actions">
<li><a class="system-prompt-edit" href="${buildUrl(`/system-prompts/${p.id}/edit`, { return: listUrl })}">${ctx.t('systemPrompt.edit')}${hidden(p.name)}</a></li>
<li><a class="system-prompt-delete" href="${buildUrl(`/system-prompts/${p.id}/delete`, { return: listUrl })}">${ctx.t('systemPrompt.delete')}${hidden(p.name)}</a></li>
</ul>
</div>
`)}</form>`;
}

/** Choice page (without JavaScript). */
export function systemPromptPageBody(ctx, { currentName, ...options }) {
  return html`<h1>${ctx.t('systemPrompt.title')}</h1>
<p>${ctx.t('systemPrompt.line')} <strong>${currentName ?? ctx.t('systemPrompt.none')}</strong></p>
<p><a href="${options.returnUrl}">${ctx.t('systemPrompt.back')}</a></p>
${systemPromptList(ctx, options)}`;
}

/** Error text of a field; maxContentLength: config maxSystemPromptLength. */
export function systemPromptErrorText(ctx, code, maxContentLength = DEFAULTS.maxSystemPromptLength) {
  const max = formatNumber(ctx, code === 'content_too_long' ? maxContentLength : MAX_NAME_LENGTH);
  return ctx.t(`systemPrompt.error.${code}`, { max });
}

/**
 * Create / edit form. Heading: H2 in the dialog, H1 on its own page.
 * @param {object} ctx
 * @param {object} options
 * @param {object|null} options.prompt prompt edited (null: new one)
 * @param {object} [options.values] texts typed (form shown again)
 * @param {object} [options.errors] field -> code (parseSystemPromptForm)
 * @param {string} options.action
 * @param {string} options.returnUrl
 * @param {boolean} [options.dialog]
 * @param {number} [options.maxContentLength] for the error text
 */
export function systemPromptForm(ctx, { prompt = null, values = null, errors = {}, action, returnUrl, dialog = false, maxContentLength }) {
  const title = prompt ? ctx.t('systemPrompt.editTitle', { name: prompt.name }) : ctx.t('systemPrompt.newTitle');
  const name = values?.name ?? prompt?.name ?? '';
  const content = values?.content ?? prompt?.content ?? '';
  const field = (id) => {
    const error = errors[id] ? systemPromptErrorText(ctx, errors[id], maxContentLength) : null;
    const describedBy = [error ? `sp-${id}-error` : null, id === 'content' ? 'sp-content-help' : null].filter(Boolean).join(' ');
    return {
      attrs: html`${describedBy ? html` aria-describedby="${describedBy}"` : ''}${error ? html` aria-invalid="true"` : ''}`,
      error: error ? html`<p id="sp-${id}-error" class="field-error">${error}</p>
` : '',
    };
  };
  const n = field('name');
  const c = field('content');
  // File field (JavaScript only, read by app.js into the textarea; it has
  // no name: never submitted).
  const maxLength = maxContentLength ?? DEFAULTS.maxSystemPromptLength;
  const maxText = formatNumber(ctx, maxLength);
  const heading = dialog
    ? html`<h2 id="system-prompt-form-heading" tabindex="-1">${title}</h2>`
    : html`<h1 id="system-prompt-form-heading">${title}</h1>`;
  return html`${heading}
<form id="system-prompt-form" class="system-prompt-form" method="post" action="${action}" novalidate aria-labelledby="system-prompt-form-heading">
<input type="hidden" name="return" value="${returnUrl}">
${Object.keys(errors).length && !dialog ? html`<p class="field-error error-summary">${ctx.t('systemPrompt.errorSummary')}</p>
` : ''}<div class="field">
<label for="sp-name">${ctx.t('systemPrompt.name')}</label>
<input type="text" id="sp-name" name="name" value="${name}" maxlength="${MAX_NAME_LENGTH}" autocomplete="off"${n.attrs}>
${n.error}</div>
<div class="field">
<label for="sp-content">${ctx.t('systemPrompt.contentLabel')}</label>
<textarea id="sp-content" name="content" rows="12"${c.attrs}>
${content}</textarea>
${c.error}<p id="sp-content-help" class="help">${ctx.t('systemPrompt.contentHelp')}</p>
</div>
<div class="field sp-file">
<label for="sp-file">${ctx.t('systemPrompt.fileLabel')}</label>
<input type="file" id="sp-file" aria-describedby="sp-file-help sp-file-error" data-max-length="${maxLength}" data-max-text="${maxText}">
<p id="sp-file-help" class="help">${ctx.t('systemPrompt.fileHelp', { max: maxText })}</p>
<p id="sp-file-error" class="field-error" role="alert" hidden></p>
</div>
<div class="dialog-actions">
<button type="submit">${ctx.t('systemPrompt.save')}</button>
${dialog ? html`<button type="button" class="dialog-back">${ctx.t('systemPrompt.cancel')}</button>` : html`<a href="${returnUrl}">${ctx.t('systemPrompt.cancel')}</a>`}
</div>
</form>`;
}

/** Delete confirmation. Heading: H2 in the dialog, H1 on its own page. */
export function systemPromptDeleteForm(ctx, { prompt, action, returnUrl, dialog = false }) {
  const title = ctx.t('systemPrompt.deleteTitle');
  return html`${dialog ? html`<h2 id="system-prompt-delete-heading" tabindex="-1">${title}</h2>` : html`<h1>${title}</h1>`}
<p id="system-prompt-delete-text">${ctx.t('systemPrompt.deleteText', { name: prompt.name })}</p>
<form id="system-prompt-delete-form" method="post" action="${action}" class="dialog-actions">
<input type="hidden" name="return" value="${returnUrl}">
<button type="submit">${ctx.t('systemPrompt.deleteConfirm')}</button>
${dialog ? html`<button type="button" class="dialog-back">${ctx.t('systemPrompt.cancel')}</button>` : html`<a href="${returnUrl}">${ctx.t('systemPrompt.cancel')}</a>`}
</form>`;
}

/**
 * Dialog shell, filled by app.js with the list, form or confirmation
 * fragments. Its title is an H1 (modal: the page behind is inert); results
 * and failures are reported by the dialog's own status element.
 */
export function systemPromptDialog(ctx) {
  return html`<dialog id="system-prompt-dialog" class="model-dialog system-prompt-dialog" aria-labelledby="system-prompt-dialog-heading">
<h1 id="system-prompt-dialog-heading">${ctx.t('systemPrompt.title')}</h1>
<p id="system-prompt-status" role="status"></p>
<p><button type="button" class="dialog-cancel">${ctx.t('systemPrompt.close')}</button></p>
<div id="system-prompt-dialog-content"></div>
</dialog>`;
}
