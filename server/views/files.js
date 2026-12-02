// Workspace page (step 26): the list of the workspace files with their
// options (open, download, rename, delete), the space used, the upload
// field (JavaScript only, like attachments), the rename / delete pages used
// without JavaScript and the dialogs used with it.

import { html } from './html.js';
import { formatDate, formatNumber } from './messages.js';
import { renderPagination, buildUrl } from './pagination.js';
import { formatSize } from '../attachments.js';

/** URL of a workspace file, plus an optional action ("download", "rename"…). */
export function fileHref(name, action = '') {
  return `/files/${encodeURIComponent(name)}${action ? `/${action}` : ''}`;
}

/** Id of the link of a file in the list (focus kept across reloads). */
export const fileLinkId = (name) => `file-${encodeURIComponent(name.toLowerCase())}`;

const KINDS = ['text', 'image', 'audio', 'video', 'pdf', 'other'];
export const fileKindText = (ctx, kind) => ctx.t(`files.kind.${KINDS.includes(kind) ? kind : 'other'}`);

/** Text of a workspace error (WorkspaceError code and params) for the user. */
export function workspaceErrorText(ctx, err) {
  const p = err?.params ?? {};
  switch (err?.code) {
    case 'invalid_name': return ctx.t(p.problem === 'empty' ? 'files.error.emptyName' : 'files.error.invalidName', { name: p.name ?? '' });
    case 'not_found': return ctx.t('files.error.notFound', { name: p.name ?? '' });
    case 'exists': return ctx.t('files.error.exists', { name: p.name ?? '' });
    case 'too_large': return ctx.t('files.error.tooLarge', { size: formatSize(ctx, p.max ?? 0) });
    case 'too_many_files': return ctx.t('files.error.tooManyFiles', { n: formatNumber(ctx, p.max ?? 0) });
    case 'workspace_full': return ctx.t('files.error.full', { size: formatSize(ctx, p.max ?? 0) });
    case 'empty': return ctx.t('files.error.empty');
    default: return ctx.t('files.error.failed');
  }
}

/** "3 files of 100, 1.2 MB of 100 MB used" */
export function usageText(ctx, usage) {
  return ctx.t('files.usage', {
    n: formatNumber(ctx, usage.files), max: formatNumber(ctx, usage.maxFiles),
    size: formatSize(ctx, usage.size), maxSize: formatSize(ctx, usage.maxSize),
  });
}

/**
 * One file of the list: link "name" (opens it), its kind, size and date,
 * then a collapsed <details> "Options for «name»" with Open, Download,
 * New conversation with this file (attached by app.js on the new
 * conversation page), Rename and Delete links (pages without JavaScript,
 * dialogs with it).
 */
export function fileItem(ctx, f, { returnUrl = '/files' } = {}) {
  const date = formatDate(ctx, f.updatedAt);
  const info = ctx.t('files.info', { kind: fileKindText(ctx, f.kind), size: formatSize(ctx, f.size), date: date ?? '' });
  return html`<li class="file-item" data-name="${f.name}">
<a class="file-link" id="${fileLinkId(f.name)}" href="${fileHref(f.name)}">${f.name}</a><span class="visually-hidden">, </span><span class="file-info">${info}</span>
<details class="file-options">
<summary>${ctx.t('files.options', { name: f.name })}</summary>
<ul class="file-actions">
<li><a href="${fileHref(f.name)}">${ctx.t('files.open')}</a></li>
<li><a href="${fileHref(f.name, 'download')}" download="${f.name}">${ctx.t('files.download')}</a></li>
<li><a class="file-attach-link" href="${buildUrl('/', { attach: f.name })}">${ctx.t('files.newConversation')}</a></li>
<li><a class="file-rename-link" href="${buildUrl(fileHref(f.name, 'rename'), { return: returnUrl })}">${ctx.t('files.rename')}</a></li>
<li><a class="file-delete-link" href="${buildUrl(fileHref(f.name, 'delete'), { return: returnUrl })}">${ctx.t('files.delete')}</a></li>
</ul>
</details>
</li>
`;
}

/**
 * Body of /files.
 * @param {object} ctx request
 * @param {object} options
 * @param {Array} options.files files of the displayed page {name, kind, size, updatedAt}
 * @param {object} options.usage workspace.usage()
 * @param {object} options.pagination paginate() result
 * @param {string} options.returnUrl this page (rename / delete come back to it)
 */
export function filesBody(ctx, { files, usage, pagination, returnUrl }) {
  const nav = renderPagination(ctx, pagination, {
    label: ctx.t('pagination.files'),
    hrefFor: (page) => buildUrl('/files', { page: page > 1 ? page : null }),
    className: 'file-pagination',
  });
  const maxSize = formatSize(ctx, usage.maxFileSize);
  return html`<h1 id="files-title">${ctx.t('files.title')}</h1>
<p class="help">${ctx.t('files.intro')}</p>
<p id="files-usage">${usageText(ctx, usage)}</p>
<div id="files-upload" class="files-upload" hidden data-max-size="${usage.maxFileSize}" data-max-size-text="${maxSize}">
<label for="files-input">${ctx.t('files.upload')}</label>
<input type="file" id="files-input" multiple aria-describedby="files-upload-help files-upload-error">
<p id="files-upload-help" class="help">${ctx.t('files.uploadHelp', { size: maxSize })}</p>
<p id="files-upload-error" class="field-error" hidden></p>
</div>
<p id="files-changed" class="notice" hidden>${ctx.t('files.changed')} <a href="${returnUrl}" id="files-reload">${ctx.t('files.reload')}</a></p>
<h2 id="files-list-heading">${ctx.t('files.listHeading', { n: formatNumber(ctx, pagination.total) })}</h2>
${files.length === 0 ? html`<p>${ctx.t('files.empty')}</p>` : html`<ul class="file-list" aria-labelledby="files-list-heading">
${files.map((f) => fileItem(ctx, f, { returnUrl }))}</ul>`}
${nav}`;
}

/** Rename page (without JavaScript): name field, error, Rename / Cancel. */
export function fileRenameBody(ctx, { name, value, error = null, returnUrl }) {
  return html`<h1>${ctx.t('files.renameTitle', { name })}</h1>
<form method="post" action="${fileHref(name, 'rename')}">
<input type="hidden" name="return" value="${returnUrl}">
<label for="file-rename-name">${ctx.t('files.renameLabel')}</label>
<input type="text" id="file-rename-name" name="name" value="${value}" required autocomplete="off"${error ? html` aria-invalid="true" aria-describedby="file-rename-error"` : ''}>
${error ? html`<p id="file-rename-error" class="field-error">${error}</p>` : ''}
<div class="dialog-actions">
<button type="submit">${ctx.t('files.renameSubmit')}</button>
<a href="${returnUrl}">${ctx.t('files.cancel')}</a>
</div>
</form>`;
}

/** Delete confirmation page (without JavaScript). */
export function fileDeleteBody(ctx, { name, returnUrl }) {
  return html`<h1>${ctx.t('files.deleteTitle')}</h1>
<p>${ctx.t('files.deleteText', { name })}</p>
<form method="post" action="${fileHref(name, 'delete')}" class="dialog-actions">
<input type="hidden" name="return" value="${returnUrl}">
<button type="submit">${ctx.t('files.deleteConfirm')}</button>
<a href="${returnUrl}">${ctx.t('files.cancel')}</a>
</form>`;
}

/**
 * Modal dialogs of the file options (app.js): rename (name field, error
 * inside the dialog) and delete confirmation (text filled in by app.js).
 */
export function fileDialogs(ctx) {
  return html`<dialog id="file-rename-dialog" class="confirm-dialog" aria-labelledby="file-rename-dialog-heading">
<h1 id="file-rename-dialog-heading"></h1>
<form id="file-rename-dialog-form" method="post" action="" novalidate>
<label for="file-rename-dialog-name">${ctx.t('files.renameLabel')}</label>
<input type="text" id="file-rename-dialog-name" name="name" autocomplete="off">
<p id="file-rename-dialog-error" class="field-error" role="alert" hidden></p>
<div class="dialog-actions">
<button type="submit">${ctx.t('files.renameSubmit')}</button>
<button type="button" class="dialog-cancel">${ctx.t('files.cancel')}</button>
</div>
</form>
</dialog>
<dialog id="file-delete-dialog" class="confirm-dialog" aria-labelledby="file-delete-dialog-heading" aria-describedby="file-delete-dialog-text">
<h1 id="file-delete-dialog-heading">${ctx.t('files.deleteTitle')}</h1>
<p id="file-delete-dialog-text"></p>
<form method="dialog" class="dialog-actions">
<button type="submit" value="confirm">${ctx.t('files.deleteConfirm')}</button>
<button type="submit" value="cancel" autofocus>${ctx.t('files.cancel')}</button>
</form>
</dialog>`;
}
