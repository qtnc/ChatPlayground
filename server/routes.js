// HTTP routes (pages and form endpoints).

import express from 'express';
import { layout, sidebar, conversationTitle, layoutTitle, conversationOptionsLabel } from './views/layout.js';
import { conversationBody, notFoundBody, errorBody, deleteConfirmBody, renameBody } from './views/pages.js';
import { LANG_COOKIE } from './i18n.js';
import { paginate } from './pagination.js';
import { displayOptions } from './views/messages.js';
import { buildUrl } from './views/pagination.js';
import { ChatError } from './chat.js';
import { isValidId } from './storage/index.js';
import { modelLine, modelList, modelPageBody } from './views/models.js';
import { parametersLine, parametersForm, parametersPageBody, parametersSummary } from './views/parameters.js';
import { parseParametersForm } from './parameters.js';
import { html } from './views/html.js';

const ONE_YEAR_SECONDS = 365 * 24 * 3600;
const DEFAULT_CONVERSATIONS_PER_PAGE = 25;
const DEFAULT_MESSAGES_PER_PAGE = 20;

/** After deleting a conversation, never go back to one of its pages. */
export function returnAfterDelete(returnUrl, conversationId) {
  const url = safeReturnUrl(returnUrl);
  const own = `/c/${conversationId}`;
  return url === own || url.startsWith(`${own}?`) || url.startsWith(`${own}/`) || url.startsWith(`${own}#`) ? '/' : url;
}

/** Only allow local redirect targets ("/path", not "//host" or "http://…"). */
export function safeReturnUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value;
}

/** Models stand-in when the app is created without a models instance (tests). */
const NO_MODELS = { nameOf: (id) => id, peek: () => null, list: async () => [], get: async () => null };

export function createRouter({ config = {}, storage, jobs = null, chat = null, models = NO_MODELS, i18n }) {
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

  /**
   * Lines near the prompt: link naming the current model (opens the model
   * choice), then link naming the generation parameters in effect.
   */
  function promptLinesFor(req, conversationId, settings) {
    const modelId = settings?.model ?? config.defaultModel;
    const base = conversationId ? `/c/${conversationId}` : '';
    return html`${modelLine(req, { modelName: models.nameOf(modelId), href: buildUrl(`${base}/model`, { return: req.originalUrl }) })}
${parametersLine(req, { summary: parametersSummary(req, settings, models.peek(modelId)), href: buildUrl(`${base}/parameters`, { return: req.originalUrl }) })}`;
  }

  async function newConversationSettings() {
    return chat ? chat.newConversationSettings() : { model: config.defaultModel };
  }

  async function newConversationModel() {
    return (await newConversationSettings()).model ?? config.defaultModel;
  }

  router.get('/', async (req, res) => {
    const title = req.t('conversation.new');
    const model = promptLinesFor(req, null, await newConversationSettings());
    send(req, res, 200, {
      title, body: conversationBody(req, { title, pagination: paginate(0, 1, messagesPerPage), modelLine: model }), sidebar: (await sidebarFor(req, null)).html, hasPrompt: true, conversationId: null,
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
      modelLine: promptLinesFor(req, conversation.id, conversation.settings),
    });
    send(req, res, 200, {
      title, body, sidebar: side.html, hasPrompt: true, conversationId: conversation.id,
    });
  });

  // ---- Conversation management (rename / delete). Without JavaScript the
  // sidebar links lead to a rename page and a delete confirmation page whose
  // forms redirect (303) to the "return" page. app.js opens dialogs instead
  // and posts with fetch and "Accept: application/json" to get JSON back:
  // {ok: true, ...} or {error: code} with status 400/404.

  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const wantsJson = (req) => req.accepts(['html', 'json']) === 'json';
  const RENAME_ERRORS = { empty_title: 'rename.emptyTitle', too_long: 'rename.titleTooLong' };

  async function findConversation(id) {
    return isValidId(id) ? storage.getConversation(id) : null;
  }

  async function sendRenamePage(req, res, status, { conversation, value, error = null, returnUrl }) {
    const title = req.t('rename.title');
    send(req, res, status, {
      title,
      body: renameBody(req, { conversationId: conversation.id, value, error, returnUrl }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  router.get('/c/:id/rename', async (req, res) => {
    const conversation = await findConversation(req.params.id);
    if (!conversation) return sendNotFound(req, res, 'conversation');
    await sendRenamePage(req, res, 200, { conversation, value: conversationTitle(req, conversation), returnUrl: safeReturnUrl(req.query.return) });
  });

  router.post('/c/:id/rename', form, async (req, res, next) => {
    if (!chat) return next();
    const returnUrl = safeReturnUrl(req.body?.return);
    try {
      const { conversation } = await chat.rename(req.params.id, req.body?.title);
      if (!wantsJson(req)) return res.redirect(303, returnUrl);
      res.json({
        ok: true,
        title: conversation.title,
        documentTitle: layoutTitle(req, conversation.title),
        optionsLabel: conversationOptionsLabel(req, conversation),
      });
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      const status = err.code === 'not_found' ? 404 : 400;
      if (wantsJson(req)) return res.status(status).json({ error: err.code });
      const conversation = status === 404 ? null : await findConversation(req.params.id);
      if (!conversation) return sendNotFound(req, res, 'conversation');
      // The form again, with the typed value and the error.
      const value = typeof req.body?.title === 'string' ? req.body.title : '';
      await sendRenamePage(req, res, 400, { conversation, value, error: req.t(RENAME_ERRORS[err.code] ?? 'rename.invalid'), returnUrl });
    }
  });

  router.get('/c/:id/delete', async (req, res) => {
    const conversation = await findConversation(req.params.id);
    if (!conversation) return sendNotFound(req, res, 'conversation');
    const title = req.t('delete.title');
    const returnUrl = safeReturnUrl(req.query.return);
    send(req, res, 200, {
      title,
      body: deleteConfirmBody(req, { conversationId: conversation.id, title: conversationTitle(req, conversation), returnUrl }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  });

  router.post('/c/:id/delete', form, async (req, res, next) => {
    if (!chat) return next();
    try {
      await chat.remove(req.params.id);
      if (!wantsJson(req)) return res.redirect(303, returnAfterDelete(req.body?.return, req.params.id));
      res.json({ ok: true });
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      const status = err.code === 'not_found' ? 404 : 400;
      if (wantsJson(req)) return res.status(status).json({ error: err.code });
      return sendNotFound(req, res, 'conversation');
    }
  });

  // Language menu links: store the choice in a cookie, go back to the page.
  // A GET with a side effect, acceptable for a display preference (links
  // work everywhere, no form needed).
  // ---- Model choice. GET /c/:id/model (or /model for the next new
  // conversation) is the choice page without JavaScript; with ?fragment=1
  // it returns only the list (one H2 per model), loaded into the dialog by
  // app.js. POST selects a model (303 to "return", or JSON for app.js).

  async function modelTarget(req) {
    if (req.params.id === undefined) return { conversationId: null, currentId: await newConversationModel(), action: '/model' };
    const conversation = isValidId(req.params.id) ? await storage.getConversation(req.params.id) : null;
    if (!conversation) return null;
    return { conversationId: conversation.id, currentId: conversation.settings?.model ?? config.defaultModel, action: `/c/${conversation.id}/model` };
  }

  async function modelPage(req, res) {
    const target = await modelTarget(req);
    if (!target) return sendNotFound(req, res, 'conversation');
    const list = await models.list();
    const returnUrl = safeReturnUrl(req.query.return);
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(modelList(req, { models: list, currentId: target.currentId, action: target.action, returnUrl })));
    }
    const title = req.t('model.title');
    send(req, res, 200, {
      title,
      body: modelPageBody(req, { models: list, currentId: target.currentId, currentName: models.nameOf(target.currentId), action: target.action, returnUrl }),
      sidebar: (await sidebarFor(req, undefined)).html,
    });
  }

  async function selectModel(req, res, next) {
    if (!chat) return next();
    const target = await modelTarget(req);
    const json = wantsJson(req);
    if (!target) return json ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'conversation');
    const id = req.body?.model;
    // Only a listed model (or the configured default) can be chosen.
    const model = typeof id === 'string' ? await models.get(id) : null;
    if (!model && id !== config.defaultModel) {
      if (json) return res.status(400).json({ error: 'unknown_model' });
      return res.redirect(303, safeReturnUrl(req.body?.return));
    }
    const modelName = model?.name ?? id;
    let settings;
    try {
      // The parameters in effect depend on the model: their summary is pushed too.
      settings = await chat.updateSettings(target.conversationId, { model: id }, (ctx, pushed) => ({
        modelName, parametersSummary: parametersSummary(ctx, pushed, model),
      }));
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      return json ? res.status(err.code === 'not_found' ? 404 : 400).json({ error: err.code }) : sendNotFound(req, res, 'conversation');
    }
    if (!json) return res.redirect(303, safeReturnUrl(req.body?.return));
    res.json({ ok: true, model: id, modelName, parametersSummary: parametersSummary(req, settings, model) });
  }

  router.get('/model', modelPage);
  router.get('/c/:id/model', modelPage);
  router.post('/model', form, selectModel);
  router.post('/c/:id/model', form, selectModel);

  // ---- Generation parameters. GET /c/:id/parameters (or /parameters for
  // the next new conversation) is the form page without JavaScript; with
  // ?fragment=1 it returns only the form, loaded into the dialog by app.js.
  // POST saves: 303 to "return" (or the page again with the errors), or
  // JSON for app.js: {ok, settings, summary} / {error: "invalid", fields,
  // html (the form with its errors)} / {error: "not_found"}.

  async function parametersTarget(req) {
    if (req.params.id === undefined) return { conversationId: null, settings: await newConversationSettings(), action: '/parameters' };
    const conversation = isValidId(req.params.id) ? await storage.getConversation(req.params.id) : null;
    if (!conversation) return null;
    return { conversationId: conversation.id, settings: conversation.settings ?? {}, action: `/c/${conversation.id}/parameters` };
  }

  async function parametersOptions(target, returnUrl) {
    const modelId = target.settings.model ?? config.defaultModel;
    return { settings: target.settings, model: await models.get(modelId), modelName: models.nameOf(modelId), action: target.action, returnUrl };
  }

  async function sendParametersPage(req, res, status, options) {
    const title = req.t('parameters.title');
    send(req, res, status, { title, body: parametersPageBody(req, options), sidebar: (await sidebarFor(req, undefined)).html });
  }

  async function parametersPage(req, res) {
    const target = await parametersTarget(req);
    if (!target) return sendNotFound(req, res, 'conversation');
    const options = await parametersOptions(target, safeReturnUrl(req.query.return));
    if (req.query.fragment === '1') {
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(String(parametersForm(req, { ...options, dialog: true })));
    }
    await sendParametersPage(req, res, 200, options);
  }

  async function saveParameters(req, res, next) {
    if (!chat) return next();
    const json = wantsJson(req);
    const target = await parametersTarget(req);
    if (!target) return json ? res.status(404).json({ error: 'not_found' }) : sendNotFound(req, res, 'conversation');
    const options = await parametersOptions(target, safeReturnUrl(req.body?.return));
    const { patch, errors, values } = parseParametersForm(req.body, options.model);
    if (Object.keys(errors).length) {
      if (json) {
        return res.status(400).json({
          error: 'invalid', fields: Object.keys(errors), html: String(parametersForm(req, { ...options, values, errors, dialog: true })),
        });
      }
      return sendParametersPage(req, res, 400, { ...options, values, errors });
    }
    let settings;
    try {
      settings = await chat.updateSettings(target.conversationId, patch, (ctx, pushed) => ({
        modelName: options.modelName, parametersSummary: parametersSummary(ctx, pushed, options.model),
      }));
    } catch (err) {
      if (!(err instanceof ChatError)) throw err;
      return json ? res.status(err.code === 'not_found' ? 404 : 400).json({ error: err.code }) : sendNotFound(req, res, 'conversation');
    }
    if (!json) return res.redirect(303, options.returnUrl);
    res.json({ ok: true, settings, summary: parametersSummary(req, settings, options.model) });
  }

  router.get('/parameters', parametersPage);
  router.get('/c/:id/parameters', parametersPage);
  router.post('/parameters', form, saveParameters);
  router.post('/c/:id/parameters', form, saveParameters);

  router.get('/lang/:code', (req, res) => {
    const lang = req.params.code;
    if (i18n.supported.includes(lang)) {
      res.cookie(LANG_COOKIE, lang, { maxAge: ONE_YEAR_SECONDS * 1000, sameSite: 'lax', httpOnly: true, path: '/' });
    }
    res.set('Cache-Control', 'no-store');
    res.redirect(303, safeReturnUrl(req.query.return));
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
