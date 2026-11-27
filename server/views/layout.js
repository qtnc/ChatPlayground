// Page layout: skip link, banner (app name + sidebar toggle), conversation
// sidebar (<nav>), <main>, footer (language menu). Every page goes through it.

import { html, jsonForScript } from './html.js';
import { renderPagination, buildUrl } from './pagination.js';
import { formatDate } from './messages.js';

/** Language menu: works without JavaScript (POST /lang, then redirect back). */
export function languageForm(req, languages) {
  return html`<form method="post" action="/lang" class="language-form">
  <input type="hidden" name="return" value="${req.originalUrl}">
  <label for="language-select">${req.t('language.label')}</label>
  <select id="language-select" name="lang">
    ${languages.map((l) => html`<option value="${l.code}" lang="${l.code}"${l.code === req.locale ? html` selected` : ''}>${l.name}</option>`)}
  </select>
  <button type="submit">${req.t('language.submit')}</button>
</form>`;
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

/**
 * One item of the conversation list: link "title, date of the last message"
 * (the comma is only heard: the date is on its own line visually).
 * @param {object} ctx {t, locale, formatLocale}
 * @param {object} c summary {id, title, updatedAt}
 * @param {object} [options]
 * @param {boolean} [options.current] aria-current="page"
 * @param {number} [options.cpage] list page, kept in the link when > 1
 */
export function sidebarItem(ctx, c, { current = false, cpage = 1 } = {}) {
  const date = formatDate(ctx, c.updatedAt);
  return html`<li><a href="${buildUrl(`/c/${c.id}`, { cpage: cpage > 1 ? cpage : null })}"${current ? html` aria-current="page"` : ''}><span class="conversation-title">${conversationTitle(ctx, c)}</span>${date ? html`<span class="visually-hidden">, </span><time class="conversation-date" datetime="${c.updatedAt}">${date}</time>` : ''}</a></li>
`;
}

/**
 * Sidebar content: "New conversation" + one page of conversation links
 * (newest first) + pagination. Dates and options come in step 11.
 * @param {object} req
 * @param {object} options
 * @param {Array} options.conversations summaries {id, title, updatedAt}
 * @param {string|null} options.currentId id of the conversation shown in main
 * @param {object} [options.pagination] paginate() result of the list
 * @param {(page: number) => string} [options.hrefFor] URL showing another
 *   page of the list (same main content)
 */
export function sidebar(req, { conversations = [], currentId = null, pagination = null, hrefFor = null }) {
  const page = pagination?.page ?? 1;
  // The list page is kept when following a link from the sidebar.
  const keep = { cpage: page > 1 ? page : null };
  return html`<nav id="sidebar" class="sidebar" aria-labelledby="sidebar-heading" data-page="${page}" data-per-page="${pagination?.perPage ?? ''}">
<h2 id="sidebar-heading">${req.t('sidebar.heading')}</h2>
<p><a href="${buildUrl('/', keep)}"${currentId === null ? html` aria-current="page"` : ''}>${req.t('sidebar.new')}</a></p>
${conversations.length === 0
    ? html`<p id="sidebar-empty">${req.t('sidebar.empty')}</p>`
    : html`<ul class="conversation-list">
${conversations.map((c) => sidebarItem(req, c, { current: c.id === currentId, cpage: page }))}</ul>`}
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
 * @param {object} options.i18n i18n instance (languages, client strings)
 */
export function layout(req, { title, body, sidebar: sidebarHtml = null, hasPrompt = false, conversationId, clientConfig = {}, i18n }) {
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
${sidebarHtml ? html`<button type="button" id="sidebar-toggle" class="sidebar-toggle" aria-controls="sidebar" aria-expanded="true" hidden>${req.t('sidebar.toggle')}</button>` : ''}
</header>
${sidebarHtml}
<main id="main" tabindex="-1"${conversationId === undefined ? '' : html` data-conversation-id="${conversationId ?? ''}"`}>
${body}
<div id="live-status" class="live-status" role="status"></div>
</main>
<footer class="footer">
${languageForm(req, i18n.languages())}
</footer>
</div>
</body>
</html>
`;
}
