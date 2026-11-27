// WebSocket protocol: JSON messages with a "type" field and an optional "id"
// echoed back in the reply so the client can match requests and responses.

import { WebSocketServer } from 'ws';

export const WS_PATH = '/ws';

function send(socket, message) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

const handlers = {
  ping: (socket, msg) => send(socket, { type: 'pong', id: msg.id }),
};

export function setupWebSocket(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: WS_PATH });
  // ws re-emits the HTTP server's errors (e.g. EADDRINUSE); they are reported
  // by the HTTP server's own listener in index.js.
  wss.on('error', () => {});

  wss.on('connection', (socket) => {
    socket.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        send(socket, { type: 'fail', error: 'invalid_json' });
        return;
      }
      const handler = msg && typeof msg.type === 'string' ? handlers[msg.type] : undefined;
      if (!handler) {
        send(socket, { type: 'fail', id: msg?.id, error: 'unknown_type' });
        return;
      }
      try {
        handler(socket, msg);
      } catch (err) {
        console.error('WebSocket handler error:', err);
        send(socket, { type: 'fail', id: msg.id, error: 'internal_error' });
      }
    });
  });

  return wss;
}
