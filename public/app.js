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

  // ---- Attachments (#attachments, rendered hidden by the server, shown
  // here like sending). Files are uploaded as soon as they are chosen
  // (POST /attachments), so errors come at once: shown next to the file
  // field (part of its description) and announced. Each attached file is
  // listed with a Remove button; files the selected model cannot read
  // (its input modalities; none known = all accepted) are marked, and
  // sending is refused while there are some.

  const MODALITY_OF_KIND = { image: 'image', file: 'file', audio: 'audio', video: 'video' };

  /**
   * Every attached file is saved to the workspace too (upload reply
   * `workspace`): text when it replaced a workspace file or could not be
   * saved there, else null.
   */
  function workspaceNote(a) {
    const w = a?.workspace;
    if (!w) return null;
    if (w.error) return t('attachmentNotInWorkspace', { reason: w.text || t('fileActionFailed') });
    return w.replaced ? t('attachmentReplacesWorkspace', { name: w.name }) : null;
  }

  function createAttachments() {
    const box = document.getElementById('attachments');
    const input = document.getElementById('attachment-input');
    const errorEl = document.getElementById('attachment-error');
    const titleEl = document.getElementById('attachment-list-title');
    const listEl = document.getElementById('attachment-list');
    if (!box || !input || !errorEl || !titleEl || !listEl) return null;
    const maxCount = Number(box.dataset.maxCount) || 10;
    const maxSize = Number(box.dataset.maxSize) || 5 * 1024 * 1024;
    const maxSizeText = box.dataset.maxSizeText || '';
    const maxTotalSize = Number(box.dataset.maxTotalSize) || 20 * 1024 * 1024;
    const maxTotalSizeText = box.dataset.maxTotalSizeText || '';
    let modalities = (box.dataset.modalities || '').split(',').filter(Boolean);
    const items = new Map(); // id -> attachment (server's clientAttachment)
    let uploads = 0;
    let uploadingSize = 0; // bytes of the uploads in progress
    const listedSize = () => [...items.values()].reduce((sum, a) => sum + (Number(a.size) || 0), 0);

    const accepted = (a) => !modalities.length || !MODALITY_OF_KIND[a.kind] || modalities.includes(MODALITY_OF_KIND[a.kind]);
    const refused = () => [...items.values()].filter((a) => !accepted(a));

    function setError(text) {
      errorEl.textContent = text || '';
      errorEl.hidden = !text;
    }

    function updateTitle() {
      const n = items.size;
      titleEl.textContent = t('attachmentsTitle', { n });
      titleEl.hidden = n === 0;
      listEl.hidden = n === 0;
    }

    function updateMark(li, a) {
      const mark = li.querySelector('.attachment-refused');
      if (mark) mark.hidden = accepted(a);
    }

    function add(a) {
      if (!a?.id || items.has(a.id)) return;
      items.set(a.id, a);
      const li = document.createElement('li');
      li.dataset.id = a.id;
      const name = document.createElement('span');
      name.className = 'attachment-name';
      name.textContent = a.name;
      const info = document.createElement('span');
      info.className = 'attachment-info';
      info.textContent = ` (${t('attachmentInfo', { kind: a.kindText ?? a.kind, size: a.sizeText ?? '' })})`;
      const mark = document.createElement('span');
      mark.className = 'attachment-refused';
      mark.textContent = ` – ${t('attachmentNotAccepted')}`;
      // Saved to the workspace too (upload reply only): say when a file
      // was replaced there, or why it could not be saved.
      const note = workspaceNote(a);
      const noteEl = document.createElement('span');
      noteEl.className = 'attachment-workspace';
      noteEl.textContent = note ? ` – ${note}` : '';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'attachment-remove';
      button.textContent = t('attachmentRemove');
      button.setAttribute('aria-label', t('attachmentRemoveLabel', { name: a.name }));
      li.append(name, info, ...(note ? [noteEl] : []), mark, ' ', button);
      updateMark(li, a);
      listEl.append(li);
      updateTitle();
    }

    /** Remove from the list; with moveFocus the focus goes to a neighbour. */
    function removeItem(id, moveFocus) {
      const li = [...listEl.children].find((el) => el.dataset.id === id);
      if (!li) return;
      const neighbour = li.nextElementSibling ?? li.previousElementSibling;
      li.remove();
      items.delete(id);
      updateTitle();
      if (moveFocus) (neighbour?.querySelector('button') ?? input).focus();
    }

    async function upload(file) {
      const response = await fetch('/attachments', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.id) {
        const err = new Error(data.error || 'failed');
        err.code = data.error || 'failed';
        throw err;
      }
      return data;
    }

    input.addEventListener('change', async () => {
      const files = [...(input.files ?? [])];
      input.value = '';
      if (!files.length) return;
      setError(null);
      const errors = [];
      const added = [];
      const pending = [];
      for (const file of files) {
        if (items.size + uploads >= maxCount) {
          errors.push(t('attachmentTooMany', { n: maxCount }));
          break;
        }
        if (file.size > maxSize) {
          errors.push(t('attachmentTooLarge', { name: file.name, size: maxSizeText }));
          continue;
        }
        if (file.size === 0) {
          errors.push(t('attachmentEmpty', { name: file.name }));
          continue;
        }
        if (listedSize() + uploadingSize + file.size > maxTotalSize) {
          errors.push(t('attachmentOverTotal', { name: file.name, size: maxTotalSizeText }));
          continue;
        }
        uploads++;
        uploadingSize += file.size;
        pending.push(upload(file).then((a) => ({ a }), (err) => ({ err, file })).finally(() => { uploads--; uploadingSize -= file.size; }));
      }
      // Uploads run in parallel; the list keeps the order of the selection.
      for (const { a, err, file } of await Promise.all(pending)) {
        if (a) {
          add(a);
          added.push(a);
          continue;
        }
        errors.push(err.code === 'too_large' ? t('attachmentTooLarge', { name: file.name, size: maxSizeText })
          : err.code === 'empty' ? t('attachmentEmpty', { name: file.name })
            : t('attachmentFailed', { name: file.name }));
      }
      setError(errors.join(' '));
      const parts = [];
      if (added.length === 1) parts.push(t('attachmentAdded', { name: added[0].name }));
      else if (added.length > 1) parts.push(t('attachmentsAdded', { n: added.length }));
      for (const a of added) {
        const note = workspaceNote(a);
        if (note) parts.push(t('attachmentWorkspaceNote', { name: a.name, note }));
      }
      if (added.some((a) => !accepted(a))) parts.push(t('attachmentsUnsupported', { names: refused().map((a) => a.name).join(', ') }));
      parts.push(...errors);
      if (parts.length) announce(parts.join(' '));
    });

    // Ctrl+U anywhere in the page (instead of the browser's "view source")
    // opens the file chooser; the focus stays where it is. Not behind a
    // modal dialog, where the page is inert.
    document.addEventListener('keydown', (event) => {
      if (event.key.toLowerCase() !== 'u' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (!event.repeat) input.click();
    });

    listEl.addEventListener('click', (event) => {
      const button = event.target.closest?.('button.attachment-remove');
      const li = button?.closest('li');
      if (!li) return;
      const a = items.get(li.dataset.id);
      // The upload is deleted on the server too (an orphan is cleaned anyway).
      fetch(`/attachments/${encodeURIComponent(li.dataset.id)}`, { method: 'DELETE' }).catch(() => {});
      removeItem(li.dataset.id, true);
      setError(null);
      if (a) announce(t('attachmentRemoved', { name: a.name }));
    });

    let initial = [];
    try { initial = JSON.parse(box.dataset.initial || '[]'); } catch { initial = []; }
    for (const a of initial) add(a);
    updateTitle();
    box.hidden = false;

    // Link "New conversation with this file" of the Files page
    // (/?attach=name): a copy of the workspace file is attached at once.
    // The parameter is removed from the URL so that a reload does not
    // attach it again.
    const workspaceFile = box.dataset.workspaceFile;
    if (workspaceFile) {
      const url = new URL(window.location.href);
      url.searchParams.delete('attach');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      attachFromWorkspace(workspaceFile);
    }

    async function attachFromWorkspace(name) {
      uploads++;
      let data = {};
      let ok = false;
      try {
        const response = await fetch('/attachments/workspace', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ name }),
        });
        data = await response.json().catch(() => ({}));
        ok = response.ok && Boolean(data.id);
      } catch {
        ok = false;
      } finally {
        uploads--;
      }
      if (ok) {
        add(data);
        const parts = [t('attachmentAdded', { name: data.name })];
        if (!accepted(data)) parts.push(t('attachmentsUnsupported', { names: refused().map((a) => a.name).join(', ') }));
        announce(parts.join(' '));
        return;
      }
      const text = data.error === 'too_large' ? t('attachmentTooLarge', { name, size: maxSizeText })
        : data.error === 'empty' ? t('attachmentEmpty', { name })
          : data.error === 'not_found' ? t('attachmentWorkspaceMissing', { name })
            : t('attachmentFailed', { name });
      setError(text);
      announce(text);
    }

    return {
      ids: () => [...items.keys()],
      maxTotalSizeText,
      /** Names of non-text files among these ids. */
      names: (ids) => ids.map((id) => items.get(id)).filter((a) => a && a.kind !== 'text').map((a) => a.name),
      /** Why the files cannot be sent now, or null. */
      problem() {
        if (uploads > 0) return t('attachmentsUploading');
        const bad = refused();
        return bad.length ? t('attachmentsUnsupported', { names: bad.map((a) => a.name).join(', ') }) : null;
      },
      /** After sending: the files now belong to the message. */
      forget(ids) {
        for (const id of ids) removeItem(id, false);
        setError(null);
      },
      /** Files of a removed message (stop, error) come back to the list. */
      restore(list) {
        if (Array.isArray(list)) for (const a of list) add(a);
      },
      /** Model changed: re-check. @returns {string|null} problem text */
      setModalities(list) {
        if (!Array.isArray(list)) return null;
        modalities = list;
        for (const li of listEl.children) {
          const a = items.get(li.dataset.id);
          if (a) updateMark(li, a);
        }
        const bad = refused();
        return bad.length ? t('attachmentsUnsupported', { names: bad.map((a) => a.name).join(', ') }) : null;
      },
    };
  }

  let attachmentsUi = null;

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
    attachmentsUi = createAttachments();

    let conversationId = main.getAttribute('data-conversation-id') || null;
    let waiting = !stopButton.hidden;
    let sending = false;
    // Displayed messages (an answer and its tool rounds are one) and stored
    // messages (changes when a tool round is added to the last one).
    let messageCount = Number(messagesEl.dataset.messageCount) || 0;
    let storedCount = Number(messagesEl.dataset.storedCount) || 0;
    const setStoredCount = (n) => { if (typeof n === 'number') storedCount = n; };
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

    // Conversation totals (#conversation-totals, rendered by the server):
    // re-fetched after an answer or a settings change (the context length
    // depends on the model). The <details> element is kept (open state and
    // focus on its summary), only its texts are replaced.
    let totalsRequest = null;
    let totalsAgain = false;
    async function refreshTotals() {
      const container = document.getElementById('conversation-totals');
      if (!container || !conversationId) return;
      if (totalsRequest) {
        totalsAgain = true; // one at a time; fetched again when it ends
        return;
      }
      const id = conversationId;
      try {
        totalsRequest = connection.request('totals', { conversationId: id });
        const reply = await totalsRequest;
        if (id !== conversationId) return;
        const summary = document.getElementById('totals-summary');
        const content = document.getElementById('totals-content');
        if (summary) summary.textContent = reply.summary;
        if (content && !content.contains(document.activeElement)) content.innerHTML = reply.html;
        container.hidden = reply.empty;
      } catch {
        return; // disconnected: the catch-up after reconnection calls it again
      } finally {
        totalsRequest = null;
      }
      if (totalsAgain) {
        totalsAgain = false;
        refreshTotals();
      }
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
     * Append a rendered message if it belongs to the displayed page. With
     * replace, a message already shown is replaced (an answer whose tool
     * rounds go on); a focus inside it moves to the new heading.
     * @returns {HTMLElement|null} element to focus: the message heading, or
     *   the link to the page holding it
     */
    function insertMessage(index, htmlText, { replace = false } = {}) {
      if (pageOf(index) !== page) return showNewMessagesNotice(pageOf(index));
      let el = document.getElementById(`message-${index}`);
      if (el && replace) {
        const hadFocus = el.contains(document.activeElement);
        const openDetails = new Set([...el.querySelectorAll('details[id][open]')].map((d) => d.id));
        el.insertAdjacentHTML('afterend', htmlText);
        el.remove();
        el = document.getElementById(`message-${index}`);
        // Collapsible parts the user opened stay open.
        for (const id of openDetails) document.getElementById(id)?.setAttribute('open', '');
        if (hadFocus) el?.querySelector(':scope > h2')?.focus();
      } else if (!el) {
        const live = liveBlock();
        // Before the answer being streamed (it always comes last).
        if (live) live.insertAdjacentHTML('beforebegin', htmlText);
        else messagesEl.insertAdjacentHTML('beforeend', htmlText);
        el = document.getElementById(`message-${index}`);
      }
      return el ? (el.querySelector(':scope > h2') ?? el) : null;
    }

    /**
     * Remove a displayed message.
     * @returns {{text, attachments}|null} its Markdown source and attached files
     */
    function removeMessage(index) {
      const el = document.getElementById(`message-${index}`);
      if (!el) return null;
      const text = el.dataset.source ?? null;
      let attachments = [];
      try { attachments = JSON.parse(el.dataset.attachments || '[]'); } catch { attachments = []; }
      el.remove();
      return { text, attachments };
    }

    // ---- Answer being streamed (server option streamToBrowser): block
    // #answer-in-progress at the end of the messages, rendered by the server
    // with the page or built here at the first `partial`. Complete blocks
    // (HTML from the server) are only appended, never replaced: content a
    // screen reader user may be reading never changes. No live region, no
    // focus move; the block is replaced by the stored message at the end.
    function liveBlock() {
      return document.getElementById('answer-in-progress');
    }

    /**
     * Block of the answer being streamed. After a tool round (continued),
     * message N is already shown with its actions: no heading of its own.
     */
    function createLiveBlock(index, continued = false) {
      const el = document.createElement('div');
      el.className = 'message message-assistant message-live';
      el.id = 'answer-in-progress';
      el.dataset.index = String(index);
      if (continued) el.dataset.continued = 'true';
      const h2 = document.createElement('h2');
      h2.id = 'answer-in-progress-heading';
      h2.tabIndex = -1;
      h2.textContent = t('liveHeading', { n: index + 1 });
      if (continued) h2.hidden = true;
      const details = document.createElement('details');
      details.className = 'reasoning';
      details.hidden = true;
      const summary = document.createElement('summary');
      summary.textContent = t('liveReasoning');
      const reasoning = document.createElement('div');
      reasoning.className = 'reasoning-content markdown';
      reasoning.dataset.blocks = '0';
      details.append(summary, reasoning);
      const content = document.createElement('div');
      content.className = 'message-content markdown';
      content.dataset.blocks = '0';
      el.append(h2, details, content);
      messagesEl.append(el);
      return el;
    }

    /** Append the blocks of `part` ({start, blocks}) not shown yet. */
    function appendBlocks(container, part) {
      if (!container || !part || !Array.isArray(part.blocks)) return false;
      const have = Number(container.dataset.blocks) || 0;
      const total = part.start + part.blocks.length;
      if (total <= have) return false;
      container.insertAdjacentHTML('beforeend', part.blocks.slice(Math.max(0, have - part.start)).join(''));
      container.dataset.blocks = String(total);
      return true;
    }

    /** Show new blocks of the answer being streamed ({index, content, reasoning}). */
    function applyLive(live) {
      if (!live || pageOf(live.index) !== page) return;
      let el = liveBlock();
      if (el && (Number(el.dataset.index) !== live.index || (el.dataset.continued === 'true') !== Boolean(live.continued))) {
        el.remove();
        el = null;
      }
      if (!el) {
        if (!live.content?.blocks?.length && !live.reasoning?.blocks?.length) return;
        el = createLiveBlock(live.index, Boolean(live.continued));
      }
      if (appendBlocks(el.querySelector('.reasoning-content'), live.reasoning)) {
        el.querySelector('details.reasoning').hidden = false;
      }
      appendBlocks(el.querySelector(':scope > .message-content'), live.content);
    }

    /**
     * Remove the answer being streamed.
     * @returns {boolean} it held the focus (lost with it: the caller moves it)
     */
    function removeLive() {
      const el = liveBlock();
      if (!el) return false;
      const hadFocus = el.contains(document.activeElement);
      el.remove();
      return hadFocus;
    }

    function removeErrors() {
      for (const el of messagesEl.querySelectorAll('.message-error')) el.remove();
    }

    /**
     * Put the text of an unanswered message back, without erasing a draft;
     * its attached files go back to the list.
     */
    function restoreText(text, attachments) {
      if (typeof text === 'string' && !prompt.value.trim()) prompt.value = text;
      attachmentsUi?.restore(attachments);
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
      // The model and parameters choices now apply to this conversation.
      const modelLink = document.getElementById('change-model-link');
      if (modelLink) modelLink.href = `/c/${conversationId}/model?return=${encodeURIComponent(url)}`;
      const parametersLink = document.getElementById('parameters-link');
      if (parametersLink) parametersLink.href = `/c/${conversationId}/parameters?return=${encodeURIComponent(url)}`;
      const systemPromptLink = document.getElementById('system-prompt-link');
      if (systemPromptLink) systemPromptLink.href = `/c/${conversationId}/system-prompt?return=${encodeURIComponent(url)}`;
      // Language links come back to the new URL.
      for (const link of document.querySelectorAll('.language-menu a')) {
        const target = new URL(link.href);
        target.searchParams.set('return', url);
        link.href = target.pathname + target.search;
      }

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
        if (empty) {
          empty.hidden = true;
          empty.after(list);
        } else {
          sidebar.append(list);
        }
      }
      if (reply.sidebarItem) list.insertAdjacentHTML('afterbegin', reply.sidebarItem);
      // Keep one page of items (the pagination links update on the next page load).
      const listPerPage = Number(sidebar.dataset.perPage) || 0;
      while (listPerPage > 0 && list.children.length > listPerPage) list.lastElementChild.remove();
    }

    /**
     * Send the prompt text and the attached files, or `override` (a
     * suggested reply, sent alone; a draft and the attached files are then
     * left untouched).
     */
    async function submit(override) {
      if (sending || waiting) {
        announce(t('busy'));
        return;
      }
      const isOverride = typeof override === 'string';
      const text = isOverride ? override : prompt.value;
      const files = isOverride ? [] : (attachmentsUi?.ids() ?? []);
      if (!text.trim() && !files.length) {
        announce(t('emptyMessage'));
        return;
      }
      const maxLength = Number(form.dataset.maxLength) || 0;
      if (maxLength && text.length > maxLength) {
        announce(t('tooLong', { max: form.dataset.maxLengthText || String(maxLength), n: text.length }));
        return;
      }
      const problem = files.length ? attachmentsUi.problem() : null;
      if (problem) {
        announce(problem);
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
        const reply = await connection.request('send', { conversationId, text, attachments: files });
        if (!isOverride && prompt.value === text) prompt.value = '';
        if (files.length) attachmentsUi.forget(files);
        if (reply.created) adoptConversation(reply);
        if (pageOf(reply.index) !== page) {
          // The message opens a new page (or this is an older page): go to
          // the page holding it, the request goes on. Focus is put back on
          // the same control (prompt or stop button), else on the message.
          setFlash(t('messageSent'));
          const active = document.activeElement;
          setPendingFocus(active?.id && (active === prompt || active === stopButton) ? active.id : `message-${reply.index}-heading`);
          // No #fragment: the browser would move the focus to its target.
          window.location.href = withCpage(`/c/${conversationId}?page=${pageOf(reply.index)}`);
          return;
        }
        setMessageCount(Math.max(messageCount, reply.messageCount));
        insertMessage(reply.index, reply.html);
        announce(t('messageSent'));
      } catch (err) {
        setWaiting(false);
        const key = {
          busy: 'busy', too_long: 'tooLong', not_found: 'conversationNotFound', disconnected: 'notConnected',
          too_many_attachments: 'attachmentTooMany', attachment_not_found: 'attachmentNotFound', unsupported_attachment: 'attachmentsUnsupported',
          attachments_too_large: 'attachmentsTooLarge', provider_unavailable: 'providerUnavailable',
        }[err.code] ?? 'sendFailed';
        // Refused by the server although accepted here (models list changed).
        const names = attachmentsUi?.names(files).join(', ') ?? '';
        announce(t(key, {
          n: Number(document.getElementById('attachments')?.dataset.maxCount) || 10, names,
          max: form.dataset.maxLengthText || '', size: attachmentsUi?.maxTotalSizeText ?? '',
        }));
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
    // Suggested replies (buttons in assistant messages) send their text.
    messagesEl.addEventListener('click', (event) => {
      const button = event.target.closest?.('button.suggested-reply');
      if (!button || !messagesEl.contains(button)) return;
      submit(button.dataset.send ?? '');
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
      setStoredCount(msg.storedCount);
      removeErrors();
      insertMessage(msg.index, msg.html);
      setWaiting(true);
    });

    // A generated title adds its cost to the totals.
    connection.on('renamed', (msg) => {
      if (mine(msg) && msg.titleGenerated) refreshTotals();
    });

    // A tool round was stored: the answer (still in progress) is shown or
    // replaced with its actions so far. No announcement, no focus move.
    connection.on('round', (msg) => {
      if (!mine(msg)) return;
      setMessageCount(Math.max(messageCount, msg.messageCount));
      setStoredCount(msg.storedCount);
      const liveHadFocus = removeLive();
      const target = insertMessage(msg.index, msg.html, { replace: true });
      if (liveHadFocus) target?.focus();
    });

    connection.on('answer', (msg) => {
      if (!mine(msg)) return;
      setMessageCount(Math.max(messageCount, msg.messageCount));
      setStoredCount(msg.storedCount);
      setWaiting(false);
      const liveHadFocus = removeLive();
      const target = insertMessage(msg.index, msg.html, { replace: true });
      if (liveHadFocus) target?.focus(); // the focus was in the replaced block
      refreshTotals();
      if (msg.errorHtml) {
        // Partial answer kept after an error: the error is shown after it.
        removeErrors();
        messagesEl.insertAdjacentHTML('beforeend', msg.errorHtml);
        announce(t('partialFailed'));
        focusAnswer(messagesEl.querySelector('.message-error:last-child h2'));
        return;
      }
      announce(t(msg.incomplete === 'stopped' ? 'partialStopped' : 'answerReceived'));
      focusAnswer(target);
    });

    connection.on('partial', (msg) => {
      if (mine(msg) && waiting) applyLive(msg);
    });

    // Model or parameters changed (this tab or another one).
    connection.on('settings', (msg) => {
      if (mine(msg)) refreshTotals();
    });

    connection.on('stopped', (msg) => {
      if (!mine(msg)) return;
      if (msg.removedIndex !== null) removeMessage(msg.removedIndex);
      const liveHadFocus = removeLive();
      setMessageCount(msg.messageCount);
      setStoredCount(msg.storedCount);
      // Tool rounds kept: the answer is shown without its "in progress" state.
      if (msg.groupHtml) insertMessage(msg.index, msg.groupHtml, { replace: true });
      setWaiting(false);
      restoreText(msg.text, msg.attachments);
      if (liveHadFocus) prompt.focus();
      announce(t('requestStopped'));
    });

    connection.on('error', (msg) => {
      if (!mine(msg)) return;
      if (msg.removedIndex !== null) removeMessage(msg.removedIndex);
      if (typeof msg.messageCount === 'number') setMessageCount(msg.messageCount);
      setStoredCount(msg.storedCount);
      const liveHadFocus = removeLive();
      if (msg.groupHtml) insertMessage(msg.index, msg.groupHtml, { replace: true });
      setWaiting(false);
      restoreText(msg.text, msg.attachments);
      removeErrors();
      messagesEl.insertAdjacentHTML('beforeend', msg.html);
      announce(t('requestFailed'));
      const errorHeading = messagesEl.querySelector('.message-error:last-child h2');
      if (liveHadFocus) errorHeading?.focus();
      else focusAnswer(errorHeading);
    });

    // After each (re)connection: catch up with what happened meanwhile.
    connection.on('state', async (state) => {
      if (state.conversationId !== conversationId) return;
      const wasWaiting = waiting;
      let target = null;
      let answered = false;
      // Messages added meanwhile, or tool rounds added to the last one
      // (stored count changed): fetched again from the last one shown.
      const grown = state.messageCount === messageCount && typeof state.storedCount === 'number' && state.storedCount !== storedCount;
      if (state.messageCount > messageCount || (grown && messageCount > 0)) {
        try {
          const from = grown || state.storedCount !== storedCount ? Math.max(0, messageCount - 1) : messageCount;
          const reply = await connection.request('messages', { conversationId, from });
          for (const item of reply.items) {
            const known = item.index < messageCount;
            const el = insertMessage(item.index, item.html, { replace: known });
            if (item.role === 'assistant' && !known) {
              answered = true;
              target = el;
            } else if (item.role === 'assistant' && !state.pending && wasWaiting) {
              answered = true;
              target = el;
            }
          }
          setMessageCount(reply.messageCount);
          setStoredCount(reply.storedCount);
          if (answered) refreshTotals();
        } catch {
          return; // connection lost again: the next hello retries
        }
      } else if (state.messageCount < messageCount) {
        // The request ended (stop or error) while we were disconnected.
        let removed = null;
        for (let i = messageCount - 1; i >= state.messageCount; i--) removed = removeMessage(i) ?? removed;
        setMessageCount(state.messageCount);
        setStoredCount(state.storedCount);
        if (wasWaiting && !state.pending) restoreText(removed?.text ?? null, removed?.attachments);
      }
      setWaiting(state.pending);
      if (state.pending) applyLive(state.live);
      else removeLive();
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
  // source kept in data-source; copy button of each code block. Delegated,
  // so inserted messages work too.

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
    // Copy button in the header of a code block: copies the code itself.
    document.addEventListener('click', async (event) => {
      const button = event.target.closest?.('.code-copy-button');
      if (!button) return;
      const code = button.closest('.code-block')?.querySelector('pre code');
      // markdown-it ends the code with a line break: not part of the code.
      const ok = code ? await copyText(code.textContent.replace(/\n$/, '')) : false;
      announce(t(ok ? 'codeCopied' : 'copyFailed'));
    });
    // Download button of a code block: saves the code as a file (Blob).
    document.addEventListener('click', (event) => {
      const button = event.target.closest?.('.code-download-button');
      if (!button) return;
      const code = button.closest('.code-block')?.querySelector('pre code');
      if (!code) return;
      const file = button.dataset.filename || 'code.txt';
      const url = URL.createObjectURL(new Blob([code.textContent], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = file;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      announce(t('codeDownloaded', { file }));
    });
  }

  // ---- Conversation options in the sidebar: rename and delete without
  // leaving the page. The forms also work without JavaScript (redirects and
  // a confirmation page); here they are posted with fetch, asking for JSON.
  // Changes made elsewhere arrive as `renamed` / `deleted` pushes.

  const FLASH_KEY = 'chatplayground.flash';

  /** Announcement kept for the next page (e.g. after deleting the current conversation). */
  function setFlash(text) {
    try { sessionStorage.setItem(FLASH_KEY, text); } catch { /* storage unavailable */ }
  }

  function announceFlash() {
    let text = null;
    try {
      text = sessionStorage.getItem(FLASH_KEY);
      sessionStorage.removeItem(FLASH_KEY);
    } catch { /* storage unavailable */ }
    // Delayed so the screen reader has started reading the new page.
    if (text) setTimeout(() => announce(text), 500);
  }

  const FOCUS_KEY = 'chatplayground.focus';

  /** Id of the element to focus on the next page (e.g. after sending moved to a new page). */
  function setPendingFocus(id) {
    try { sessionStorage.setItem(FOCUS_KEY, id); } catch { /* storage unavailable */ }
  }

  function restorePendingFocus() {
    let id = null;
    try {
      id = sessionStorage.getItem(FOCUS_KEY);
      sessionStorage.removeItem(FOCUS_KEY);
    } catch { /* storage unavailable */ }
    const el = id ? document.getElementById(id) : null;
    if (el && !el.hidden) el.focus();
  }

  /** POST form fields to a URL asking for JSON; resolves with the reply. */
  async function postJson(url, fields = {}) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams(fields),
    });
    let data = {};
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok || !data.ok) {
      const err = new Error(data.error || 'failed');
      err.code = data.error || 'failed';
      err.text = typeof data.text === 'string' ? data.text : '';
      throw err;
    }
    return data;
  }

  function setupConversationOptions(main, connection) {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    const renameDialog = document.getElementById('rename-dialog');
    const renameForm = document.getElementById('rename-dialog-form');
    const renameInput = document.getElementById('rename-dialog-title');
    const renameError = document.getElementById('rename-dialog-error');
    const deleteDialog = document.getElementById('delete-dialog');
    const deleting = new Set(); // ids deleted from this page
    const currentId = () => main?.getAttribute('data-conversation-id') || null;
    const itemOf = (id) => [...sidebar.querySelectorAll('li.conversation-item')].find((li) => li.dataset.conversationId === id) ?? null;
    const canUse = (dialog) => dialog && typeof dialog.showModal === 'function';

    function applyRename(id, { title, documentTitle, optionsLabel }) {
      const item = itemOf(id);
      if (item) {
        item.dataset.title = title;
        const titleEl = item.querySelector('.conversation-title');
        if (titleEl) titleEl.textContent = title;
        const summary = item.querySelector('.conversation-options > summary');
        if (summary && optionsLabel) summary.textContent = optionsLabel;
      }
      if (currentId() === id) {
        const heading = document.getElementById('conversation-title');
        if (heading) heading.textContent = title;
        if (documentTitle) document.title = documentTitle;
      }
    }

    /**
     * Remove an item from the list. With moveFocus, the focus goes to the
     * next item, else the previous one, else "New conversation".
     */
    function removeItem(item, moveFocus) {
      const list = item.parentElement;
      const neighbour = item.nextElementSibling ?? item.previousElementSibling;
      item.remove();
      if (list && list.children.length === 0) {
        list.remove();
        const empty = document.getElementById('sidebar-empty');
        if (empty) empty.hidden = false;
      }
      if (moveFocus) {
        const target = neighbour?.querySelector('.conversation-link') ?? sidebar.querySelector('.new-conversation');
        target?.focus();
      }
    }

    // One dialog at a time (they are modal): {dialog, item, opener, url}.
    // Choices are handled on the dialog's form submission, its Cancel button
    // and its "cancel" event (Escape), not on its "close" event, which is
    // dispatched asynchronously (and late in a hidden page).
    let active = null;

    function openDialog(dialog, link, item) {
      active = { dialog, item, opener: link, url: link.pathname };
      dialog.showModal();
    }

    /** Close the active dialog; returns what it was about. */
    function closeDialog() {
      const current = active;
      active = null;
      if (current?.dialog.open) current.dialog.close();
      return current;
    }

    function cancelDialog() {
      closeDialog()?.opener.focus();
    }

    // ---- Rename: errors are shown inside the dialog (role="alert"), since
    // the live region is inert while a modal dialog is open.

    function setRenameError(text) {
      if (!renameError || !renameInput) return;
      renameError.textContent = text ?? '';
      renameError.hidden = !text;
      if (text) {
        renameInput.setAttribute('aria-invalid', 'true');
        renameInput.setAttribute('aria-describedby', 'rename-dialog-error');
      } else {
        renameInput.removeAttribute('aria-invalid');
        renameInput.removeAttribute('aria-describedby');
      }
    }

    function openRename(link, item) {
      renameInput.value = item.dataset.title ?? '';
      setRenameError(null);
      openDialog(renameDialog, link, item);
      renameInput.focus();
      renameInput.select();
    }

    let renaming = false;
    renameForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!active || active.dialog !== renameDialog || renaming) return;
      if (!renameInput.value.trim()) {
        setRenameError(t('emptyTitle'));
        renameInput.focus();
        return;
      }
      const { item, url } = active;
      renaming = true;
      try {
        const reply = await postJson(url, { title: renameInput.value });
        applyRename(item.dataset.conversationId, reply);
        closeDialog()?.opener.focus();
        announce(t('renamed'));
      } catch (err) {
        const key = { empty_title: 'emptyTitle', too_long: 'titleTooLong', not_found: 'conversationNotFound' }[err.code] ?? 'renameFailed';
        setRenameError(t(key));
        renameInput.focus();
      } finally {
        renaming = false;
      }
    });
    renameDialog?.querySelector('.dialog-cancel')?.addEventListener('click', cancelDialog);

    // ---- Delete

    function openDelete(link, item) {
      const text = document.getElementById('delete-dialog-text');
      if (text) text.textContent = t('deleteConfirmText', { title: item.dataset.title });
      openDialog(deleteDialog, link, item);
    }

    async function remove({ item, opener, url }) {
      const id = item.dataset.conversationId;
      const title = item.dataset.title;
      deleting.add(id);
      try {
        await postJson(url);
      } catch (err) {
        deleting.delete(id);
        announce(t(err.code === 'not_found' ? 'conversationNotFound' : 'deleteFailed'));
        opener.focus();
        return;
      }
      if (currentId() === id) {
        // The page shows a conversation that no longer exists: go to a new one.
        setFlash(t('deleted', { title }));
        const page = Number(sidebar.dataset.page) || 1;
        location.assign(page > 1 ? `/?cpage=${page}` : '/');
        return;
      }
      removeItem(item, true);
      announce(t('deleted', { title }));
    }

    deleteDialog?.querySelector('form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (event.submitter?.value !== 'confirm') {
        cancelDialog();
        return;
      }
      const current = closeDialog();
      if (current) remove(current);
    });

    for (const dialog of [renameDialog, deleteDialog]) {
      dialog?.addEventListener('cancel', (event) => {
        event.preventDefault();
        cancelDialog();
      });
      dialog?.addEventListener('close', () => { if (active?.dialog === dialog) cancelDialog(); });
    }

    // ---- Generate a title (link shown only with a title model): posted at
    // once, the status is announced (the user asked for it); the focus
    // stays on the link.
    const generating = new Set(); // conversation ids
    async function generateTitle(link, item) {
      const id = item.dataset.conversationId;
      if (generating.has(id)) return;
      generating.add(id);
      announce(t('titleGenerating'));
      try {
        const reply = await postJson(link.pathname);
        applyRename(id, reply);
        announce(t('titleGenerated', { title: reply.title }));
      } catch (err) {
        const key = { not_found: 'conversationNotFound', no_message: 'titleNoMessage' }[err.code] ?? 'titleFailed';
        announce(t(key));
      } finally {
        generating.delete(id);
      }
    }

    // Links "Rename" / "Delete": a plain click opens the dialog; a modified
    // click (new tab...) or a browser without <dialog> follows the link to
    // the server page. "Generate a title" is posted at once.
    sidebar.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const titleLink = event.target.closest?.('a.title-link');
      const titleItem = titleLink?.closest('li.conversation-item');
      if (titleLink && titleItem) {
        event.preventDefault();
        generateTitle(titleLink, titleItem);
        return;
      }
      const link = event.target.closest?.('a.rename-link, a.delete-link');
      const item = link?.closest('li.conversation-item');
      if (!link || !item) return;
      const isRename = link.classList.contains('rename-link');
      const dialog = isRename ? renameDialog : deleteDialog;
      if (!canUse(dialog) || (isRename && (!renameForm || !renameInput))) return;
      event.preventDefault();
      if (isRename) openRename(link, item);
      else openDelete(link, item);
    });

    if (!connection) return;
    connection.on('renamed', (msg) => applyRename(msg.conversationId, msg));
    connection.on('deleted', (msg) => {
      if (deleting.has(msg.conversationId)) return;
      const item = itemOf(msg.conversationId);
      if (item) removeItem(item, item.contains(document.activeElement));
      if (currentId() === msg.conversationId) announce(t('deletedElsewhere'));
    });
  }

  // ---- Workspace page (/files): upload (JavaScript only, like
  // attachments), rename and delete dialogs (pages without JavaScript).
  // After a change made here the page is reloaded (the list is rendered by
  // the server) with the announcement in the flash and the focus kept on
  // the matching element. Changes made elsewhere (the model, another tab)
  // arrive as `workspace` pushes: a notice with a reload link is shown and
  // announced once; the list is never replaced under the user.

  function setupFiles(main, connection) {
    if (!main?.hasAttribute('data-files-page')) return;
    let busy = 0; // own changes in progress: their pushes are ignored
    const notice = document.getElementById('files-changed');

    function showChanged() {
      if (busy || !notice || !notice.hidden) return;
      notice.hidden = false;
      announce(t('filesChanged'));
    }

    function reloadWith(text, focusId) {
      if (text) setFlash(text);
      if (focusId) setPendingFocus(focusId);
      location.reload();
    }

    // ---- Upload: one file at a time (files with the same name replace
    // each other in order). Without failure the page is reloaded; with
    // failures they stay shown next to the field.
    const box = document.getElementById('files-upload');
    const input = document.getElementById('files-input');
    const errorEl = document.getElementById('files-upload-error');
    if (box && input && errorEl) {
      box.hidden = false;
      const maxSize = Number(box.dataset.maxSize) || 0;
      const maxSizeText = box.dataset.maxSizeText || '';
      input.addEventListener('change', async () => {
        const files = [...(input.files ?? [])];
        input.value = '';
        if (!files.length) return;
        errorEl.hidden = true;
        busy++;
        const done = [];
        const errors = [];
        for (const file of files) {
          const failed = (reason) => errors.push(t('fileUploadFailed', { name: file.name, reason }));
          if (maxSize && file.size > maxSize) {
            failed(t('fileTooLarge', { size: maxSizeText }));
            continue;
          }
          if (file.size === 0) {
            failed(t('fileUploadEmpty'));
            continue;
          }
          try {
            const response = await fetch('/files', {
              method: 'POST',
              headers: {
                Accept: 'application/json',
                'Content-Type': file.type || 'application/octet-stream',
                'X-File-Name': encodeURIComponent(file.name),
              },
              body: file,
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.ok) failed(data.text || t('fileActionFailed'));
            else done.push(data);
          } catch {
            failed(t('fileActionFailed'));
          }
        }
        const parts = [];
        if (done.length === 1) parts.push(t(done[0].replaced ? 'fileReplaced' : 'fileUploaded', { name: done[0].name }));
        else if (done.length > 1) parts.push(t('filesUploaded', { n: done.length }));
        if (!errors.length) {
          reloadWith(parts.join(' '), 'files-input');
          return;
        }
        busy--;
        errorEl.textContent = errors.join(' ');
        errorEl.hidden = false;
        if (done.length) showChanged();
        announce([...parts, ...errors].join(' '));
      });
    }

    // ---- Rename and delete dialogs (errors inside the dialog: the live
    // region is inert behind it).
    const renameDialog = document.getElementById('file-rename-dialog');
    const renameForm = document.getElementById('file-rename-dialog-form');
    const renameHeading = document.getElementById('file-rename-dialog-heading');
    const renameInput = document.getElementById('file-rename-dialog-name');
    const renameError = document.getElementById('file-rename-dialog-error');
    const deleteDialog = document.getElementById('file-delete-dialog');
    let active = null; // {dialog, item, opener, url}

    function closeDialog() {
      const current = active;
      active = null;
      if (current?.dialog.open) current.dialog.close();
      return current;
    }

    function cancelDialog() {
      closeDialog()?.opener.focus();
    }

    function setRenameError(text) {
      renameError.textContent = text ?? '';
      renameError.hidden = !text;
      if (text) {
        renameInput.setAttribute('aria-invalid', 'true');
        renameInput.setAttribute('aria-describedby', 'file-rename-dialog-error');
      } else {
        renameInput.removeAttribute('aria-invalid');
        renameInput.removeAttribute('aria-describedby');
      }
    }

    main.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('a.file-rename-link, a.file-delete-link');
      const item = link?.closest('li.file-item');
      if (!link || !item) return;
      const isRename = link.classList.contains('file-rename-link');
      const dialog = isRename ? renameDialog : deleteDialog;
      if (!dialog || typeof dialog.showModal !== 'function' || (isRename && !(renameForm && renameInput && renameError && renameHeading))) return;
      event.preventDefault();
      const name = item.dataset.name;
      active = { dialog, item, opener: link, url: link.pathname };
      if (isRename) {
        renameHeading.textContent = t('fileRenameTitle', { name });
        renameInput.value = name;
        setRenameError(null);
        dialog.showModal();
        renameInput.focus();
        // The name without its extension is selected.
        const dot = name.lastIndexOf('.');
        renameInput.setSelectionRange(0, dot > 0 ? dot : name.length);
      } else {
        const text = document.getElementById('file-delete-dialog-text');
        if (text) text.textContent = t('fileDeleteText', { name });
        dialog.showModal();
      }
    });

    let renaming = false;
    renameForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!active || active.dialog !== renameDialog || renaming) return;
      const value = renameInput.value.trim();
      if (!value) {
        setRenameError(t('fileEmptyName'));
        renameInput.focus();
        return;
      }
      const { item, url } = active;
      renaming = true;
      busy++;
      try {
        const reply = await postJson(url, { name: value });
        closeDialog();
        reloadWith(t('fileRenamed', { name: item.dataset.name, newName: reply.newName }), reply.focusId);
      } catch (err) {
        busy--;
        setRenameError(err.text || t('fileActionFailed'));
        renameInput.focus();
      } finally {
        renaming = false;
      }
    });
    renameDialog?.querySelector('.dialog-cancel')?.addEventListener('click', cancelDialog);

    deleteDialog?.querySelector('form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (event.submitter?.value !== 'confirm') {
        cancelDialog();
        return;
      }
      const current = closeDialog();
      if (!current) return;
      const { item, opener, url } = current;
      // After the reload, the focus goes to the next file, else the previous one.
      const neighbour = (item.nextElementSibling ?? item.previousElementSibling)?.querySelector('a.file-link');
      busy++;
      try {
        await postJson(url);
        reloadWith(t('fileDeleted', { name: item.dataset.name }), neighbour?.id ?? 'main');
      } catch (err) {
        busy--;
        announce(err.text || t('fileActionFailed'));
        opener.focus();
      }
    });

    for (const dialog of [renameDialog, deleteDialog]) {
      dialog?.addEventListener('cancel', (event) => {
        event.preventDefault();
        cancelDialog();
      });
      dialog?.addEventListener('close', () => { if (active?.dialog === dialog) cancelDialog(); });
    }

    connection?.on('workspace', showChanged);
  }

  // ---- Model choice: the "Change model" link opens a modal dialog whose
  // list is rendered by the server, one page at a time (fragment of the
  // model page), and asked for again when a filter, the sort or the page
  // changes. The result count and the page are announced by a status
  // element inside the dialog (the page's live region is inert behind a
  // modal dialog).

  const FILTER_DELAY_MS = 400;

  function setupModelChoice(main, connection) {
    const dialog = document.getElementById('model-dialog');
    const filter = document.getElementById('model-filter');
    const count = document.getElementById('model-count');
    const listEl = document.getElementById('model-dialog-list');
    const nameEl = document.getElementById('current-model-name');
    if (!dialog || typeof dialog.showModal !== 'function' || !filter || !count || !listEl) return;
    let opener = null;
    let filterTimer = null; // filter typed, list not asked for yet
    let loadId = 0;
    let shown = { page: 1, pageCount: 1 }; // last page displayed
    let page = 1; // last page asked for

    // Filters and sort (check boxes provider, in, out; radio buttons sort), applied
    // at once; the <details> summary names the current state.
    const filtersBox = dialog.querySelector('.model-filters');
    const checkedValues = (name) => [...dialog.querySelectorAll(`.model-filters input[name="${name}"]:checked`)].map((i) => i.value);
    const currentSort = () => dialog.querySelector('.model-filters input[name="sort"]:checked')?.value ?? 'name';

    function updateFiltersSummary() {
      const summary = filtersBox?.querySelector('summary');
      if (!summary) return;
      const n = checkedValues('provider').length + checkedValues('in').length + checkedValues('out').length;
      const sort = t({ price: 'modelSortPrice', 'price-desc': 'modelSortPriceDesc' }[currentSort()] ?? 'modelSortName');
      const key = n === 0 ? 'modelFiltersNone' : n === 1 ? 'modelFiltersOne' : 'modelFiltersOther';
      summary.textContent = t('modelFilters', { state: t(key, { n, sort }) });
    }

    /**
     * Update a pagination nav in place, so that the command just used keeps
     * the focus (Next or Previous can be repeated without moving). A
     * command that becomes unavailable loses its href but stays focusable.
     */
    function updateNav(nav, fresh) {
      nav.querySelector('.pagination-status').textContent = fresh.querySelector('.pagination-status').textContent;
      for (const link of nav.querySelectorAll('a[data-move]')) {
        const next = fresh.querySelector(`a[data-move="${link.dataset.move}"]`);
        // Attributes added before the others are removed: never unfocusable.
        for (const { name, value } of next.attributes) link.setAttribute(name, value);
        for (const name of link.getAttributeNames()) if (!next.hasAttribute(name)) link.removeAttribute(name);
      }
    }

    /** Show a list fragment; the navs are kept when both lists have them. */
    function showResults(fresh) {
      const current = listEl.querySelector('.model-results');
      const navs = current ? [...current.querySelectorAll('.model-pagination')] : [];
      const freshNavs = [...fresh.querySelectorAll('.model-pagination')];
      if (navs.length !== 2 || freshNavs.length !== 2) {
        const hadFocus = listEl.contains(document.activeElement);
        listEl.replaceChildren(fresh);
        if (hadFocus) filter.focus();
        return;
      }
      current.querySelector('.model-notice')?.remove();
      const notice = fresh.querySelector('.model-notice');
      if (notice) current.prepend(notice);
      navs.forEach((nav, i) => updateNav(nav, freshNavs[i]));
      current.querySelector('.model-list').replaceWith(fresh.querySelector('.model-list'));
      // The bottom nav moves with the length of the list.
      if (navs[1].contains(document.activeElement)) document.activeElement.scrollIntoView({ block: 'nearest' });
    }

    /** Ask for a page of the list with the current filters. */
    async function load(target, { paging = false, opening = false } = {}) {
      clearTimeout(filterTimer);
      filterTimer = null;
      page = target;
      const id = ++loadId;
      try {
        const url = new URL(opener.href);
        url.searchParams.set('fragment', '1');
        url.searchParams.set('page', String(target));
        url.searchParams.set('sort', currentSort());
        if (filter.value.trim()) url.searchParams.set('q', filter.value.trim());
        for (const name of ['provider', 'in', 'out']) for (const value of checkedValues(name)) url.searchParams.append(name, value);
        const response = await fetch(url, { headers: { Accept: 'text/html' } });
        if (!response.ok) throw new Error(String(response.status));
        const template = document.createElement('template');
        template.innerHTML = await response.text();
        if (id !== loadId) return;
        const fresh = template.content.querySelector('.model-results');
        // Read once, with the count, when the dialog opens.
        const notice = opening ? fresh.querySelector('.model-notice')?.textContent ?? '' : '';
        showResults(fresh);
        shown = { page: Number(fresh.dataset.page), pageCount: Number(fresh.dataset.pageCount) };
        page = shown.page;
        count.textContent = paging ? fresh.dataset.pageStatus : [fresh.dataset.status, notice].filter(Boolean).join('. ');
      } catch {
        if (id !== loadId) return;
        page = shown.page;
        count.textContent = t('modelListFailed');
      }
    }

    function close() {
      clearTimeout(filterTimer);
      filterTimer = null;
      loadId++; // a list still loading is ignored
      if (dialog.open) dialog.close();
      const target = opener;
      opener = null;
      target?.focus();
    }

    function open(link) {
      opener = link;
      filter.value = '';
      listEl.replaceChildren();
      shown = { page: 1, pageCount: 1 };
      count.textContent = t('loading');
      dialog.showModal();
      filter.focus();
      load(1, { opening: true });
    }

    // While typing, the list is asked for once the typing pauses.
    filter.addEventListener('input', () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => load(1), FILTER_DELAY_MS);
    });
    filtersBox?.addEventListener('change', () => {
      updateFiltersSummary();
      load(1);
    });
    listEl.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('a[data-move]');
      if (!link) return;
      event.preventDefault();
      // A filter just typed: its first page comes first.
      if (filterTimer !== null) return void load(1);
      // Relative to the last page asked for: quick repeated presses add up.
      const target = { first: 1, previous: page - 1, next: page + 1, last: shown.pageCount }[link.dataset.move];
      if (target >= 1 && target <= shown.pageCount && target !== page) load(target, { paging: true });
    });
    // Enter in the filter must not submit anything.
    filter.addEventListener('keydown', (event) => { if (event.key === 'Enter') event.preventDefault(); });
    dialog.querySelector('.dialog-cancel')?.addEventListener('click', close);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });

    let selecting = false;
    listEl.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.target;
      const model = event.submitter?.value;
      if (!model || selecting) return;
      selecting = true;
      try {
        const response = await fetch(form.action, {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: new URLSearchParams({ model }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) throw new Error(data.error || 'failed');
        if (nameEl) nameEl.textContent = data.modelName;
        setParametersSummary(data.parametersSummary);
        const problem = attachmentsUi?.setModalities(data.inputModalities) ?? null;
        close();
        announce(problem ? `${t('modelSelected', { name: data.modelName })} ${problem}` : t('modelSelected', { name: data.modelName }));
      } catch {
        count.textContent = t('modelFailed');
      } finally {
        selecting = false;
      }
    });

    document.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('#change-model-link');
      if (!link) return;
      event.preventDefault();
      open(link);
    });

    // Model changed in another tab of the same conversation.
    connection?.on('settings', (msg) => {
      if (msg.conversationId !== (main.getAttribute('data-conversation-id') || null)) return;
      if (nameEl && msg.modelName) nameEl.textContent = msg.modelName;
      setParametersSummary(msg.parametersSummary);
      attachmentsUi?.setModalities(msg.inputModalities);
    });
  }

  /** Text of the "Parameters: …" link near the prompt. */
  function setParametersSummary(text) {
    const el = document.getElementById('current-parameters');
    if (el && typeof text === 'string' && text) el.textContent = text;
  }

  // ---- Generation parameters: the "Parameters: …" link opens a modal
  // dialog whose form is rendered by the server (fragment of the parameters
  // page) each time it opens, since the parameters offered depend on the
  // current model. Invalid values come back as the form with its errors;
  // the focus then goes to the first invalid field (its error is part of
  // its description). Loading and save failures go to the dialog's alert.

  function setupParameters() {
    const dialog = document.getElementById('parameters-dialog');
    const status = document.getElementById('parameters-status');
    const content = document.getElementById('parameters-dialog-content');
    if (!dialog || typeof dialog.showModal !== 'function' || !status || !content) return;
    let opener = null;
    let loadId = 0;
    let saving = false;

    function close() {
      loadId++; // a form still loading is ignored
      if (dialog.open) dialog.close();
      const target = opener;
      opener = null;
      target?.focus();
    }

    function firstField() {
      return content.querySelector('[aria-invalid="true"]')
        ?? content.querySelector('input[type="text"], input[type="radio"]:checked, input[type="radio"]')
        ?? content.querySelector('button');
    }

    function showForm(markup) {
      content.innerHTML = markup;
      firstField()?.focus();
    }

    async function open(link) {
      opener = link;
      content.replaceChildren();
      status.textContent = '';
      dialog.showModal();
      const id = ++loadId;
      try {
        const url = new URL(link.href);
        url.searchParams.set('fragment', '1');
        const response = await fetch(url, { headers: { Accept: 'text/html' } });
        if (!response.ok) throw new Error(String(response.status));
        const markup = await response.text();
        if (id !== loadId) return;
        showForm(markup);
      } catch {
        if (id === loadId) status.textContent = t('parametersLoadFailed');
      }
    }

    content.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.target;
      if (saving || !(form instanceof HTMLFormElement)) return;
      saving = true;
      status.textContent = '';
      try {
        const response = await fetch(form.action, {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: new URLSearchParams(new FormData(form)),
        });
        const data = await response.json().catch(() => ({}));
        if (data.error === 'invalid' && typeof data.html === 'string') {
          showForm(data.html);
          return;
        }
        if (!response.ok || !data.ok) throw new Error(data.error || 'failed');
        setParametersSummary(data.summary);
        close();
        announce(t('parametersSaved'));
      } catch {
        status.textContent = t('parametersFailed');
      } finally {
        saving = false;
      }
    });

    content.addEventListener('click', (event) => {
      if (event.target.closest?.('.dialog-cancel')) close();
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });

    document.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('#parameters-link');
      if (!link) return;
      event.preventDefault();
      open(link);
    });
  }

  // ---- System prompts: the "System prompt: …" link opens a modal dialog
  // showing server-rendered fragments of the system prompt pages: the choice
  // list, then, inside the same dialog, the create / edit form or the delete
  // confirmation (their Cancel button goes back to the list). Results and
  // failures go to the dialog's status element. The line near the prompt
  // (#system-prompt-area, with the "modified" notice) is re-fetched from the
  // server after a change, here or in another tab (`systemPrompt` push).

  async function fetchFragment(href, fragment) {
    const url = new URL(href, location.href);
    url.searchParams.set('fragment', fragment);
    const response = await fetch(url, { headers: { Accept: 'text/html' } });
    if (!response.ok) throw new Error(String(response.status));
    return response.text();
  }

  function setupSystemPrompts(main, connection) {
    const dialog = document.getElementById('system-prompt-dialog');
    const status = document.getElementById('system-prompt-status');
    const content = document.getElementById('system-prompt-dialog-content');
    const areaLink = () => document.getElementById('system-prompt-link');
    const conversationId = () => main?.getAttribute('data-conversation-id') || null;

    /** Re-render the line near the prompt; the focus stays on it if it was there. */
    async function refreshArea() {
      const link = areaLink();
      if (!link) return;
      const markup = await fetchFragment(link.href, 'line');
      const current = document.getElementById('system-prompt-area');
      if (!current) return;
      const hadFocus = current.contains(document.activeElement);
      current.outerHTML = markup;
      if (hadFocus) areaLink()?.focus();
    }

    // "Apply the new version" (a real form, also without the dialog).
    document.addEventListener('submit', async (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.id !== 'system-prompt-notice') return;
      event.preventDefault();
      try {
        await postJson(form.action);
        await refreshArea();
        announce(t('systemPromptApplied'));
      } catch {
        announce(t('systemPromptFailed'));
      }
    });

    connection?.on('systemPrompt', (msg) => {
      if (msg.conversationId === conversationId()) refreshArea().catch(() => {});
    });

    if (!dialog || typeof dialog.showModal !== 'function' || !status || !content) return;
    let opener = null;
    let listUrl = null;
    let loadId = 0;
    let busy = false;
    let changed = false; // a prompt was created, edited or deleted

    async function close() {
      loadId++; // a fragment still loading is ignored
      if (dialog.open) dialog.close();
      const target = opener;
      opener = null;
      target?.focus();
      if (changed) {
        changed = false;
        await refreshArea().catch(() => {});
      }
    }

    /** Load a fragment into the dialog, then focus what focusFn returns. */
    async function load(href, focusFn) {
      const id = ++loadId;
      try {
        const markup = await fetchFragment(href, '1');
        if (id !== loadId) return;
        content.innerHTML = markup;
        (focusFn() ?? content.querySelector('button, a, input, textarea'))?.focus();
      } catch {
        if (id === loadId) status.textContent = t('systemPromptLoadFailed');
      }
    }

    const selectButton = (value) => [...content.querySelectorAll('button.choice-select')].find((b) => b.value === value) ?? null;
    const currentButton = () => content.querySelector('.choice-item.is-current button.choice-select');

    function showList(focusValue) {
      return load(listUrl, () => (focusValue ? selectButton(focusValue) : null) ?? currentButton());
    }

    const firstField = () => content.querySelector('[aria-invalid="true"]') ?? content.querySelector('#sp-name');

    function open(link) {
      opener = link;
      listUrl = link.href;
      changed = false;
      content.replaceChildren();
      status.textContent = t('loading');
      dialog.showModal();
      showList(null).then(() => { if (status.textContent === t('loading')) status.textContent = ''; });
    }

    // Links inside the dialog: create / edit / delete open their form here.
    let back = null; // value of the select button to focus when going back
    content.addEventListener('click', (event) => {
      if (event.target.closest?.('.dialog-back')) {
        status.textContent = '';
        showList(back);
        return;
      }
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('a.system-prompt-create, a.system-prompt-edit, a.system-prompt-delete');
      if (!link) return;
      event.preventDefault();
      status.textContent = '';
      back = link.closest('.choice-item')?.dataset.id ?? null;
      const isDelete = link.classList.contains('system-prompt-delete');
      // Delete: focus on Cancel (the safe choice); forms: the name field.
      load(link.href, isDelete ? () => content.querySelector('.dialog-back') : firstField);
    });

    content.addEventListener('submit', async (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      event.preventDefault();
      if (busy) return;
      busy = true;
      status.textContent = '';
      try {
        if (form.id === 'system-prompt-list-form') {
          const value = event.submitter?.value;
          if (!value) return;
          const data = await postJson(form.action, { systemPrompt: value });
          changed = true; // the line near the prompt is re-rendered
          await close();
          announce(data.name ? t('systemPromptSelected', { name: data.name }) : t('systemPromptNone'));
          return;
        }
        if (form.id === 'system-prompt-form') {
          const response = await fetch(form.action, {
            method: 'POST',
            headers: { Accept: 'application/json' },
            body: new URLSearchParams(new FormData(form)),
          });
          const data = await response.json().catch(() => ({}));
          if (data.error === 'invalid' && typeof data.html === 'string') {
            content.innerHTML = data.html;
            firstField()?.focus();
            return;
          }
          if (!response.ok || !data.ok) throw new Error(data.error || 'failed');
          changed = true;
          await showList(data.id);
          status.textContent = t('systemPromptSaved', { name: data.name });
          return;
        }
        if (form.id === 'system-prompt-delete-form') {
          const data = await postJson(form.action);
          changed = true;
          await showList('none');
          status.textContent = t('systemPromptDeleted', { name: data.name });
        }
      } catch {
        status.textContent = t('systemPromptFailed');
      } finally {
        busy = false;
      }
    });

    dialog.querySelector('.dialog-cancel')?.addEventListener('click', () => { close(); });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });

    document.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('#system-prompt-link');
      if (!link) return;
      event.preventDefault();
      open(link);
    });
  }

  // ---- System prompt form: "Load the content from a text file" (field
  // shown only with JavaScript, never submitted). The file is read here and
  // its text replaces the textarea content; nothing is saved until the form
  // is. The name field, when empty, gets the file name without extension.
  // Success goes to the dialog status (the page live region outside it);
  // refusals to the field's own alert.
  function setupSystemPromptFiles() {
    document.addEventListener('change', async (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.id !== 'sp-file') return;
      const file = input.files?.[0];
      input.value = ''; // the same file can be chosen again
      if (!file) return;
      const form = input.form;
      const textarea = form?.querySelector('#sp-content');
      const error = form?.querySelector('#sp-file-error');
      if (!textarea || !error) return;
      const maxLength = Number(input.dataset.maxLength) || Infinity;
      const showError = (key) => {
        error.textContent = t(key, { name: file.name, max: input.dataset.maxText ?? '' });
        error.hidden = false;
      };
      error.hidden = true;
      error.textContent = '';
      // A UTF-16 code unit takes at most 3 UTF-8 bytes: larger files are
      // too long without reading them.
      if (file.size > maxLength * 3) return showError('systemPromptFileTooLong');
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      } catch (err) {
        return showError(err instanceof TypeError ? 'systemPromptFileNotText' : 'systemPromptFileFailed');
      }
      if (text.includes(String.fromCharCode(0))) return showError('systemPromptFileNotText');
      text = text.replace(/\r\n?/g, '\n');
      if (!text.trim()) return showError('systemPromptFileEmpty');
      if (text.length > maxLength) return showError('systemPromptFileTooLong');
      textarea.value = text;
      const nameField = form.querySelector('#sp-name');
      if (nameField && !nameField.value.trim()) {
        const base = file.name.replace(/\.[^.]+$/, '') || file.name;
        nameField.value = nameField.maxLength > 0 ? base.slice(0, nameField.maxLength) : base;
      }
      textarea.focus();
      textarea.setSelectionRange(0, 0);
      textarea.scrollTop = 0;
      const message = t('systemPromptFileLoaded', { name: file.name });
      const status = input.closest('dialog')?.querySelector('[role="status"]');
      if (status) status.textContent = message;
      else announce(message);
    });
  }

  // ---- "Create a branch from message N" (message details). Without
  // JavaScript the form posts and redirects; here it is posted with fetch so
  // that the new conversation page announces the branch (flash), and a
  // failure is announced without leaving the page.
  function setupBranchForms() {
    document.addEventListener('submit', async (event) => {
      const form = event.target.closest?.('form.branch-form');
      if (!form) return;
      event.preventDefault();
      const button = form.querySelector('button');
      if (button?.getAttribute('aria-disabled') === 'true') return;
      button?.setAttribute('aria-disabled', 'true');
      try {
        const data = await postJson(form.action, { index: form.elements.index.value });
        setFlash(t('branchCreated', { title: data.title }));
        window.location.href = data.url;
      } catch {
        button?.removeAttribute('aria-disabled');
        announce(t('branchFailed'));
      }
    });
  }

  // ---- Media players (generated audio). Just after an <audio> element is
  // displayed (page load, new answer), its file is not loaded yet and
  // Chrome exposes it as "Unable to play media"; JAWS kept that text even
  // once the file was playable (user report, 2026-11-30). When the
  // metadata is loaded, the aria-label is set again so that Chrome
  // recomputes the accessible name and notifies screen readers. The label
  // itself does not change: no effect elsewhere.
  function setupMediaNames() {
    const refreshed = new WeakSet(); // once per element
    const refresh = (el) => {
      const label = el.getAttribute('aria-label');
      if (label === null || refreshed.has(el)) return;
      refreshed.add(el);
      el.removeAttribute('aria-label');
      // A timer, not requestAnimationFrame (not run in a hidden tab).
      setTimeout(() => el.setAttribute('aria-label', label), 50);
    };
    // Media events do not bubble: listened to in the capture phase.
    document.addEventListener('loadedmetadata', (event) => {
      if (event.target instanceof HTMLMediaElement) refresh(event.target);
    }, true);
    for (const el of document.querySelectorAll('audio, video')) {
      if (el.readyState >= HTMLMediaElement.HAVE_METADATA) refresh(el);
    }
  }

  setupMediaNames();
  setupSidebar();
  setupCopyButtons();
  setupBranchForms();
  setupSystemPromptFiles();

  // Chat pages carry data-conversation-id on <main> ("" = new conversation);
  // other pages (404…) have no WebSocket.
  const main = document.getElementById('main');
  let connection = null;
  if (main && main.hasAttribute('data-conversation-id')) {
    connection = createConnection(main.getAttribute('data-conversation-id') || null);
    setupChat(connection, main);
  } else if (main && main.hasAttribute('data-files-page')) {
    // The workspace page subscribes to no conversation; it only listens
    // to the `workspace` pushes sent to every socket.
    connection = createConnection(null);
    setupFiles(main, connection);
  }
  setupConversationOptions(main, connection);
  if (main) setupModelChoice(main, connection);
  setupParameters();
  setupSystemPrompts(main, connection);
  restorePendingFocus();
  announceFlash();

  window.ChatPlayground = { t, announce, connection };
})();
