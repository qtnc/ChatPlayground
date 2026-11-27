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
  function t(key, params) {
    const str = strings[key] ?? key;
    if (!params) return str;
    return str.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
  }

  let clientConfig = {};
  try {
    clientConfig = JSON.parse(document.getElementById('client-config')?.textContent || '{}');
  } catch {
    clientConfig = {};
  }

  // ---- Live region: short status announcements only, never message content.

  const liveStatus = document.getElementById('live-status');
  let announceTimer = null;

  /** Announce a short text. Clearing first lets the same text be announced twice. */
  let queuedText = null; // announcement not yet written into the region
  function announce(text) {
    if (!liveStatus) return;
    // Two announcements before the first was written ("Connection restored",
    // then "Answer received") are joined so the first one is not lost.
    queuedText = queuedText ? `${queuedText} ${text}` : text;
    clearTimeout(announceTimer);
    liveStatus.textContent = '';
    announceTimer = setTimeout(() => {
      liveStatus.textContent = queuedText;
      queuedText = null;
    }, 100);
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
    /** Conversation sent in hello (changes when the first message creates it). */
    function setConversationId(id) {
      conversationId = id;
    }

    return { request, on, isOpen, setConversationId };
  }

  // ---- Chat: sending, waiting state, answers, stop, errors, catching up.
  //
  // The page shows one page of messages (#messages, data-page / data-per-page
  // / data-message-count). A new message is appended only if it belongs to
  // the displayed page; otherwise a link to its page is shown.

  function setupChat(connection, main) {
    const form = document.getElementById('prompt-form');
    const prompt = document.getElementById('prompt');
    const sendButton = document.getElementById('send-button');
    const stopButton = document.getElementById('stop-button');
    const messagesEl = document.getElementById('messages');
    const waitingNotice = document.getElementById('waiting-notice');
    const newNotice = document.getElementById('new-messages-notice');
    const heading = document.getElementById('conversation-title');
    if (!form || !prompt || !sendButton || !stopButton || !messagesEl) return;

    let conversationId = main.getAttribute('data-conversation-id') || null;
    let waiting = !stopButton.hidden;
    let sending = false;
    let messageCount = Number(messagesEl.dataset.messageCount) || 0;
    const page = Number(messagesEl.dataset.page) || 1;
    const perPage = Number(messagesEl.dataset.perPage) || 20;
    const pageOf = (index) => Math.floor(index / perPage) + 1;
    // Page of the conversation list shown in the sidebar, kept in links.
    const cpage = Number.parseInt(new URLSearchParams(location.search).get('cpage'), 10) || 1;
    const withCpage = (url) => (cpage > 1 ? `${url}${url.includes('?') ? '&' : '?'}cpage=${cpage}` : url);
    let pageCount = Number(messagesEl.dataset.pageCount) || 1;

    /**
     * New number of messages. When the number of pages changes, the
     * pagination markup (rendered by the server) is replaced.
     */
    function setMessageCount(count) {
      messageCount = count;
      const newPageCount = Math.max(1, Math.ceil(count / perPage));
      if (newPageCount !== pageCount && conversationId) refreshPagination();
    }

    let paginationRequest = null;
    async function refreshPagination() {
      if (paginationRequest) return; // one at a time; re-checked when it ends
      const id = conversationId;
      try {
        paginationRequest = connection.request('pagination', { conversationId: id, page, cpage });
        const reply = await paginationRequest;
        if (id !== conversationId) return;
        for (const [elementId, markup] of [['pagination-top', reply.top], ['pagination-bottom', reply.bottom]]) {
          const container = document.getElementById(elementId);
          // Not replaced while it holds the focus (the focus would be lost).
          if (container && !container.contains(document.activeElement)) container.innerHTML = markup;
        }
        pageCount = reply.pageCount;
        messagesEl.dataset.pageCount = String(pageCount);
      } catch {
        return; // disconnected: the catch-up after reconnection calls it again
      } finally {
        paginationRequest = null;
      }
      if (Math.max(1, Math.ceil(messageCount / perPage)) !== pageCount) refreshPagination();
    }

    /** Waiting state: stop button instead of send button; focus follows. */
    function setWaiting(on) {
      if (on === waiting) return;
      waiting = on;
      const from = on ? sendButton : stopButton;
      const to = on ? stopButton : sendButton;
      const hadFocus = document.activeElement === from;
      to.hidden = false; // show the new button before hiding the focused one
      if (hadFocus) to.focus();
      from.hidden = true;
      if (waitingNotice) waitingNotice.hidden = !on;
    }

    function showNewMessagesNotice(targetPage) {
      if (!newNotice || !conversationId) return null;
      const link = document.createElement('a');
      link.href = withCpage(`/c/${conversationId}?page=${targetPage}`);
      link.textContent = t('newMessagesOnPage', { page: targetPage });
      newNotice.replaceChildren(link);
      newNotice.hidden = false;
      return link;
    }

    /**
     * Append a rendered message if it belongs to the displayed page.
     * @returns {HTMLElement|null} element to focus: the message heading, or
     *   the link to the page holding it
     */
    function insertMessage(index, htmlText) {
      if (pageOf(index) !== page) return showNewMessagesNotice(pageOf(index));
      let el = document.getElementById(`message-${index}`);
      if (!el) {
        messagesEl.insertAdjacentHTML('beforeend', htmlText);
        el = document.getElementById(`message-${index}`);
      }
      // A message continuing a display group has no heading: focus the message.
      return el ? (el.querySelector(':scope > h2') ?? el) : null;
    }

    /** Remove a displayed message; returns its Markdown source. */
    function removeMessage(index) {
      const el = document.getElementById(`message-${index}`);
      if (!el) return null;
      const text = el.dataset.source ?? null;
      el.remove();
      return text;
    }

    function removeErrors() {
      for (const el of messagesEl.querySelectorAll('.message-error')) el.remove();
    }

    /** Put the text of an unanswered message back, without erasing a draft. */
    function restoreText(text) {
      if (typeof text === 'string' && !prompt.value.trim()) prompt.value = text;
    }

    /** Focus the answer according to the server option focusOnAnswer. */
    function focusAnswer(target) {
      const mode = clientConfig.focusOnAnswer ?? 'auto';
      if (!target || mode === 'never') return;
      if (mode === 'auto') {
        const active = document.activeElement;
        if (active === prompt || active?.closest('dialog[open]')) return;
      }
      target.focus();
    }

    /** The first message created the conversation: update URL, title, sidebar. */
    function adoptConversation(reply) {
      conversationId = reply.conversationId;
      main.setAttribute('data-conversation-id', conversationId);
      connection.setConversationId(conversationId);
      const url = withCpage(reply.url);
      history.replaceState(null, '', url);
      if (heading) heading.textContent = reply.title;
      document.title = reply.documentTitle;
      const returnInput = document.querySelector('.language-form input[name="return"]');
      if (returnInput) returnInput.value = url;

      const sidebar = document.getElementById('sidebar');
      if (!sidebar) return;
      for (const current of sidebar.querySelectorAll('[aria-current="page"]')) current.removeAttribute('aria-current');
      // The new conversation is the newest: it belongs to the first list page.
      if ((Number(sidebar.dataset.page) || 1) !== 1) return;
      let list = sidebar.querySelector('.conversation-list');
      if (!list) {
        const empty = sidebar.querySelector('#sidebar-empty');
        list = document.createElement('ul');
        list.className = 'conversation-list';
        if (empty) empty.replaceWith(list);
        else sidebar.append(list);
      }
      if (reply.sidebarItem) list.insertAdjacentHTML('afterbegin', reply.sidebarItem);
      // Keep one page of items (the pagination links update on the next page load).
      const listPerPage = Number(sidebar.dataset.perPage) || 0;
      while (listPerPage > 0 && list.children.length > listPerPage) list.lastElementChild.remove();
    }

    async function submit() {
      if (sending || waiting) {
        announce(t('busy'));
        return;
      }
      const text = prompt.value;
      if (!text.trim()) {
        announce(t('emptyMessage'));
        return;
      }
      if (!connection.isOpen()) {
        announce(t('notConnected'));
        return;
      }
      sending = true;
      removeErrors();
      setWaiting(true);
      try {
        const reply = await connection.request('send', { conversationId, text });
        if (prompt.value === text) prompt.value = '';
        if (reply.created) adoptConversation(reply);
        setMessageCount(Math.max(messageCount, reply.messageCount));
        insertMessage(reply.index, reply.html);
        announce(t('messageSent'));
      } catch (err) {
        setWaiting(false);
        const key = { busy: 'busy', too_long: 'tooLong', not_found: 'conversationNotFound', disconnected: 'notConnected' }[err.code] ?? 'sendFailed';
        announce(t(key));
      } finally {
        sending = false;
      }
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      submit();
    });
    prompt.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    stopButton.addEventListener('click', async () => {
      if (!conversationId) return;
      try {
        await connection.request('stop', { conversationId });
      } catch {
        announce(t('notConnected'));
      }
    });

    const mine = (msg) => msg.conversationId === conversationId;

    // Message sent from another tab on the same conversation.
    connection.on('userMessage', (msg) => {
      if (!mine(msg)) return;
      setMessageCount(Math.max(messageCount, msg.messageCount));
      removeErrors();
      insertMessage(msg.index, msg.html);
      setWaiting(true);
    });

    connection.on('answer', (msg) => {
      if (!mine(msg)) return;
      setMessageCount(Math.max(messageCount, msg.messageCount));
      setWaiting(false);
      const target = insertMessage(msg.index, msg.html);
      announce(t('answerReceived'));
      focusAnswer(target);
    });

    connection.on('stopped', (msg) => {
      if (!mine(msg)) return;
      if (msg.removedIndex !== null) removeMessage(msg.removedIndex);
      setMessageCount(msg.messageCount);
      setWaiting(false);
      restoreText(msg.text);
      announce(t('requestStopped'));
    });

    connection.on('error', (msg) => {
      if (!mine(msg)) return;
      if (msg.removedIndex !== null) removeMessage(msg.removedIndex);
      if (typeof msg.messageCount === 'number') setMessageCount(msg.messageCount);
      setWaiting(false);
      restoreText(msg.text);
      removeErrors();
      messagesEl.insertAdjacentHTML('beforeend', msg.html);
      announce(t('requestFailed'));
      focusAnswer(messagesEl.querySelector('.message-error:last-child h2'));
    });

    // After each (re)connection: catch up with what happened meanwhile.
    connection.on('state', async (state) => {
      if (state.conversationId !== conversationId) return;
      const wasWaiting = waiting;
      let target = null;
      let answered = false;
      if (state.messageCount > messageCount) {
        try {
          const reply = await connection.request('messages', { conversationId, from: messageCount });
          for (const item of reply.items) {
            const el = insertMessage(item.index, item.html);
            if (item.role === 'assistant') {
              answered = true;
              target = el;
            }
          }
          setMessageCount(reply.messageCount);
        } catch {
          return; // connection lost again: the next hello retries
        }
      } else if (state.messageCount < messageCount) {
        // The request ended (stop or error) while we were disconnected.
        let text = null;
        for (let i = messageCount - 1; i >= state.messageCount; i--) text = removeMessage(i) ?? text;
        setMessageCount(state.messageCount);
        if (wasWaiting && !state.pending) restoreText(text);
      }
      setWaiting(state.pending);
      if (wasWaiting && !state.pending) {
        if (answered) {
          announce(t('answerReceived'));
          focusAnswer(target);
        } else {
          announce(t('requestInterrupted'));
        }
      }
    });

    connection.on('helloFailed', (event) => {
      if (event.code === 'not_found') announce(t('conversationNotFound'));
    });
  }

  // ---- Copy button of each message (in its details): copies the Markdown
  // source kept in data-source. Delegated, so inserted messages work too.

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // No Clipboard API (e.g. plain http on another host): older method.
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      const previousFocus = document.activeElement;
      document.body.append(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
      previousFocus?.focus?.();
      return ok;
    }
  }

  function setupCopyButtons() {
    document.documentElement.classList.add('js');
    document.addEventListener('click', async (event) => {
      const button = event.target.closest?.('.copy-button');
      if (!button) return;
      const message = button.closest('.message');
      const ok = message ? await copyText(message.dataset.source ?? '') : false;
      announce(t(ok ? 'copied' : 'copyFailed'));
    });
  }

  setupSidebar();
  setupCopyButtons();

  // Chat pages carry data-conversation-id on <main> ("" = new conversation);
  // other pages (404…) have no WebSocket.
  const main = document.getElementById('main');
  let connection = null;
  if (main && main.hasAttribute('data-conversation-id')) {
    connection = createConnection(main.getAttribute('data-conversation-id') || null);
    setupChat(connection, main);
  }

  window.ChatPlayground = { t, announce, connection };
})();
