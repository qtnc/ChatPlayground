// ChatPlayground client. Plain script, no build step. Pages work without it
// (except sending); it adds the sidebar toggle, the live region helper and,
// in later steps, the WebSocket work.

(function () {
  'use strict';

  // ---- Localised strings (keys "client.*" of locales/*.json, prefix removed)

  let strings = {};
  try {
    strings = JSON.parse(document.getElementById('client-strings')?.textContent || '{}');
  } catch {
    strings = {};
  }
  function t(key) {
    return strings[key] ?? key;
  }

  // ---- Live region: short status announcements only, never message content.

  const liveStatus = document.getElementById('live-status');
  let announceTimer = null;

  /** Announce a short text. Clearing first lets the same text be announced twice. */
  function announce(text) {
    if (!liveStatus) return;
    clearTimeout(announceTimer);
    liveStatus.textContent = '';
    announceTimer = setTimeout(() => { liveStatus.textContent = text; }, 100);
  }

  // ---- Collapsible sidebar (state remembered per browser).

  const SIDEBAR_KEY = 'chatplayground.sidebarExpanded';
  const NARROW_QUERY = '(max-width: 47.99em)';

  function readSidebarState() {
    try {
      const stored = localStorage.getItem(SIDEBAR_KEY);
      if (stored === 'true' || stored === 'false') return stored === 'true';
    } catch { /* storage unavailable */ }
    // No stored choice: collapsed on narrow screens, expanded otherwise.
    return !window.matchMedia(NARROW_QUERY).matches;
  }

  function saveSidebarState(expanded) {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(expanded));
    } catch { /* storage unavailable */ }
  }

  function setupSidebar() {
    const toggle = document.getElementById('sidebar-toggle');
    const panel = document.getElementById('sidebar');
    if (!toggle || !panel) return;
    function apply(expanded) {
      toggle.setAttribute('aria-expanded', String(expanded));
      panel.hidden = !expanded;
      document.body.classList.toggle('sidebar-collapsed', !expanded);
    }
    apply(readSidebarState());
    toggle.hidden = false;
    toggle.addEventListener('click', () => {
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      apply(expanded);
      saveSidebarState(expanded);
    });
  }

  // ---- Prompt form (sending is implemented in step 8).

  function setupPromptForm() {
    const form = document.getElementById('prompt-form');
    if (!form) return;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      announce(t('notImplemented'));
    });
  }

  // ---- WebSocket connection
  //
  // request(type, data) sends {type, id, ...data} and returns a promise
  // resolved with the reply carrying the same id (rejected with an Error whose
  // `code` is the server's `fail` error, "timeout" or "disconnected").
  // Messages pushed by the server (no matching id) go to on(type, listener).
  // The connection is reopened automatically with exponential backoff; after
  // each (re)connection, hello {conversationId} subscribes this page to its
  // conversation and the resulting state is dispatched as a "state" event
  // (with `reconnected: true` after a connection loss) so later steps can
  // catch up on what was missed.

  const RECONNECT_MIN_MS = 1000;
  const RECONNECT_MAX_MS = 30000;
  const REQUEST_TIMEOUT_MS = 30000;

  function createConnection(conversationId) {
    const listeners = new Map(); // type -> Set of functions
    const pending = new Map(); // id -> {resolve, reject, timer}
    let socket = null;
    let nextId = 1;
    let delay = RECONNECT_MIN_MS;
    let reconnectTimer = null;
    let everConnected = false;
    let lostAnnounced = false;
    let pageHidden = false; // page being unloaded or put in the back/forward cache

    function emit(type, data) {
      for (const fn of listeners.get(type) ?? []) {
        try { fn(data); } catch (err) { console.error(err); }
      }
    }

    function on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type).delete(fn);
    }

    function failAll(code) {
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        const err = new Error(code);
        err.code = code;
        p.reject(err);
        pending.delete(id);
      }
    }

    function isOpen() {
      return socket !== null && socket.readyState === WebSocket.OPEN;
    }

    function request(type, data = {}) {
      return new Promise((resolve, reject) => {
        if (!isOpen()) {
          const err = new Error('disconnected');
          err.code = 'disconnected';
          reject(err);
          return;
        }
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          const err = new Error('timeout');
          err.code = 'timeout';
          reject(err);
        }, REQUEST_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ ...data, type, id }));
      });
    }

    function handleMessage(event) {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      const p = msg.id !== undefined ? pending.get(msg.id) : undefined;
      if (p) {
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.type === 'fail') {
          const err = new Error(msg.error);
          err.code = msg.error;
          p.reject(err);
        } else {
          p.resolve(msg);
        }
        return;
      }
      emit(msg.type, msg);
    }

    function lost() {
      if (lostAnnounced || pageHidden) return;
      lostAnnounced = true;
      announce(t('connectionLost'));
      emit('connectionLost', {});
    }

    function scheduleReconnect() {
      if (pageHidden || reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
      delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    }

    async function onOpen() {
      const reconnected = everConnected && lostAnnounced;
      everConnected = true;
      delay = RECONNECT_MIN_MS;
      if (lostAnnounced) {
        lostAnnounced = false;
        announce(t('connectionRestored'));
      }
      try {
        const state = await request('hello', { conversationId });
        emit('state', { ...state, reconnected });
      } catch (err) {
        emit('helloFailed', { code: err.code, reconnected });
      }
    }

    function connect() {
      if (pageHidden) return;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
      let ws;
      try {
        ws = new WebSocket(url);
      } catch {
        lost();
        scheduleReconnect();
        return;
      }
      socket = ws;
      ws.addEventListener('open', () => { if (socket === ws) onOpen(); });
      ws.addEventListener('message', (event) => { if (socket === ws) handleMessage(event); });
      ws.addEventListener('close', () => {
        if (socket !== ws) return;
        socket = null;
        failAll('disconnected');
        // A failed first attempt counts as a loss too: the user must know
        // the page cannot send anything.
        lost();
        scheduleReconnect();
      });
    }

    // Retry at once when the network or the tab comes back.
    window.addEventListener('online', () => { delay = RECONNECT_MIN_MS; connect(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !isOpen()) { delay = RECONNECT_MIN_MS; connect(); }
    });
    // Leaving the page: close quietly (no "connection lost" announcement),
    // which also keeps the page eligible for the back/forward cache.
    window.addEventListener('pagehide', () => {
      pageHidden = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (socket) {
        const ws = socket;
        socket = null;
        failAll('disconnected');
        ws.close();
      }
    });
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      pageHidden = false;
      lostAnnounced = false;
      delay = RECONNECT_MIN_MS;
      connect();
    });

    connect();
    return { request, on, isOpen };
  }

  setupSidebar();
  setupPromptForm();

  // Chat pages carry data-conversation-id on <main> ("" = new conversation);
  // other pages (404…) have no WebSocket.
  const main = document.getElementById('main');
  let connection = null;
  if (main && main.hasAttribute('data-conversation-id')) {
    connection = createConnection(main.getAttribute('data-conversation-id') || null);
  }

  window.ChatPlayground = { t, announce, connection };
})();
