// HTTP routes (pages and form endpoints).

import express from 'express';
import { layout, sidebar, conversationTitle } from './views/layout.js';
import { conversationBody, notFoundBody, errorBody } from './views/pages.js';
import { LANG_COOKIE } from './i18n.js';
import { paginate } from './pagination.js';
import { displayOptions } from './views/messages.js';
import { buildUrl } from './views/pagination.js';

const ONE_YEAR_SECONDS = 365 * 24 * 3600;
const DEFAULT_CONVERSATIONS_PER_PAGE = 25;
const DEFAULT_MESSAGES_PER_PAGE = 20;

/** Only allow local redirect targets ("/path", not "//host" or "http://…"). */
export function safeReturnUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value;
}

export function createRouter({ config = {}, storage, jobs = null, chat = null, i18n }) {
  const router = express.Router();
  const perPage = config.conversationsPerPage ?? DEFAULT_CONVERSATIONS_PER_PAGE;
  const messagesPerPage = config.messagesPerPage ?? DEFAULT_MESSAGES_PER_PAGE;
  const clientConfig = { focusOnAnswer: config.focusOnAnswer ?? 'auto' };
  const display = { ...displayOptions(config), perPage: messagesPerPage };

  /**
   * Sidebar showing the list page ?cpage=N.
   * @param {string} path path of the page (list page links stay on it)
   * @param {object} [keep] other query parameters kept in list page links
   * @returns {Promise<{html, cpage: number}>} cpage: effective list page
   */
  async function sidebarFor(req, currentId, path = '/', keep = {}) {
    const list = await storage.listConversations({ page: req.query.cpage, perPage });
    const html = sidebar(req, {
      conversations: list.items,
      currentId,
      pagination: list,
      hrefFor: (n) => buildUrl(path, { ...keep, cpage: n > 1 ? n : null }),
    });
    return { html, cpage: list.page };
  }

  function send(req, res, status, options) {
    res.status(status).type('html').send(String(layout(req, { clientConfig, ...options, i18n })));
  }

  async function sendNotFound(req, res, kind) {
    const title = req.t(kind === 'conversation' ? 'notFound.conversationTitle' : 'notFound.title');
    const text = req.t(kind === 'conversation' ? 'notFound.conversationText' : 'notFound.text');
    send(req, res, 404, { title, body: notFoundBody(req, { title, text }), sidebar: (await sidebarFor(req, undefined)).html });
  }

  router.get('/', async (req, res) => {
    const title = req.t('conversation.new');
    send(req, res, 200, {
      title, body: conversationBody(req, { title, pagination: paginate(0, 1, messagesPerPage) }), sidebar: (await sidebarFor(req, null)).html, hasPrompt: true, conversationId: null,
    });
  });

  router.get('/c/:id', async (req, res) => {
    // With chat: an interrupted request is repaired first and its text put
    // back into the prompt.
    const loaded = chat
      ? await chat.loadForDisplay(req.params.id)
      : { conversation: await storage.getConversation(req.params.id), removedText: null };
    const conversation = loaded?.conversation;
    if (!conversation) return sendNotFound(req, res, 'conversation');
    const title = conversationTitle(req, conversation);
    // Opens on the last page; ?page=N shows another one.
    const pagination = paginate(conversation.messages.length, req.query.page, messagesPerPage, 'last');
    const path = `/c/${conversation.id}`;
    const side = await sidebarFor(req, conversation.id, path, { page: req.query.page === undefined ? null : pagination.page });
    const body = conversationBody(req, {
      conversationId: conversation.id,
      cpage: side.cpage,
      title,
      messages: conversation.messages,
      pagination,
      display,
      pending: jobs?.isPending(conversation.id) ?? false,
      promptText: loaded.removedText ?? '',
    });
    send(req, res, 200, {
      title, body, sidebar: side.html, hasPrompt: true, conversationId: conversation.id,
    });
  });

  router.post('/lang', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    const lang = req.body?.lang;
    if (i18n.supported.includes(lang)) {
      res.cookie(LANG_COOKIE, lang, { maxAge: ONE_YEAR_SECONDS * 1000, sameSite: 'lax', httpOnly: true, path: '/' });
    }
    res.redirect(303, safeReturnUrl(req.body?.return));
  });

  router.use((req, res) => sendNotFound(req, res, 'page'));

  // Express error handler (4 arguments). Details are logged, never shown.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    console.error(`Error on ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return res.end();
    send(req, res, 500, { title: req.t('error.title'), body: errorBody(req) });
  });

  return router;
}
