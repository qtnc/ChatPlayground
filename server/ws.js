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
//                                      messageCount, lastPage}
//                               fail {error: not_found} if the conversation
//                               does not exist (the socket is then not
//                               subscribed to anything)
// Errors: fail {error: invalid_json | unknown_type | invalid_request |
//               internal_error}

import { WebSocketServer } from 'ws';
import { paginate } from './pagination.js';

export const WS_PATH = '/ws';
const HEARTBEAT_MS = 30_000;
const MAX_PAYLOAD_BYTES = 1024 * 1024;

function send(socket, message) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

/**
 * @param {import('node:http').Server} httpServer
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.storage storage interface
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @returns {{wss, publish(conversationId, message): number, subscriberCount(conversationId): number, close()}}
 */
export function setupWebSocket(httpServer, { config = {}, storage, jobs } = {}) {
  const wss = new WebSocketServer({ server: httpServer, path: WS_PATH, maxPayload: MAX_PAYLOAD_BYTES });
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

  /** Send a message to every socket subscribed to a conversation. */
  function publish(conversationId, message) {
    const set = subscriptions.get(conversationId);
    if (!set) return 0;
    for (const socket of set) send(socket, message);
    return set.size;
  }

  function subscriberCount(conversationId) {
    return subscriptions.get(conversationId)?.size ?? 0;
  }

  /** Current state of a conversation, as sent after hello. */
  async function conversationState(conversationId) {
    if (!conversationId) {
      return { conversationId: null, pending: false, startedAt: null, messageCount: 0, lastPage: 1 };
    }
    const conversation = await storage.getConversation(conversationId);
    if (!conversation) return null;
    const messageCount = conversation.messages.length;
    return {
      conversationId,
      pending: jobs?.isPending(conversationId) ?? false,
      startedAt: jobs?.startedAt(conversationId) ?? null,
      messageCount,
      lastPage: paginate(messageCount, undefined, config.messagesPerPage ?? 20, 'last').pageCount,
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
      const state = await conversationState(conversationId);
      if (!state) {
        unsubscribe(socket);
        send(socket, { type: 'fail', id: msg.id, error: 'not_found' });
        return;
      }
      subscribe(socket, conversationId);
      send(socket, { type: 'state', id: msg.id, ...state });
    },
  };

  wss.on('connection', (socket) => {
    socket.conversationId = null;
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

  return { wss, publish, subscriberCount, close };
}
