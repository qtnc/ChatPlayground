// Page layout: skip link, banner (app name, "Files" and "Balance" links, sidebar toggle,
// language menu),
// conversation sidebar (<nav>), <main>, then the option dialogs. Every page
// goes through it. The dialogs come after <main> so that the CSS rule
// ".sidebar[hidden] + main" (collapsed sidebar) keeps matching.

import { html, jsonForScript } from './html.js';
import { renderPagination, buildUrl } from './pagination.js';
import { formatDate } from './messages.js';
import { modelDialog } from './models.js';
import { parametersDialog } from './parameters.js';
import { systemPromptDialog } from './system-prompts.js';
import { DEFAULTS } from '../config.js';

/**
 * Language menu, built like the conversation options: <details> whose
 * summary names the current language, then a list of the languages; the
 * others are links to GET /lang/<code>?return=<this page> (sets the cookie,
 * redirects back), the current one is plain text.
 */
export function languageMenu(req, languages) {
  const current = languages.find((l) => l.code === req.locale)?.name ?? req.locale;
  return html`<details class="language-menu">
<summary>${req.t('language.summary', { name: current })}</summary>
<ul class="language-list">
${languages.map((l) => (l.code === req.locale
    ? html`<li><span lang="${l.code}">${l.name}</span></li>
`
    : html`<li><a href="${buildUrl(`/lang/${l.code}`, { return: req.originalUrl })}" lang="${l.code}" hreflang="${l.code}">${l.name}</a></li>
`))}</ul>
</details>`;
}

/** Document <title>: "title – app name" (just the app name if equal). */
export function layoutTitle(ctx, title) {
  const appName = ctx.t('app.name');
  return title === appName ? appName : ctx.t('page.title', { title, app: appName });
}

/** Display title of a conversation summary or conversation. */
export function conversationTitle(req, conversation) {
  const title = typeof conversation?.title === 'string' ? conversation.title.trim() : '';
  return title || req.t('conversation.untitled');
}

/** Summary text of a conversation's options: "Options for «title»". */
export function conversationOptionsLabel(ctx, conversation) {
  return ctx.t('sidebar.options', { title: conversationTitle(ctx, conversation) });
}

/**
 * One item of the conversation list: link "title, date of the last message"
 * (the comma is only heard: the date is on its own line visually), then a
 * collapsed <details> "Options for «title»" holding a list of links: open,
 * rename, generate a title (only with a title model), export (a plain
 * download link), delete. Rename and
 * delete lead to real pages (form, confirmation) without JavaScript;
 * app.js opens modal dialogs instead. "Generate a title" leads to a
 * confirmation page; app.js posts it at once.
 * @param {object} ctx {t, locale, formatLocale}
 * @param {object} c summary {id, title, updatedAt}
 * @param {object} [options]
 * @param {boolean} [options.current] aria-current="page"
 * @param {number} [options.cpage] list page, kept in the link when > 1
 * @param {string} [options.returnUrl] page to come back to after a rename or
 *   a deletion without JavaScript
 * @param {boolean} [options.canGenerateTitle] a title model is configured
 */
export function sidebarItem(ctx, c, { current = false, cpage = 1, returnUrl = '/', canGenerateTitle = false } = {}) {
  const date = formatDate(ctx, c.updatedAt);
  const href = buildUrl(`/c/${c.id}`, { cpage: cpage > 1 ? cpage : null });
  const title = conversationTitle(ctx, c);
  return html`<li class="conversation-item" data-conversation-id="${c.id}" data-title="${title}">
<a class="conversation-link" href="${href}"${current ? html` aria-current="page"` : ''}><span class="conversation-title">${title}</span>${date ? html`<span class="visually-hidden">, </span><time class="conversation-date" datetime="${c.updatedAt}">${date}</time>` : ''}</a>
<details class="conversation-options">
<summary>${conversationOptionsLabel(ctx, c)}</summary>
<ul class="conversation-actions">
<li><a href="${href}">${ctx.t('sidebar.open')}</a></li>
<li><a class="rename-link" href="${buildUrl(`/c/${c.id}/rename`, { return: returnUrl })}">${ctx.t('sidebar.rename')}</a></li>
${canGenerateTitle ? html`<li><a class="title-link" href="${buildUrl(`/c/${c.id}/title`, { return: returnUrl })}">${ctx.t('sidebar.generateTitle')}</a></li>
` : ''}<li><a class="export-link" href="/c/${c.id}/export">${ctx.t('sidebar.export')}</a></li>
<li><a class="delete-link" href="${buildUrl(`/c/${c.id}/delete`, { return: returnUrl })}">${ctx.t('sidebar.delete')}</a></li>
</ul>
</details>
</li>
`;
}

/**
 * Modal dialogs used by app.js for the sidebar options: rename (title field,
 * error shown inside the dialog, since the live region is inert while a
 * modal dialog is open) and delete confirmation (the text naming the
 * conversation is filled in by app.js). Without JavaScript the links lead
 * to the rename and confirmation pages instead.
 */
export function optionDialogs(ctx, { maxTitleLength = DEFAULTS.maxTitleLength } = {}) {
  return html`<dialog id="rename-dialog" class="confirm-dialog" aria-labelledby="rename-dialog-heading">
<h1 id="rename-dialog-heading">${ctx.t('rename.title')}</h1>
<form id="rename-dialog-form" method="post" action="" novalidate>
<label for="rename-dialog-title">${ctx.t('rename.label')}</label>
<input type="text" id="rename-dialog-title" name="title" maxlength="${maxTitleLength}" autocomplete="off" autofocus>
<p id="rename-dialog-error" class="field-error" role="alert" hidden></p>
<div class="dialog-actions">
<button type="submit">${ctx.t('rename.submit')}</button>
<button type="button" class="dialog-cancel">${ctx.t('rename.cancel')}</button>
</div>
</form>
</dialog>
<dialog id="delete-dialog" class="confirm-dialog" aria-labelledby="delete-dialog-heading" aria-describedby="delete-dialog-text">
<h1 id="delete-dialog-heading">${ctx.t('delete.title')}</h1>
<p id="delete-dialog-text"></p>
<form method="dialog" class="dialog-actions">
<button type="submit" value="confirm">${ctx.t('delete.confirm')}</button>
<button type="submit" value="cancel" autofocus>${ctx.t('delete.cancel')}</button>
</form>
</dialog>`;
}

/**
 * Sidebar content: "New conversation" + one page of conversation links
 * (newest first, each with its options) + pagination.
 * @param {object} req
 * @param {object} options
 * @param {Array} options.conversations summaries {id, title, updatedAt}
 * @param {string|null} [options.currentId] id of the conversation shown in
 *   main; null = the new conversation page ("New conversation" marked
 *   current); undefined (default) = another page (Files, parameters…:
 *   nothing marked)
 * @param {object} [options.pagination] paginate() result of the list
 * @param {(page: number) => string} [options.hrefFor] URL showing another
 *   page of the list (same main content)
 */
export function sidebar(req, { conversations = [], currentId = undefined, pagination = null, hrefFor = null, canGenerateTitle = false }) {
  const page = pagination?.page ?? 1;
  // The list page is kept when following a link from the sidebar.
  const keep = { cpage: page > 1 ? page : null };
  return html`<nav id="sidebar" class="sidebar" aria-labelledby="sidebar-heading" data-page="${page}" data-per-page="${pagination?.perPage ?? ''}">
<h2 id="sidebar-heading">${req.t('sidebar.heading')}</h2>
<p><a class="new-conversation" href="${buildUrl('/', keep)}"${currentId === null ? html` aria-current="page"` : ''}>${req.t('sidebar.new')}</a></p>
<p id="sidebar-empty"${conversations.length === 0 ? '' : html` hidden`}>${req.t('sidebar.empty')}</p>
${conversations.length === 0 ? '' : html`<ul class="conversation-list">
${conversations.map((c) => sidebarItem(req, c, { current: c.id === currentId, cpage: page, returnUrl: req.originalUrl, canGenerateTitle }))}</ul>`}
${hrefFor ? renderPagination(req, pagination, { label: req.t('pagination.conversations'), hrefFor, className: 'conversation-pagination' }) : ''}
</nav>`;
}

/**
 * @param {object} req express request (with req.locale, req.t)
 * @param {object} options
 * @param {string} options.title page title (the H1 text); the document
 *   <title> is "title - app name"
 * @param {*} options.body content of <main> (SafeHtml), starting with the H1
 * @param {*} options.sidebar sidebar markup (see sidebar()), or null
 * @param {boolean} [options.hasPrompt] the page contains the prompt textarea
 *   (#prompt): the skip link goes there, otherwise to <main>
 * @param {string|null} [options.conversationId] conversation shown on a chat
 *   page (null = new conversation), sent by app.js in its WebSocket hello;
 *   undefined on other pages (no WebSocket)
 * @param {object} [options.clientConfig] settings for app.js (JSON in the page)
 * @param {string[]} [options.providers] provider names (model dialog filter)
 * @param {number} [options.maxTitleLength] title field of the rename dialog
 * @param {object} options.i18n i18n instance (languages, client strings)
 * @param {boolean} [options.filesPage] the workspace page (/files): marks
 *   <main> for app.js (WebSocket for change notices) and the header link
 * @param {boolean} [options.balanceLink] a provider can give its balance:
 *   show the header link
 * @param {boolean} [options.balancePage] the balance page: marks that link
 * @param {*} [options.dialogs] more dialogs after <main>
 */
export function layout(req, { title, body, sidebar: sidebarHtml = null, hasPrompt = false, conversationId, clientConfig = {}, maxTitleLength, providers = [], i18n, filesPage = false, balanceLink = false, balancePage = false, dialogs = '' }) {
  const appName = req.t('app.name');
  return html`<!doctype html>
<html lang="${req.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${layoutTitle(req, title)}</title>
<link rel="stylesheet" href="/styles.css">
<script type="application/json" id="client-strings">${jsonForScript(i18n.clientStrings(req.locale))}</script>
<script type="application/json" id="client-config">${jsonForScript(clientConfig)}</script>
<script src="/app.js" defer></script>
</head>
<body>
<a class="skip-link" href="${hasPrompt ? '#prompt' : '#main'}">${req.t(hasPrompt ? 'skip.toPrompt' : 'skip.toContent')}</a>
<div class="page">
<header class="banner">
<a class="app-name" href="/">${appName}</a>
<a class="files-link" href="/files"${filesPage ? html` aria-current="page"` : ''}>${req.t('files.title')}</a>
${balanceLink ? html`<a class="balance-link" href="/balance"${balancePage ? html` aria-current="page"` : ''}>${req.t('balance.title')}</a>
` : ''}${sidebarHtml ? html`<button type="button" id="sidebar-toggle" class="sidebar-toggle" aria-controls="sidebar" aria-expanded="true" hidden>${req.t('sidebar.toggle')}</button>` : ''}
${languageMenu(req, i18n.languages())}
</header>
${sidebarHtml}
<main id="main" tabindex="-1"${conversationId === undefined ? '' : html` data-conversation-id="${conversationId ?? ''}"`}${filesPage ? html` data-files-page` : ''}>
${body}
<div id="live-status" class="live-status" role="status"></div>
</main>
${sidebarHtml ? optionDialogs(req, { maxTitleLength }) : ''}
${dialogs}
${hasPrompt ? html`${modelDialog(req, providers)}
${parametersDialog(req)}
${systemPromptDialog(req)}` : ''}
</div>
</body>
</html>
`;
}
