// WebSocket protocol: JSON messages with a "type" field and an optional "id"
// echoed back in the reply so the client can match requests and responses.
//
// Each socket is subscribed to at most one conversation: the one of its
// page, given by `hello {conversationId}` (null on the "new conversation"
// page). Server pushes about a conversation go to all its subscribers
// (several tabs possible) through publish().
//
// Client -> server            Server -> client
//   ping                        pong
//   hello {conversationId}      state {conversationId, pending, startedAt,
//                                      messageCount, storedCount, lastPage,
//                                      live}
//                               (live: answer being streamed, as in
//                               `partial` with start 0, or null)
//                               fail {error: not_found} if the conversation
//                               does not exist (the socket is then not
//                               subscribed to anything)
//   send {conversationId|null,  accepted {conversationId, created, url, title,
//         text, attachments}              documentTitle, sidebarItem (html,
//                                         when created), index, messageCount,
//                                         html (user message)}
//                               the socket is subscribed to the conversation;
//                               other subscribers get the same data pushed as
//                               userMessage. fail: not_found | busy | too_long
//                               | invalid_request | too_many_attachments |
//                               attachments_too_large |
//                               attachment_not_found | unsupported_attachment
//                               (attachments: ids of uploads, POST /attachments)
//   stop {conversationId}       stopping {stopped: boolean}
//   messages {conversationId,   messages {messageCount, storedCount, items:
//             from}                       [{index, role, html}]} (catching up)
//   pagination {conversationId, pagination {pageCount, top, bottom}: message
//     page, cpage}                pagination markup of that page (top/bottom
//                                 of the messages, "" for a single page),
//                                 when the number of pages changed
//   totals {conversationId}     totals {summary, html, empty}: conversation
//                                 totals (summary text, #totals-content
//                                 markup), after an answer or a model change
//
// Indexes and messageCount are display indexes / counts (one displayed
// message per exchange, tool rounds included, see views/messages.js);
// storedCount is the number of stored messages (it changes when a tool
// round is added to the last displayed message).
//
// Pushed to every subscriber of a conversation (see chat.js):
//   userMessage {conversationId, index, messageCount, html}
//   round   {conversationId, index, messageCount, storedCount, html} (a tool
//           round was stored: message `index` replaced, still in progress)
//   partial {conversationId, index, content: {start, blocks}, reasoning:
//           {start, blocks}} (streamToBrowser: blocks of the answer being
//           streamed completed since the last one; blocks: HTML strings,
//           block numbers start.., never changed once sent)
//   answer  {conversationId, index, messageCount, storedCount, html}
//   stopped {conversationId, removedIndex, text, attachments, messageCount,
//           storedCount, [index, groupHtml]}
//   error   {conversationId, removedIndex, text, attachments, messageCount,
//           storedCount, html, [index, groupHtml]}
//           (attachments: files of the removed message, back in pending;
//           index + groupHtml: tool rounds kept, message `index` replaced)
//   renamed {conversationId, title, documentTitle, optionsLabel}
//   deleted {conversationId}
//   settings {conversationId, settings, modelName, parametersSummary,
//            inputModalities (on a model change)}
//   systemPrompt {conversationId} (its system prompt changed: pages re-fetch
//                the line near the prompt)
// (renamed/deleted/settings/systemPrompt come from the HTTP routes)
// Pushed to every socket:
//   workspace {workspaceId, action, name, newName?} a workspace file changed
//             (action: write | append | edit | rename | delete)
//
// Errors: fail {error: invalid_json | unknown_type | invalid_request |
//               internal_error}

import { WebSocketServer } from 'ws';
import { paginate } from './pagination.js';
import { createChat, ChatError } from './chat.js';
import { renderMessageAt, displayOptions, displayCount } from './views/messages.js';
import { layoutTitle, sidebarItem } from './views/layout.js';
import { messagePagination } from './views/pages.js';
import { totalsSummary, totalsContent } from './views/totals.js';
import { conversationTotals, contextLengthFor } from './totals.js';
import { createI18n, parseCookies, detectLocale, detectFormatLocale, LANG_COOKIE } from './i18n.js';
import { DEFAULTS } from './config.js';

export const WS_PATH = '/ws';
const HEARTBEAT_MS = 30_000;
// Incoming WebSocket messages: at least 1 MB, more when long user messages
// are allowed (a character takes up to 6 bytes in JSON, e.g. a control
// character escaped as \u0001).
const MIN_PAYLOAD_BYTES = 1024 * 1024;
export function maxPayloadBytes(config) {
  return Math.max(MIN_PAYLOAD_BYTES, (config.maxMessageLength ?? DEFAULTS.maxMessageLength) * 6 + 64 * 1024);
}

function send(socket, message) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

/**
 * @param {import('node:http').Server} httpServer
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.storage storage interface
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {{complete: Function}} [deps.llm] LLM client (needed for send)
 * @param {object} [deps.chat] chat instance (created here if absent; index.js
 *   creates it first because the HTTP routes use it too)
 * @param {object} [deps.i18n]
 * @param {{peek(ref): object|null}} [deps.models] models in memory (context
 *   length for the totals)
 * @returns {{wss, chat, publish(conversationId, message): number, broadcast(message): number, subscriberCount(conversationId): number, close()}}
 */
export function setupWebSocket(httpServer, { config = {}, storage, jobs, llm, chat: givenChat = null, i18n = createI18n(), models = null } = {}) {
  const wss = new WebSocketServer({ server: httpServer, path: WS_PATH, maxPayload: maxPayloadBytes(config) });
  const display = displayOptions(config);
  // ws re-emits the HTTP server's errors (e.g. EADDRINUSE); they are reported
  // by the HTTP server's own listener in index.js.
  wss.on('error', () => {});

  /** conversationId -> Set of sockets */
  const subscriptions = new Map();

  function unsubscribe(socket) {
    const id = socket.conversationId;
    if (id) {
      const set = subscriptions.get(id);
      set?.delete(socket);
      if (set?.size === 0) subscriptions.delete(id);
    }
    socket.conversationId = null;
  }

  function subscribe(socket, conversationId) {
    unsubscribe(socket);
    if (!conversationId) return;
    socket.conversationId = conversationId;
    if (!subscriptions.has(conversationId)) subscriptions.set(conversationId, new Set());
    subscriptions.get(conversationId).add(socket);
  }

  /**
   * Send a message to every socket subscribed to a conversation.
   * `message` may be a function (ctx) => message, called per socket with
   * its language context, for messages containing rendered HTML.
   * @param {object} [except] socket that must not receive it
   */
  function publish(conversationId, message, except = null) {
    const set = subscriptions.get(conversationId);
    if (!set) return 0;
    let count = 0;
    for (const socket of set) {
      if (socket === except) continue;
      send(socket, typeof message === 'function' ? message(socket.ctx) : message);
      count++;
    }
    return count;
  }

  /** Send a message to every connected socket (function: built per socket). */
  function broadcast(message) {
    let count = 0;
    for (const socket of wss.clients) {
      send(socket, typeof message === 'function' ? message(socket.ctx) : message);
      count++;
    }
    return count;
  }

  const chat = givenChat ?? createChat({ config, storage, jobs, llm, notify: publish, notifyAll: broadcast });
  const perPage = config.messagesPerPage ?? 20;

  function chatFail(socket, msg, err) {
    if (err instanceof ChatError) {
      send(socket, { type: 'fail', id: msg.id, error: err.code });
      return;
    }
    throw err;
  }

  function subscriberCount(conversationId) {
    return subscriptions.get(conversationId)?.size ?? 0;
  }

  /** Current state of a conversation, as sent after hello. */
  async function conversationState(conversationId, ctx) {
    if (!conversationId) {
      return { conversationId: null, pending: false, startedAt: null, messageCount: 0, storedCount: 0, lastPage: 1, live: null };
    }
    const loaded = await chat.loadForDisplay(conversationId);
    if (!loaded) return null;
    const { conversation } = loaded;
    const messageCount = displayCount(conversation.messages);
    return {
      conversationId,
      pending: jobs?.isPending(conversationId) ?? false,
      startedAt: jobs?.startedAt(conversationId) ?? null,
      messageCount,
      storedCount: conversation.messages.length,
      lastPage: paginate(messageCount, undefined, perPage, 'last').pageCount,
      live: chat.liveAnswer?.(conversationId, ctx) ?? null,
    };
  }

  const handlers = {
    ping: (socket, msg) => send(socket, { type: 'pong', id: msg.id }),

    hello: async (socket, msg) => {
      const conversationId = msg.conversationId ?? null;
      if (conversationId !== null && typeof conversationId !== 'string') {
        send(socket, { type: 'fail', id: msg.id, error: 'invalid_request' });
        return;
      }
      const state = await conversationState(conversationId, socket.ctx);
      if (!state) {
        unsubscribe(socket);
        send(socket, { type: 'fail', id: msg.id, error: 'not_found' });
        return;
      }
      subscribe(socket, conversationId);
      send(socket, { type: 'state', id: msg.id, ...state });
    },

    send: async (socket, msg) => {
      let result;
      try {
        result = await chat.send({ conversationId: msg.conversationId ?? null, text: msg.text, attachments: msg.attachments ?? [] });
      } catch (err) {
        chatFail(socket, msg, err);
        return;
      }
      const { conversation, created, index } = result;
      subscribe(socket, conversation.id);
      const messageCount = index + 1;
      send(socket, {
        type: 'accepted', id: msg.id, conversationId: conversation.id, created,
        url: `/c/${conversation.id}`, title: conversation.title,
        documentTitle: layoutTitle(socket.ctx, conversation.title),
        // New conversation: its item for the sidebar list (first list page).
        sidebarItem: created ? String(sidebarItem(socket.ctx, conversation, { current: true, returnUrl: `/c/${conversation.id}`, canGenerateTitle: Boolean(chat.titleEnabled) })) : null,
        index, messageCount, storedCount: conversation.messages.length,
        html: String(renderMessageAt(socket.ctx, conversation.messages, index, { ...display, conversationId: conversation.id })),
      });
      publish(conversation.id, (ctx) => ({
        type: 'userMessage', conversationId: conversation.id, index, messageCount, storedCount: conversation.messages.length,
        html: String(renderMessageAt(ctx, conversation.messages, index, { ...display, conversationId: conversation.id })),
      }), socket);
    },

    stop: (socket, msg) => {
      if (typeof msg.conversationId !== 'string') {
        send(socket, { type: 'fail', id: msg.id, error: 'invalid_request' });
        return;
      }
      send(socket, { type: 'stopping', id: msg.id, stopped: chat.stop(msg.conversationId) });
    },

    messages: async (socket, msg) => {
      if (typeof msg.conversationId !== 'string') {
        send(socket, { type: 'fail', id: msg.id, error: 'invalid_request' });
        return;
      }
      let result;
      try {
        result = await chat.messagesFrom(msg.conversationId, msg.from);
      } catch (err) {
        chatFail(socket, msg, err);
        return;
      }
      const inProgress = jobs?.isPending(msg.conversationId) ?? false;
      send(socket, {
        type: 'messages', id: msg.id, messageCount: result.messageCount, storedCount: result.storedCount,
        items: result.items.map(({ index, role }) => ({
          index, role, html: String(renderMessageAt(socket.ctx, result.all, index, { ...display, conversationId: msg.conversationId, groups: result.groups, inProgress })),
        })),
      });
    },

    pagination: async (socket, msg) => {
      if (typeof msg.conversationId !== 'string') {
        send(socket, { type: 'fail', id: msg.id, error: 'invalid_request' });
        return;
      }
      const conversation = await storage.getConversation(msg.conversationId);
      if (!conversation) {
        send(socket, { type: 'fail', id: msg.id, error: 'not_found' });
        return;
      }
      const p = paginate(displayCount(conversation.messages), msg.page, display.perPage, 'last');
      const cpage = Number.isInteger(msg.cpage) && msg.cpage > 1 ? msg.cpage : 1;
      const render = (position) => String(messagePagination(socket.ctx, p, { conversationId: conversation.id, cpage, position }));
      send(socket, { type: 'pagination', id: msg.id, pageCount: p.pageCount, top: render('top'), bottom: render('bottom') });
    },

    totals: async (socket, msg) => {
      if (typeof msg.conversationId !== 'string') {
        send(socket, { type: 'fail', id: msg.id, error: 'invalid_request' });
        return;
      }
      const conversation = await storage.getConversation(msg.conversationId);
      if (!conversation) {
        send(socket, { type: 'fail', id: msg.id, error: 'not_found' });
        return;
      }
      const totals = conversationTotals(conversation.messages, { contextLength: contextLengthFor(conversation, models), titleUsage: conversation.titleUsage });
      const empty = totals.answers === 0;
      send(socket, {
        type: 'totals', id: msg.id, empty,
        summary: empty ? '' : totalsSummary(socket.ctx, totals),
        html: empty ? '' : String(totalsContent(socket.ctx, totals)),
      });
    },
  };

  wss.on('connection', (socket, req) => {
    socket.conversationId = null;
    // Language of the page that opened the socket (same rules as pages).
    const locale = detectLocale(i18n.supported, {
      cookie: parseCookies(req.headers.cookie)[LANG_COOKIE],
      acceptLanguage: req.headers['accept-language'],
    });
    socket.ctx = {
      locale,
      formatLocale: detectFormatLocale(locale, req.headers['accept-language']),
      numberLocale: config.numberLocale || null,
      t: (key, params) => i18n.t(locale, key, params),
    };
    socket.isAlive = true;
    socket.on('pong', () => { socket.isAlive = true; });
    socket.on('close', () => unsubscribe(socket));
    socket.on('error', () => {});

    socket.on('message', async (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        send(socket, { type: 'fail', error: 'invalid_json' });
        return;
      }
      const handler = msg && typeof msg.type === 'string' && Object.hasOwn(handlers, msg.type) ? handlers[msg.type] : undefined;
      if (!handler) {
        send(socket, { type: 'fail', id: msg?.id, error: 'unknown_type' });
        return;
      }
      try {
        await handler(socket, msg);
      } catch (err) {
        console.error('WebSocket handler error:', err);
        send(socket, { type: 'fail', id: msg.id, error: 'internal_error' });
      }
    });
  });

  // Heartbeat: drop sockets that stopped answering (sleeping laptop, lost
  // network) so subscriptions do not leak.
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.isAlive) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  function close() {
    clearInterval(heartbeat);
    for (const socket of wss.clients) socket.terminate();
    wss.close();
  }

  return { wss, chat, publish, broadcast, subscriberCount, close };
}
