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

  setupSidebar();
  setupPromptForm();

  window.ChatPlayground = { t, announce };
})();
