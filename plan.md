# ChatPlayground — Implementation plan

A small, accessible (screen-reader first) web chat application talking to an
OpenAI-compatible Chat Completions endpoint (OpenRouter for testing).

Goals: learn the Chat Completions API, experiment with models and parameters,
and serve as a reusable base for more specialised applications.

---

## How to resume work (read this first)

This plan is the single source of truth for progress. It is written so that
work can resume from a fresh conversation with no other context.

1. Read `CLAUDE.md` (working rules + decisions) and this file.
2. Look at **Current status** below: it names the next step.
3. Before coding, check the actual state of the repository (`git log`,
   `git status`, files present) and compare with the step checkboxes; if they
   disagree, trust the repository, fix the plan, and tell the user.
4. Implement **one step at a time**. A step is finished only when every item
   of its "Done when" list has been verified.
5. At the end of a step:
   - tick its checkboxes (`[x]`), update **Current status**;
   - add a line to **Progress log** (date, step, what was done, deviations
     from the plan, anything the next step must know);
   - record any new decision in `CLAUDE.md` ("Decisions taken");
   - propose a commit to the user (one commit per step, message
     `Step N: <title>`).
6. If a step reveals that the plan is wrong or incomplete, update the plan
   first (and say so in the Progress log) rather than silently diverging.

Status legend: `[ ]` todo, `[~]` in progress, `[x]` done, `[-]` skipped.

## Current status

- **Steps 18–20 done** (code blocks, branch a conversation, file
  attachments; added on 2026-11-28 at the user's request). Step 20's
  real image request done (free Nvidia vision model). Step 16 skipped.
- **Step 21 done** (generated files, code block improvements, syntax
  highlighting; 2026-11-29).
- **Step 22 done** (server-side streaming and audio output,
  2026-11-30).
- **Step 23 done** (progressive display in the browser,
  `streamToBrowser`, tested by the user with JAWS; 2026-11-30).
- **Step 24 implemented** (generated titles, `titleModel`; 2026-11-30):
  mock tests and 3 real title requests done (Nemotron free), user test
  pending.
- **Step 25 implemented** (tool loop and workspace file tools,
  2026-12-01): mock tests, browser check and one real request (free
  Nemotron, 3 rounds) done; user test (JAWS) pending. Real paid image
  and audio output tested on 2026-12-01 (see Progress log); large
  encrypted reasoning blocks now stored apart. Steps 25-29 revised with
  the user (2026-12-01).
- **Step 26 implemented** (workspace page `/files`, any file type,
  attachments saved to the workspace; 2026-12-01): tests and browser
  check (mock) done; user test (JAWS, PDF opening in Chrome) pending.
- **Step 27 implemented** (web access through OpenRouter server tools,
  conversation tools, date; 2026-12-02): real check request done
  (works in Chat Completions, streamed), tests and browser check (mock)
  done; user test (JAWS, one real web search) pending.
- **Requests between steps 27 and 28 done** (2026-12-02): aria-current
  fix on the Files page, "New conversation with this file", model list
  filters and sort.
- **Steps 30 and 31 added and placed before step 28** (user request,
  2026-12-19): model list pagination, then several providers.
- **Step 30 done** (model list pagination, tested by the user with JAWS;
  2026-12-19).
- **Step 31 implemented** (several providers, 2026-12-19): tests, browser
  check (mock), both real model lists and user test of the provider
  filter (JAWS) done; one real message to each provider pending.
  **Next**: step 28 (workspace links and saving; to detail with the user
  first).
- **Step 32 implemented** (export a conversation as Markdown,
  2026-12-19): tests and browser check (mock) done; user test pending.
  **Next**: still step 28.
- Step 17 done: provider compatibility options (Groq tested), README,
  LICENSE (AGPL-3.0-or-later).
- Steps 1–15 done: server skeleton, config loader, WebSocket ping/pong,
  mock stub server with real fixtures, i18n (en/fr) with language menu,
  HTML template helpers, JSON file storage, pagination helper, LLM client,
  job manager, page layout (landmarks, sidebar toggle, live region, CSS),
  WebSocket client with reconnection, subscriptions + hello/state,
  sending / answer / stop / errors / catch-up, Markdown rendering, message
  dates, stats and reasoning, message and conversation pagination,
  conversation rename / delete, models list and model choice, generation
  parameters (temperature, max tokens, reasoning effort), system prompts
  (choice, CRUD, snapshot + "modified" notice, example prompt),
  suggested-reply buttons, conversation totals and context size, tests
  (129 passing).

## Progress log

- 2026-11-27 — Planning: requirements discussed, decisions recorded in
  `CLAUDE.md`, plan written. No code yet.
- 2026-11-27 — Step 1 done. Express 5.3, ws 8.23, markdown-it 15.0.
  `server/config.js` exports `loadConfig({rootDir, configPath})` →
  `{config, getApiKey}` (key kept out of the frozen config object; `baseUrl`
  normalised with a trailing slash; `dataDir` resolved to an absolute path;
  unknown keys only warned). `apiKeyFile` may be `""`/`null` (no
  Authorization header, for the mock). WebSocket path is `/ws`; protocol
  replies `fail {error: invalid_json | unknown_type | internal_error}`.
  `ws` re-emits HTTP server errors, hence an empty `wss.on('error')`
  listener (port-in-use is reported by index.js). A local `config.json` was
  copied from the example (git-ignored). Deviation: `mock` npm script moved
  to step 2. Test command: `npm test` (`node --test "test/**/*.test.js"`).
- 2026-11-27 — Step 2 done. Real quota used: 1 chat request (plus 1
  request with an invalid model id to capture the error shape).
  - `tools/capture-fixtures.js models|chat [model]` captures real
    responses (key read via `server/config.js`, never saved). Full models
    list saved as `mock/fixtures/models-full.local.json` (git-ignored via
    `*.local.json`, 1.3 MB, 441 models); trimmed copy
    `mock/fixtures/models.json` (8 real models + synthetic
    `mock/image-only`, since no real model lacks text output).
  - Real findings (important for later steps):
    - chat: `response.model` differs from the requested model with
      `openrouter/free` (router); `message` has `reasoning` (string) and
      `reasoning_details` (array) to be re-sent as-is; `usage` has `cost`,
      `prompt_tokens_details.cached_tokens` / `cache_write_tokens`,
      `completion_tokens_details.reasoning_tokens`, `cost_details`.
    - error: `{"error": {"message", "code", "metadata"?}}`; the real body
      also had a `user_id` (stripped from the fixture). OpenRouter may also
      return an error inside an HTTP 200 body.
    - models: `pricing` values are strings in USD **per token**
      (`prompt`, `completion`, `input_cache_read`, `input_cache_write`,
      `internal_reasoning`, `image`, `audio`, … and `overrides` for long
      prompts); `architecture.input_modalities` / `output_modalities`;
      `supported_parameters`; `default_parameters` (temperature, top_p,
      frequency_penalty, often null); `top_provider.max_completion_tokens`;
      optional `reasoning` object `{mandatory, default_enabled,
      supported_efforts, default_effort}` (use it in step 13);
      `context_length`; top-level `total_count` and `links.next`.
  - Mock: `createMockServer()` exported for tests; when run directly:
    `--port --delay --slow --verbose`. Every request is logged with its
    parameters (to check what the app sends). Cache simulated per
    `session_id`/`user`; cost > 0 only for non-free model ids.
  - App side: `server/index.js` accepts `--config <file>`; committed
    `config.mock.json` (baseUrl → mock, no key, `dataDir: data-mock`,
    git-ignored). Scripts: `npm run mock`, `npm run start:mock`,
    `npm run dev:mock`.
- 2026-11-27 — Step 3 done.
  - `server/i18n.js`: `createI18n()` → `{supported, t(locale, key, params),
    clientStrings(locale), languages(), middleware}`. Supported languages
    = files in `locales/` (adding a language = adding a file; each file has
    a `language.name` key naming the language in itself). Missing keys
    fall back to English, then to the key (warning logged once).
    Middleware sets `req.locale` and `req.t()`, adds `Vary`.
  - Keys starting with `client.` are embedded (prefix removed) as JSON in
    `<script type="application/json" id="client-strings">` for `app.js`.
  - Language menu: form `POST /lang` (`lang`, `return`) → cookie `lang`
    (1 year, HttpOnly, SameSite=Lax) → `303` back to `return` (local paths
    only, see `safeReturnUrl`). Works without JavaScript. Currently in a
    `<footer>`; its final place is decided in step 6.
  - New structure: `server/app.js` (`createApp({config, i18n})`, used by
    tests), `server/routes.js`, `server/views/html.js` (tagged template
    `html` escaping interpolations, `raw()`, `jsonForScript()`),
    `server/views/layout.js` (minimal layout, completed in step 6).
  - Test `all locales have exactly the same keys as English` guards
    translations: every new string must be added to both files.
- 2026-11-27 — Step 4 done.
  - `server/storage/index.js` documents the interface and exports
    `createStorage(config)`, `StorageError`, `isValidId`;
    `server/storage/json-files.js` implements it (all methods async).
  - Conversation ids must be UUIDs (`isValidId`), which also prevents path
    traversal. `saveConversation` checks `title` (string) and `messages`
    (array) only; the caller sets `updatedAt` (date of the last message).
    `listConversations({page, perPage})` returns the `paginate()` result
    plus `items` (summaries `{id, title, createdAt, updatedAt}`), newest first.
  - Writes: temp file + rename (retried on Windows EPERM/EBUSY/EACCES),
    serialised per file; system prompt read-modify-write also serialised.
    Files pretty-printed (2 spaces) for readability.
  - System prompts `{id, name, content, createdAt, updatedAt}`, sorted by
    name (case-insensitive); `updatedAt` is what step 14 compares with
    the conversation snapshot.
  - Also implemented now: `getModelsCache()/saveModelsCache(data)` for step 12.
  - `server/pagination.js`: `paginate(total, requestedPage, perPage,
    defaultPage = 'first'|'last')` → `{page, pageCount, perPage, total,
    start, end}`; invalid page → default, out of range → clamped. Reuse
    it in step 10.
  - `server/index.js` initialises storage before listening (startup log
    shows data dir and conversation count); `createApp({config, storage})`.
  - Found literal BOM characters where `﻿` escapes were written (in
    4 files); fixed, and added `test/sources.test.js`, which fails on
    invisible special characters in sources.
- 2026-11-27 — Step 5 done. No real request used.
  - OpenRouter docs: `session_id` (body, max 256 chars; or `x-session-id`
    header) is the sticky routing key for prompt caching; with router models
    (`openrouter/free`, auto) it also pins the model for the conversation.
    We send the conversation UUID as `session_id`.
  - `server/llm.js`: `createLlmClient({config, getApiKey, fetchImpl?,
    timeoutMs?})` → `{complete(request, signal)}`; request =
    `{model, messages (stored format), systemPrompt, settings:
    {temperature, maxTokens, reasoningEffort}, sessionId, pricing?}`.
    Result: `{id, model, provider, message (raw choices[0].message),
    finishReason, usage (raw), cost, durationMs}`.
    Errors: `LlmError {kind: http | provider | network | timeout | aborted
    | invalid_response, message, status, details, durationMs}` (`toJSON()`
    for sending to the client; the key never appears in it).
  - Body: `config.extraBody` is the base, explicit request fields win;
    null settings are omitted (provider defaults); reasoning effort →
    `reasoning: {effort}`, merged with any `reasoning` from extraBody.
  - Stored → upstream: `m.raw ?? {role, content}` (`toUpstreamMessages`);
    blank system prompt omitted.
  - Helpers for display (steps 9, 15): `normalizeUsage(usage)` →
    `{promptTokens, completionTokens, totalTokens, cachedTokens,
    cacheWriteTokens, reasoningTokens, cost}` (nulls when unknown);
    `computeCost(usage, pricing)` (pricing = OpenRouter per-token strings).
  - `server/jobs.js`: `JobManager` (EventEmitter): `start(id, task(signal))`
    (throws `JobBusyError` if pending; returned promise resolves with the
    end payload, never rejects), `stop(id)`, `isPending(id)`,
    `startedAt(id)`, `stopAll()`; events `start {conversationId}` and
    `end {conversationId, status: done|error|stopped, result?, error?}`.
    A job aborted by `stop()` always ends as `stopped`. Jobs are generic:
    storing/removing messages belongs to the chat logic of step 8.
- 2026-11-27 — Step 6 done. No real request used.
  - `server/views/layout.js`: `layout(req, {title, body, sidebar, hasPrompt,
    i18n})`. DOM order: skip link, `<header>` (app name link + sidebar
    toggle), `<nav id="sidebar" aria-labelledby>` with H2 "Conversations",
    `<main id="main" tabindex="-1">` (H1 first, live region
    `#live-status` `role="status"` last), `<footer>` with the language
    menu (final place of the language menu). The nav H2 comes before the
    main H1 in the DOM (visual order = DOM order); to re-check in step 16.
    `<title>` = "title – ChatPlayground" (`page.title` key).
    Skip link: `#prompt` when the page has the prompt, otherwise `#main`.
  - `sidebar(req, {conversations, currentId})`: "New conversation" link +
    first page of conversation links, `aria-current="page"` on the current
    one. Steps 10–11 complete it (dates, options, pagination).
    `conversationTitle()` gives "Untitled conversation" for empty titles.
  - `server/views/pages.js`: `conversationBody` (H1
    `#conversation-title`, empty `#messages`, `#prompt-form` with
    labelled `#prompt` textarea and `#send-button`), `notFoundBody`,
    `errorBody`. The prompt form markup was added now (skip link target);
    `app.js` currently prevents submission and announces "not available
    yet" (`client.notImplemented`, remove in step 8).
  - Routes: `/`, `/c/:id` (404 page if unknown or invalid id), catch-all
    404 page, error handler → 500 page (details only in the server log).
  - `public/app.js` (plain script, `defer`, IIFE): `window.ChatPlayground
    = {t, announce}`; `announce()` clears the region then sets the text
    after 100 ms. Sidebar toggle rendered `hidden` and shown by JS (without
    JS the sidebar is always visible); state in localStorage
    `chatplayground.sidebarExpanded`; with no stored choice it starts
    collapsed below 48em, expanded otherwise. Collapsing sets `hidden` on
    the nav.
  - `public/styles.css`: flex column on narrow screens, grid with left
    sidebar from 48em; light/dark colours, visible focus, reduced motion.
  - Tests: `test/pages.test.js` (landmarks, H1, titles en/fr, skip link,
    escaping, 404s, static files); `test/helpers.js` (`tempStorage()`);
    `createApp` now needs a storage (the i18n HTTP tests create one).
  - Checked in the browser pane: keyboard toggle (focus stays on the
    button, state saved), 404 page, 375 px width without horizontal
    scroll, dark mode. `.claude/launch.json` added (`app-mock` config).
- 2026-11-27 — Step 7 done. No real request used.
  - `server/ws.js`: `setupWebSocket(httpServer, {config, storage, jobs})`
    → `{wss, publish(conversationId, msg), subscriberCount(id), close()}`.
    Protocol documented at the top of the file. A socket is subscribed to
    at most one conversation (the one of its page) via `hello
    {conversationId}` → `state {conversationId, pending, startedAt,
    messageCount, lastPage}`; `conversationId: null` = new conversation
    page (state with 0 messages, no subscription); unknown/invalid id →
    `fail not_found` and the socket is unsubscribed. Handlers may be async;
    lookup uses `Object.hasOwn` (no prototype names). Heartbeat: server
    ping every 30 s, sockets that did not answer are terminated. Max
    payload 1 MB.
  - `server/index.js` creates the `JobManager` and passes it to ws (job
    events are not published yet: step 8 defines the messages).
  - Pages: `<main data-conversation-id="…">` on chat pages (`""` for a new
    conversation; attribute absent on other pages, which open no
    WebSocket). `layout()` takes `conversationId`.
  - `public/app.js` `createConnection(conversationId)` →
    `{request(type, data), on(type, fn), isOpen()}`, exposed as
    `ChatPlayground.connection`. Requests get an id and a promise (30 s
    timeout; errors have `code` = server fail error, `timeout` or
    `disconnected`; pending requests are rejected on disconnect). Pushed
    messages dispatched with `on(type)`. Events: `state` (after each
    hello, with `reconnected: true` after a loss — step 8 uses it to catch
    up), `helloFailed {code, reconnected}`, `connectionLost`. Backoff 1 s
    doubling to 30 s, reset on success, on `online` and when the tab
    becomes visible. "Connection lost" is announced once per loss (also if
    the first attempt fails), "Connection restored" on reopen. `pagehide`
    closes quietly (no announcement, keeps bfcache), `pageshow` (persisted)
    reconnects.
  - Tests: `test/ws.test.js` (ping, protocol errors, hello/state incl.
    pending job, two tabs subscribed, switching, unsubscribe on failed hello
    and on close).
  - Checked in the browser pane: server stopped → "Connexion perdue…"
    announced once despite retries; server restarted → reconnected,
    "Connexion rétablie", `state` with `reconnected: true`.
- 2026-11-27 — Step 8 done. Real quota used: 1 chat request (answered by
  `nvidia/nemotron-3-ultra-550b-a55b:free` via provider Nvidia, 3.3 s,
  cost 0, 171 reasoning tokens; stored `raw` has `reasoning` and
  `reasoning_details`).
  - `server/chat.js`: `createChat({config, storage, jobs, llm, notify})`
    → `{send, stop, messagesFrom, loadForDisplay, shutdown}`. One chat
    instance is created in `index.js` and shared by the routes and
    `ws.js` (`notify` = `ws.publish`, which accepts `(ctx) => message`
    so fragments are rendered in each socket's language; the socket locale
    is detected from the upgrade request like pages). Operations on one
    conversation are serialised by a per-conversation lock.
  - send: new conversation = UUID, title `makeTitle(text, titleWords)`
    (max 80 chars, "…" when cut), settings = defaults + last settings
    (step 13 saves them), `systemPrompt: null` (step 14). User message
    stored, then job started; answer stored as `{role, date, raw, model,
    provider, systemPromptName, usage, cost, finishReason, durationMs}`.
    Stop/error: the user message is removed only if it is still the last
    one; `updatedAt` goes back to the previous message date. A new
    conversation whose first request fails stays (empty, with its title).
  - Interrupted requests (server killed during a request): a conversation
    ending with a user message while no job is pending is repaired on
    display (`loadForDisplay`, used by the page route and `hello`): the
    message is removed and, on a page load, its text is put back in the
    textarea. Clean shutdown (SIGINT/SIGTERM/SIGBREAK) stops all jobs first
    (`chat.shutdown()`), which removes the messages like stop.
  - WebSocket protocol extended (documented at the top of `ws.js`):
    `send` → `accepted`, `stop` → `stopping`, `messages {from}` →
    `messages`; pushes `userMessage` (other tabs), `answer`, `stopped`,
    `error`. Text limit 200 000 chars (`too_long`).
  - `server/views/messages.js`: `renderMessage(ctx, message, index)`
    (`<div class="message message-user|assistant" id="message-N"
    data-index>`, H2 `#message-N-heading` `tabindex="-1"`, content in
    `.message-text`, plain text with `white-space: pre-wrap` for now),
    `renderError(ctx, error)` (H2 "Error", localised summary by kind,
    provider message, `<details>` with the technical details),
    `pageOfIndex`, `messageText`.
  - Page: `#messages` carries `data-page / data-page-count / data-per-page /
    data-message-count`; the route shows `?page=N` (default: last page;
    links come in step 10). `#waiting-notice`, `#new-messages-notice`,
    send/stop buttons rendered in the waiting state when a job is pending;
    textarea described by a help text "Ctrl+Enter sends the message".
    `focusOnAnswer` reaches `app.js` through
    `<script type="application/json" id="client-config">` (layout option
    `clientConfig`).
  - `public/app.js` `setupChat()`: Ctrl+Enter / send button; waiting
    state moves focus send ↔ stop only if it was on the button being
    hidden; a message not on the displayed page shows a link "New messages
    on page N" instead (also the focus target for the answer); errors are
    appended and removed at the next send; restored text never overwrites a
    draft. First message: `history.replaceState`, H1, `document.title`,
    sidebar item added with `aria-current`, language form return URL.
    Catch-up on `state`: more messages → `messages` request and insert;
    fewer → remove them and restore the text; was waiting and now idle with
    no answer → "The request was interrupted". `announce()` joins texts
    announced within the 100 ms before the region is written.
  - Tests: `test/chat.test.js` (end to end with the mock: first message,
    language of fragments, re-sent raw assistant message, stop with two
    tabs, waiting page, busy, errors 429/500/timeout, invalid sends,
    catch-up request, shutdown, crash repair).
  - Checked in the browser pane with the mock: send (focus send → stop →
    answer heading), Ctrl+Enter keeps focus in the textarea, stop (text
    restored, focus back on send), #error429 block, navigation away and
    back during #slow (waiting state, answer arrives and is focused),
    server killed during #slow (after restart: "Connection restored. The
    request was interrupted…", text restored). Not checked by hand: catch-up
    of an answer that arrived during a pure network loss (covered by the
    `messages` test only). `.claude/launch.json` gained a `mock` config
    (`--slow 8000`).
- 2026-11-27 — Step 9 done. No real request used.
  - `server/markdown.js`: one markdown-it instance (`html: false`,
    `linkify: true`, no typographer); headings shifted +2 capped at H6
    (`shiftHeadingTag`); links get `rel="noopener noreferrer"` and open in
    the same tab (no `target`). `renderMarkdown(text)` returns a string to
    wrap with `raw()`.
  - `server/views/messages.js`: message = H2, then the date on its own line
    (`<p class="message-date"><time datetime>`, `Intl` medium date + short
    time in the page language, server time zone), then for assistants the
    collapsed reasoning `<details class="reasoning">` (Markdown; from
    `raw.reasoning`, else the texts/summaries of `raw.reasoning_details`),
    the Markdown content (`.message-content.markdown`) and
    `<div class="message-stats">` with one `<p>` per available value: model
    (+ provider), system prompt name, tokens (in, out, cached, written to
    cache, reasoning; zero cache/reasoning counts omitted), cost (USD, 3
    significant digits), duration. User messages stay plain text
    (`.message-text`, pre-wrap; `app.js` reads it back to restore the
    textarea).
  - Grouping: `isContinued(messages, index, perPage)`; a continued message
    has no H2, class `message-continued` and `tabindex="-1"` (it is the
    focus target instead of the heading); a group never spans two pages.
    Rendering now goes through `renderMessageAt(ctx, allMessages, index,
    displayOptions(config))` everywhere (page, `accepted`/`userMessage`,
    `answer`, `messages`); `chat.messagesFrom()` also returns `all`.
    `displayOptions(config)` = `{showReasoning, perPage}`.
  - Tables are left with their default display (no `display: block`, which
    drops table semantics in some browsers).
  - Tests: `test/messages.test.js` (heading shift, escaping of raw HTML,
    dangerous links, rel, stats en/fr, reasoning, grouping).
  - Checked in the browser pane with the mock (`#reasoning`): live fragment
    and reloaded page identical (date, reasoning collapsed, stats).
- 2026-11-27 — Step 10 done. No real request used.
  - `server/views/pagination.js`: `buildUrl(path, params)` (null params
    omitted) and `renderPagination(ctx, p, {label, hrefFor, className})`:
    `<nav class="pagination" aria-label>` with "Page X of Y" then a list
    First / Previous / Next / Last; links leading to the current page are
    `<span class="pagination-current">`; nothing rendered for one page.
  - Messages: nav above and below the messages (labels "Message pages,
    top/bottom"), inside always-present containers `#pagination-top` /
    `#pagination-bottom` (`messagePagination()` in `pages.js`). Links are
    `/c/<id>?page=N`, plus `cpage` when the list is not on its first page.
  - Conversations: `?cpage=N` on any page; the sidebar `<nav>` carries
    `data-page` / `data-per-page` and ends with a nested pagination nav
    ("Conversation list pages") whose links stay on the current page (and
    keep an explicit `?page`). Sidebar links (conversations, "New
    conversation") keep `cpage` when > 1.
  - WebSocket: new request `pagination {conversationId, page, cpage}` →
    `{pageCount, top, bottom}`. `app.js` `setMessageCount()` requests it
    when the number of pages changes (answer, stop, error, catch-up) and
    replaces the containers, unless the focus is inside one. A first
    message adds the sidebar item only on list page 1 and trims the list to
    `data-per-page` (the list pagination itself updates on the next load).
  - Tests: `test/pagination.test.js` (component, `buildUrl`, routes with 3
    messages / 2 conversations per page, links keeping page/cpage),
    `pagination` request in `test/ws.test.js`.
  - Checked in the browser pane (4 messages / 2 conversations per page):
    the nav appears live when the answer opens page 2 ("Nouveaux messages
    en page 2" focused), sidebar page 2 links keep `cpage`.
- 2026-11-27 — Steps 9–10 revised after user feedback. No real request used.
  - User messages rendered as Markdown (`renderMarkdown(text, {breaks:
    true})`: a typed line break stays one). The Markdown source is kept in
    `data-source` on `.message` (copy, and text restored by `app.js` on
    catch-up removal; `.message-text` and `.message-date` are gone).
  - H2 = `message.heading` "{n}. {role}, {date}" (`messageHeading()`).
    A continued message (no heading) shows its date inside its details.
  - `<details class="message-details">` after the content, summary
    "Details of message N": Copy button (`.copy-button`, shown only when
    `app.js` adds the `js` class to `<html>`; Clipboard API with an
    `execCommand('copy')` fallback; announces "Copied to the clipboard" /
    "Could not copy"; focus stays on the button), then for assistants
    `<p class="message-info">` model (+ provider) and system prompt, and
    `<ul class="message-stats">` tokens / cost / duration.
    `statsLines()` replaced by `messageStats()` → `{info, list}`.
  - `detectFormatLocale(locale, acceptLanguage)` in `i18n.js`:
    `req.formatLocale` and `socket.ctx.formatLocale`, used for dates,
    numbers and costs. Date format: 2-digit day/month, year, hour:minute.
  - Sidebar: `sidebarItem(ctx, summary, {current, cpage})` in `layout.js`
    renders `<a><span class="conversation-title">title</span><span
    class="visually-hidden">, </span><time class="conversation-date">`.
    The `accepted` reply carries `sidebarItem` (html) for a new
    conversation, inserted by `app.js`. The date of an item is not updated
    live when an answer arrives (next page load).
  - Checked in the browser pane: headings "1. Votre message, 27/11/2026
    17:12" (the pane sends plain `fr`), user Markdown with line break, copy
    by a real click (a script-triggered click is refused by the clipboard),
    stats list, sidebar date, stop restoring a multi-line text.
  - Relative dates (user request): `formatDate(ctx, iso)` uses `ctx.now`
    (tests) or the current time, server time zone: `date.today` /
    `date.yesterday` / `date.weekday` (2 to 6 calendar days back), full
    date otherwise (7 days back, older, future). Lower case texts (after a
    comma in headings); the sidebar capitalises them with
    `.conversation-date::first-letter`. A page left open across midnight
    keeps its texts until reloaded. Note: titles keep the raw Markdown of
    the first message (e.g. `**test**`); could be stripped later.
  - Suggested-reply buttons agreed with the user: added to step 14.

- 2026-11-27 — Step 11 done. No real request used.
  - `chat.rename(id, title)` (whitespace collapsed, 1–200 chars, errors
    `empty_title` / `too_long` / `not_found`; `updatedAt` kept, so the list
    order does not change) and `chat.remove(id)` (stops a pending job
    first; the stopped job then finds no conversation and does nothing).
    Both run under the conversation lock and push `renamed {title,
    documentTitle, optionsLabel}` / `deleted` to the subscribers.
  - Routes: `POST /c/:id/rename` and `POST /c/:id/delete` (urlencoded
    forms). With `Accept: application/json` (app.js) → `{ok: true, ...}`
    or `{error}` 400/404; plain form → 303 to the `return` field
    (`safeReturnUrl`; after a delete, `returnAfterDelete()` never goes back
    to a page of the deleted conversation). Without JavaScript: `GET
    /c/:id/rename?return=` = rename page (form; after an error it is shown
    again with status 400, the typed value, `aria-invalid` and the error
    text) and `GET /c/:id/delete?return=` = confirmation page.
  - Sidebar item (`sidebarItem(ctx, c, {current, cpage, returnUrl})`):
    `<li class="conversation-item" data-conversation-id data-title>`, link
    `.conversation-link`, then `<details class="conversation-options">`
    with summary "Options for “title”" (`conversationOptionsLabel()`) and
    a list `ul.conversation-actions` of three links (user request, for
    consistency): Open, Rename (`.rename-link` → rename page), Delete
    (`.delete-link` → confirmation page), with `?return=` the current page.
    "New conversation" link has class `new-conversation`. `#sidebar-empty`
    is always rendered (hidden when the list has items). `optionDialogs()`
    (in `layout()` on pages with a sidebar): `<dialog id="rename-dialog">`
    (field `#rename-dialog-title` with `autofocus`, error
    `#rename-dialog-error` `role="alert"`, Rename / Cancel) and
    `<dialog id="delete-dialog">` (Cancel has `autofocus`).
  - `app.js` `setupConversationOptions()`: a plain click on Rename/Delete
    opens the modal dialog (a modified click, e.g. new tab, follows the
    link); requests with fetch (`postJson(url)`). Rename dialog: title
    selected; errors (empty, too long…) shown in the dialog, since the
    live region is inert behind a modal dialog; success → dialog closed,
    focus back on the Rename link, "Conversation renamed" announced,
    summary label, H1 and `document.title` updated. Escape/Cancel → focus
    back on the link that opened the dialog. Delete confirmed → item
    removed, focus on the next item's link (else previous, else
    "New conversation"), "Conversation “x” deleted" announced; for the
    current conversation: announcement stored in sessionStorage
    (`chatplayground.flash`), navigation to `/` (keeps `cpage`), announced
    500 ms after the new page loads. Pushes from other tabs update texts
    quietly; a deleted current conversation announces "This conversation
    has been deleted". Dialog choices are taken from the form `submit`
    (`event.submitter`), the Cancel button and the `cancel` event, not
    from `close`, which Chrome dispatches late or not at all in a hidden
    page.
  - Tests: `test/conversations.test.js` (markup and unique ids, rename
    JSON/redirect/errors, rename page, confirmation page, delete JSON/redirect, delete
    with a pending `#slow` job). Existing tests adapted to the new classes.
  - Checked in the browser pane with the mock, by keyboard: rename dialog
    of the current conversation (empty title error, Escape, Cancel,
    success), delete dialog (Escape, Cancel, confirm) of another one,
    delete of the current one (lands on `/`, announcement; checked with the
    first version, same code path).
    Without JavaScript only covered by the HTTP tests.

- 2026-11-27 — Step 11 revised after user feedback. No real request used.
  - Language menu moved from the footer to the end of the `<header>`
    (just before the sidebar; stays reachable when the sidebar is
    collapsed) and rebuilt like the conversation options:
    `languageMenu()` = `<details class="language-menu">`, summary
    "Language: Français" (`language.summary`), list of languages; others
    are links `GET /lang/<code>?return=<page>` (replaces `POST /lang`;
    cookie + 303, `no-store`), the current one plain text. `<footer>`
    removed (it only held the menu); grid rows `banner` / `sidebar main`.
    `app.js` updates the links' `return` when the first message changes
    the URL. Keys `language.label` / `language.submit` removed.
  - Fix: the option dialogs were rendered between the sidebar and
    `<main>`, which broke `.sidebar[hidden] + main` (a collapsed sidebar
    did not give its width back); they now come after `<main>`, and a
    test checks it.
  - Checked in the browser pane: menu by keyboard, switch to English and
    back on a conversation page (same URL), collapsed sidebar → main full
    width.

- 2026-11-27 — Step 12 done. No real request used (models fetched from
  the mock only).
  - `server/models.js`: `pricePerMillion()` (string USD/token → number per
    million, `toPrecision(12)` against float noise; negative "-1" router
    prices → null), `normalizeModel()` → `{id, name, description,
    inputModalities, outputModalities, tools, pricing {input, output,
    cacheRead, cacheWrite}, variablePricing, contextLength,
    maxCompletionTokens, supportedParameters, defaultParameters,
    reasoning}` (step 13 uses the last three), `normalizeModels()` (text
    output only, sorted by name, case-insensitive, numeric).
    `createModels({config, storage, getApiKey, fetchImpl, now})` →
    `{nameOf(id) (sync, from memory, id if unknown), list(), get(id),
    refresh()}`: memory → storage cache `{fetchedAt, data (raw)}` → fetch
    (`extraHeaders` + key, 30 s timeout); stale after `modelsRefreshHours`;
    a failed fetch keeps the old cache and retries after 5 minutes; no
    list at all → `[]`. Concurrent loads share one promise. `index.js`
    creates it and loads it in the background at startup (pages never wait
    for the network: they use `nameOf`).
  - `chat.updateSettings(conversationId|null, patch, extra)` (under the
    lock; also saved as last settings; `null` = settings of the next new
    conversation; push `settings {conversationId, settings, ...extra}`)
    and `chat.newConversationSettings()`. Step 13 should reuse them.
  - Routes: `GET /c/:id/model` and `GET /model` (new conversation) = model
    page without JavaScript (H1, one H2 per model); `?fragment=1` returns
    only the list (H3) for the dialog. `POST` same URLs `{model}`: only a
    listed model or `config.defaultModel`; JSON `{ok, model, modelName}` /
    `{error: unknown_model | not_found}` or 303 to `return`.
  - `server/views/models.js`: `modelList()` (one form; each model =
    `div.model-item[data-search]` with a heading holding
    `<button name="model" value=id>`, "(current model)" after it, then a
    `ul.model-details`: id, input, output, tools, prices per million
    tokens / free / variable, context, max output, parameters),
    `modelLine()` (near the prompt, inside the prompt form after the
    buttons: "Model: <strong>name</strong>" + link "Change model"),
    `modelPageBody()`, `modelDialog()` (in `layout()` when the page has
    the prompt: H2, filter `input[type=search]`, `#model-count`
    `role="status"`, Cancel, list container).
  - `app.js` `setupModelChoice()`: plain click on the link → dialog, list
    fetched each time it opens ("Loading…" in the count), focus in the
    filter; filter on name + id, count written 400 ms after typing stops;
    Enter in the filter does nothing; selecting → POST, name updated,
    dialog closed, focus back on the link, "Model selected: X" announced
    (page live region, after closing); errors in the dialog status;
    Escape/Cancel → focus back on the link. `settings` pushes update the
    name in other tabs; the first message updates the link to the new
    conversation.
  - Tests: `test/models.test.js` (normalisation with the mock fixture and,
    when present, the real `models-full.local.json`; cache, restart,
    stale refresh, fetch failure; page, fragment, selection, push, new
    conversation inherits the model). The landmark test counts live
    regions outside dialogs only.
  - Checked in the browser pane with the mock, by keyboard: link → dialog
    (focus in the filter, "8 modèles"), "gem" → "2 modèles", selection
    (focus back on the link, announcement, current marker on reopening),
    Escape; next message sent with the chosen model (mock log).

- 2026-11-27 — Step 12 revised after user feedback. No real request used.
  - Near the prompt, a single link "Model: <name>" (`#change-model-link`,
    name in `#current-model-name`) instead of a text + "Change model".
  - Modal dialogs have an H1 title (the page behind is inert), so the
    models are H2 in the dialog as in the page; the rename and delete
    dialogs got H1 titles too. The landmark test now checks one H1
    outside dialogs and one H1 (no H2 title) per dialog.
  - Details: "Input capabilities: text, image" and "Output capabilities:
    text, tool calls" replace the input / output / tools lines. Each model
    shows its description (Markdown from /models, rendered like messages;
    OpenRouter truncates it with "...") and links when present: "Provider
    details (JSON)" (`links.details`, resolved against `baseUrl`, http(s)
    only) and "Hugging Face page" (`hugging_face_id`). `normalizeModel`
    gained `detailsUrl` and `huggingFaceUrl` (`normalizeModels(response,
    {baseUrl})`).
  - Number format: a web page cannot read the OS regional settings, and
    CLDR fr-CH (1'050'000,5) differs from Windows fr-CH. New config option
    `numberLocale` (null = format locale from the browser; e.g. "de-CH" →
    1'050'000.5), validated with `Intl.getCanonicalLocales`, set on
    `req.numberLocale` / socket ctx; `numberLocale(ctx)` and
    `formatNumber(ctx, n)` exported from `views/messages.js` are used for
    every number and cost (dates unchanged).
  - Checked in the browser pane with the mock: link name, dialog headings
    H1/H2, capabilities, description, details link, Escape back on the
    link.
- 2026-11-27 — Step 13 done. No real request used (mock only).
  - `server/parameters.js`: `availableParameters(model)` → `{temperature,
    maxTokens, reasoning: null | {efforts, defaultEffort},
    defaultTemperature, maxOutput}`. A parameter is offered when the
    model's `supported_parameters` has it (`temperature`; `max_tokens` or
    `max_completion_tokens`; `reasoning` or `reasoning_effort`). Unknown
    model (or empty list): temperature and max tokens offered, reasoning
    not. Efforts = `reasoning.supported_efforts` (else none, minimal, low,
    medium, high, xhigh), sorted low → high, without "none" when
    `reasoning.mandatory`. `effectiveSettings(settings, model)` nulls what
    the model does not accept: `chat.send()` uses it (`createChat` got a
    `models` dependency, `models.peek(id)` = sync lookup in memory), so a
    stored value is kept but not sent after switching models.
    `parseParametersForm(body, model)` → `{patch, errors, values}`: only
    offered fields are read (others unchanged); empty = null; temperature
    0–2, comma or dot; max tokens whole number (spaces, apostrophes, narrow
    no-break space accepted as separators), 1 … model max output (else
    10 000 000).
  - `server/views/parameters.js`: `parametersSummary()` ("provider
    defaults" or "temperature 0.7, max tokens 2,000, reasoning high", from
    the effective settings), `parametersLine()` (link
    `#parameters-link` "Parameters: <span id=current-parameters>…" under
    the model link), `parametersForm()` (text fields with `inputmode`,
    help with the model default or a suggestion, error before the help in
    `aria-describedby` + `aria-invalid`; reasoning = fieldset of radios,
    first "Provider default (medium)"; "Not accepted by this model (not
    sent): …"; page variant: error summary + link back; dialog variant:
    Cancel button), `parametersDialog()` (H1, `#parameters-status`
    `role="alert"`, content container).
  - Routes `GET/POST /c/:id/parameters` and `/parameters` (new
    conversation), same pattern as the model choice (`?fragment=1`; JSON
    `{ok, settings, summary}` or `{error: "invalid", fields, html}`; 303 or
    page again with errors, 400). `chat.updateSettings()` `extra` may be a
    function `(ctx, settings)` (per socket language); model selection and
    parameter saving both push `parametersSummary`, and the model POST
    returns it.
  - `app.js` `setupParameters()`: fragment fetched each time the dialog
    opens (offered parameters depend on the model), focus on the first
    field; invalid values → form replaced, focus on the first invalid
    field; saved → dialog closed, summary updated, focus back on the link,
    "Parameters saved" announced. The first message updates the link URL.
  - Tests: `test/parameters.test.js` (10 tests).
  - Checked in the browser pane with the mock, by keyboard: dialog focus
    in Temperature, "3" rejected (focus back on the field, error in its
    description), "0,5" / "1 000" / effort "high" saved, Escape back on the
    link; mock log: `temperature 0.5, max_tokens 1000, reasoning
    {effort: high}`; switching to GPT-6.2 Astra Pro removes temperature
    from the summary and the form.
- 2026-11-28 — Step 14 done. No real request used (mock only).
  - `server/system-prompts.js`: `parseSystemPromptForm()` (name required,
    100 chars max, unique case-insensitively; content required, 100 000
    chars max; CRLF → LF), `snapshotOf()` ({id, name, content,
    updatedAt}), `isModified(snapshot, original)` (original updated later
    with a different name or content; a deleted original is not
    "modified", the copy is kept), `EXAMPLE_SYSTEM_PROMPTS` ("Suggested
    replies (example)", explains the ```buttons syntax to the model).
  - Storage: `seedSystemPrompts(list)` writes the examples only when
    `system-prompts.json` does not exist (called by index.js at startup;
    deleting every prompt does not bring them back).
  - Chat: `setSystemPrompt(conversationId|null, promptId|null)` and
    `applySystemPromptUpdate(conversationId)` (ChatError
    `unknown_prompt`); both push `systemPrompt {conversationId}` and
    pages re-fetch the line. Last settings now hold `systemPromptId`
    (the prompt in effect): a new conversation copies that prompt (none if
    it was deleted); conversation `settings` never contain it.
  - Views `server/views/system-prompts.js`: `systemPromptArea()` (link
    `#system-prompt-link` "System prompt: name|none" + notice form
    `#system-prompt-notice` "Apply the new version"), `systemPromptList()`
    (link "Create a system prompt", then one H2 per choice with a select
    button: "No system prompt" first, each prompt with a collapsed
    "Content of «name»" and links Edit / Delete whose accessible name
    includes the prompt name), `systemPromptForm()` and
    `systemPromptDeleteForm()` (H2 in the dialog with a "back to the
    list" Cancel button, H1 on their own page), `systemPromptDialog()`.
  - Deviation: the lines near the prompt (model, parameters, system
    prompt) moved out of `#prompt-form` into `#prompt-options` (the
    notice is a form; forms cannot be nested).
  - Routes: `GET/POST /system-prompt` and `/c/:id/system-prompt`
    (`?fragment=1` list, `?fragment=line` the line), `POST
    /c/:id/system-prompt/apply`, `GET/POST /system-prompts/new`,
    `/system-prompts/:pid/edit`, `/system-prompts/:pid/delete` (pages,
    `?fragment=1`, 303 to `return` or JSON).
  - `app.js` `setupSystemPrompts()`: the dialog shows the list (focus
    on the current choice), create / edit / delete forms load into the same
    dialog (focus on the name field, or on Cancel for delete; invalid →
    focus on the first invalid field; Cancel → back to the list, focus on
    that prompt); results in the dialog status (`role="status"`).
    Choosing closes the dialog, announces "System prompt: X"; after any
    change the line is re-fetched and the focus kept on the link.
  - Suggested replies: markdown-it fence rule (`renderMarkdown(text,
    {replies})`, assistant messages only): visible label "Suggested
    replies" + `role="group"` (aria-labelledby) of buttons; with "Label |
    text" the button reads "Label – sends «text»". The code block is
    rendered next to it; CSS shows the buttons only with the `js` class.
    A click sends `data-send` through `submit(override)` (same busy
    rules; a draft in the textarea is kept). Mock: `#buttons` keyword;
    its log line shows the start of the system message.
  - Tests: `test/system-prompts.test.js` (10 tests).
  - Checked in the browser pane with the mock (French UI): create in the
    dialog, select (focus back on the link, announcement), first message
    sent with `system="Talk like a pirate."`, `#buttons` answer with 4
    buttons, "More details" sent its text and the answer got the focus;
    edit → notice after closing → apply (notice gone, focus on the link);
    duplicate name error (focus on the field, error in its description);
    delete (focus on Cancel first, then "No system prompt"); the
    conversation kept its copy.
- 2026-11-28 — Step 15 done. No real request used (mock only).
  - `server/totals.js`: `conversationTotals(messages, {contextLength})` →
    `{answers, promptTokens, completionTokens, cachedTokens,
    cacheWriteTokens, reasoningTokens (null when no answer reported it),
    cost (sum of known costs, `message.cost` else `usage.cost`),
    costUnknown, models [{model, count}] (first use order), context
    {tokens, limit, ratio} | null}`. Context = prompt + completion tokens
    of the last answer reporting usage (else `total_tokens`).
    `contextLengthFor(conversation, models)`: selected model's
    `contextLength` (what the next request uses), else the model of the
    last answer (e.g. the one chosen by a router).
  - `server/views/totals.js`: `totalsBlock()` at the end of
    `#prompt-options` (`conversationBody({totals})`):
    `<div id="conversation-totals">` (hidden without answers) holding a
    collapsed `<details>`, summary "Totals: <span id=totals-summary>3
    answers, $0.0035, context 26 %</span>", content `#totals-content` =
    list: answers, tokens (same wording as message stats), cost (unknown /
    "at least … (some costs unknown)"), "Context of the last request: N
    tokens of L (P %)" (or "context length unknown"), "Models used:"
    nested list "model (N answers)". Percent: whole number from 10 %, else
    2 significant digits (0.026 %).
  - WebSocket request `totals {conversationId}` → `{summary, html, empty}`
    (`setupWebSocket` got a `models` dependency). `app.js`
    `refreshTotals()` after an answer, a catch-up with an answer, and a
    `settings` push (model change changes the limit); only the summary
    text and the content are replaced (details open state kept; content
    not replaced while it holds the focus).
  - Tests: `test/totals.test.js` (8 tests: sums, unknown values, context
    length choice, en/fr/numberLocale texts, block markup and escaping,
    pages, ws request, end to end with the mock agreeing with stored
    usage and the reloaded page).
  - Checked in the browser pane with the mock (French UI): totals appear
    after the first answer, updated after the second one with the details
    open, identical on reload, context percentage changes when switching to
    a model with a smaller context (Pixtral 128 000).
- 2026-11-28 — Step 16 skipped (user decision): no full manual screen
  reader campaign before the first GitHub release; accessibility issues
  are fixed one by one when the user notices them. The automated checks
  are kept as an on-demand procedure ("On-demand accessibility checks",
  after step 17), not run now.
- 2026-11-28 — Step 17, first part (compatibility): config options
  `sessionIdField`, `assistantMessages` (`raw`/`standard`),
  `maxTokensField`; `tools/capture-fixtures.js` takes `--config` and
  `--prefix`, builds bodies with `buildRequestBody` and has a `followup`
  command (second turn re-sending the captured assistant message); real
  Groq test (results in the step section); Groq `/models` fields
  normalised; cost computed from model prices when `usage.cost` is
  missing (was never wired); mock keywords `#strict` (Groq-like 400 on
  non-standard properties, also `--strict`) and `#nocost`; `.gitignore`
  `data-*/`. One flaky run of "first message creates the conversation…"
  (chat.test.js, timing), passed on 4 reruns. Next: README + LICENSE.
- 2026-11-28 — Step 17, README: written in English (features,
  accessibility, install, mock, options table, compatibility incl. the
  tested Groq settings, development). Verified on a fresh clone in a
  temporary folder: `npm install`, mock + `start:mock` serve the page
  (HTTP 200, 8 models), `npm start` without config.json gives the
  "copy config.example.json" message, `npm test` 136/136.
- 2026-11-28 — Step 17 done: LICENSE = AGPL-3.0-or-later (user choice
  after comparing MIT / GPL / AGPL for a hosted paid derivative), text
  downloaded from gnu.org; copyright "QuentinC" (git user name);
  package.json `license`, `homepage`, `repository`, `bugs`; README uses
  the GitHub URL https://github.com/qtnc/ChatPlayground.
- 2026-11-28 — Planning: steps 18 (code blocks), 19 (branch a
  conversation), 20 (file attachments, any kind, 5 MB configurable)
  added at the user's request; "File upload" removed from "Later".
- 2026-11-28 — Step 18 done: `renderMarkdown` option `code` (label /
  copy label / copy text, built by `codeOptions(ctx)` in messages.js)
  wraps fenced and indented blocks in `.code-block` with a header
  "Code <lang>" + copy button (visible "Copy", aria-label "Copy <lang>
  code"); used for message content and reasoning, not model descriptions.
  app.js copies the `<code>` text without its final line break and
  announces `client.codeCopied`. Checked in the browser pane with the
  mock (user message with fenced + indented code; copied texts exact).
  Tests 138/138. Pitfall hit again: `\s` lost through a shell heredoc
  in `codeLanguage` (caught by the tests).
- 2026-11-28 — Step 19 done: `chat.branch(id, index, titleOf)` (deep
  copy of messages 0..index, settings, system prompt snapshot; new UUID;
  updatedAt = now), route `POST /c/:id/branch` (field `index`; JSON
  `{ok, url, title}` or 303 redirect; 400 bad index, 404 unknown
  conversation). The form sits in "Details of message N" next to the
  copy button (`.message-actions` is now a `<div>`, a form cannot sit in
  a `<p>`); message rendering takes `conversationId` in its options
  (all callers pass it). app.js posts with fetch, sets the flash "Branch
  created: «title»" and goes to the branch; failure announced. Branching
  from a user message: the existing repair puts its text back in the
  textarea (a branch from message 1 is then empty). Branching a branch
  gives "title (branch) (branch)": accepted, can be renamed. Note: the
  `app-mock` launch configuration runs `start:mock` (no watch): restart
  it after server changes. Tests 142/142; checked in the browser pane.
- 2026-11-28 — Adjustment (user request, before step 20): when a sent
  message belongs to another page than the displayed one (it opens a new
  page, or an older page is displayed), app.js goes to that page at once
  instead of showing the "New messages on page N" link; the request goes
  on (pending state rendered by the server). Flash "Message sent…"; the
  focus goes back to the prompt or the stop button if one of them had it,
  else to the message heading (sessionStorage key
  `chatplayground.focus`). No #fragment in the URL: Chrome moves the
  focus to a focusable fragment target. Answers never change page (with
  an even messagesPerPage they always land on the page of their
  question; otherwise the notice link is still shown). Checked in the
  browser pane with the mock (21st message, and sending from page 1).
- 2026-11-28 — Step 20 done (file attachments), with the mock only:
  - `server/attachments.js`: kind detection (`detectKind`: type, else
    extension, else UTF-8 sniffing; text/* not UTF-8 decoded as
    Windows-1252; SVG is text), name cleaning, content parts
    (`attachmentPart`, text files fenced with a fence longer than any
    backtick run), `unsupportedKinds` (input modalities; empty = all
    accepted), display texts (`formatSize`, `kindText`,
    `clientAttachment` = meta + kindText + sizeText for the client).
  - Storage: `attachments/pending/<id>.{json,data}` and
    `attachments/<conversation>/<id>.{json,data}`; claim (send), release
    (stop / error / interrupted: back to pending, mtime touched), copy
    (branch), delete (with the conversation, called by `chat.remove`),
    `cleanAttachments` at startup (pending older than a day, folders of
    unknown conversations).
  - Routes: `POST /attachments` (raw body, `X-File-Name` URI-encoded,
    413 `{error: too_large, maxSize}`, 400 `{error: empty}`),
    `DELETE /attachments/:id` (pending only), `GET
    /attachments/:cid/:id` (png/jpeg/gif/webp inline, everything else
    `attachment`; nosniff, CSP sandbox).
  - chat.send takes `attachments` (ids); text may be empty with files
    (title from the file names); refusals `too_many_attachments`,
    `attachment_not_found`, `unsupported_attachment` (server check of
    the modalities too). Files are read in the job (`loadFiles`) and
    passed to `buildRequestBody` as `files` (Map id -> Buffer); a
    missing file becomes a text part "[Attachment unavailable: name]".
  - stopped / error pushes carry `attachments`; the page of an
    interrupted request lists them again (`data-initial`); user messages
    carry `data-attachments` (restore after a catch-up).
  - Model choice JSON and `settings` push carry `inputModalities`
    (client re-checks the list).
  - Client: `createAttachments()` in app.js (upload on selection, in
    parallel, list kept in selection order; Remove focuses the next /
    previous Remove button, else the file field). A suggested reply is
    sent without the attached files.
  - Mock: `#attachments` lists the received parts; samples
    `mock/fixtures/sample.{txt,png,pdf,wav}` (`.gitattributes`: binary);
    the fixture model `google/gemini-4-neon` already has every modality.
  - Tests: `test/attachments.test.js` (13 tests), models test updated.
    155/155.
  - Checked in the browser pane (French UI) with launch configurations
    `mock-alt` (3011) + `app-mock-alt` (3010, `config.mock-alt.local.json`,
    data in `data-mock-alt/`) because another session used 3000/3001:
    files added through a script (DataTransfer, the native file dialog
    cannot be driven), too big file refused, PDF marked "not accepted"
    with the default model, sending refused, Remove + focus, sending,
    answer listing the parts, thumbnail, model change by push unmarking,
    stop restoring text and files, resend, PDF download headers.
  - Real request (user agreed, 2 requests): `sample.png` (32x32) with
    "Describe this image in one short sentence", sent through the app's
    own `createLlmClient` / `buildRequestBody` (content parts: text,
    image_url with a data: URL). `google/gemma-4-31b-it:free`: HTTP 429
    "temporarily rate-limited upstream" (shared free pool of Google AI
    Studio, shown as a normal error). `nvidia/nemotron-3.5-super-vl:free`
    (provider Nvidia): correct answer ("A thick, light blue diagonal
    stripe runs across a dark blue background."), 288 prompt tokens,
    262 completion tokens (246 reasoning), cost 0, 2.8 s.
- 2026-11-28 — Fix (user report: the file field appeared only after F5,
  after choosing a model). Not reproducible: the field never depends on
  the model. Cause: Chrome reused a cached `app.js` from before step 20
  (static files had no Cache-Control, heuristic caching). Static files
  are now served with `Cache-Control: no-cache` (revalidated on every
  load, 304 when unchanged); test in pages.test.js. 156/156.

---
- 2026-11-29 — Step 21 planned (user request): files generated by the
  model (images via `message.images`, audio if OpenRouter supports it
  without streaming; text files through code block downloads; PDF/binary
  out of scope without tools), collapsible code blocks with a line
  threshold and a Download button, syntax highlighting (part C). User
  answers: threshold 20 lines; re-send generated files by default with
  an option; part C included, with `role="text"` on the `<code>` element
  for VoiceOver; Download JS only.
- 2026-11-29 — Step 21 done. highlight.js 11 added (server side). Code
  blocks: `<details>` with label, file name and line count, open up to
  `codeBlockOpenLines` (20), Copy + Download (Blob, JS only), highlighted
  `<code role="text">` for known languages. Generated files:
  `server/generated.js` (data URL whitelist PNG/JPEG/WebP/GIF, audio by
  signature, `maxGeneratedFileSize`), stored as attachments, `generated`
  in the stored answer, images re-sent (`resendGeneratedFiles`), audio
  re-sent as its transcript. Mock keywords `#image`, `#badimage`,
  `#audio`. Audio output with OpenRouter would need server-side
  streaming + PCM16 to WAV: not done (possible later step).
- 2026-11-29 — Adjustment (user report + request): a 45 KB system prompt
  could not be saved: every form used `express.urlencoded` limited to
  16 kB, far below the 100 000 characters accepted by the validation.
  The create / edit forms now have their own parser, limited to
  9 bytes per allowed character + 16 kB (a form-encoded accented
  character takes 9 bytes); a larger body gets the form back with the
  content_too_long error (413, typed text not received). New config
  options: `maxSystemPromptLength` (100 000), `maxMessageLength`
  (200 000; app.js checks before sending; WebSocket maxPayload grows
  with it, 6 bytes per character, at least 1 MB), `maxTitleLength`
  (200; rename dialog/page maxlength, rename errors and the branch
  title; automatic titles keep at most 80), `maxAttachmentsTotalSize`
  (20 MB per message; checked by app.js on selection and by chat.send:
  `attachments_too_large`); `maxAttachmentSize` and `maxAttachments`
  already existed. Error and help texts name the limits. Tests in
  `test/limits.test.js`; 171/171. Checked in the browser pane (mock).
- 2026-11-29 — Steps 22 (generated titles, optional `titleModel`,
  first-words title kept as immediate title and fallback) and 23
  (workspace files: pages for the user, tool loop, list / read / write /
  append / edit tools, memory paragraph in the system prompt) drafted
  at the user's request, with open questions; nothing implemented.
- 2026-11-29 — User answers: title request after the first answer, no
  announcement, cost in the totals, "Generate a title" link in the
  options menu. Workspace: shared, limits in the config, flat list,
  per-conversation setting off / read / write inherited, finished
  rounds kept after an error, the model calls `list_files` itself (no
  list in the system prompt), rename / delete without version history.
  Order reversed: step 23 = tool loop + tools + storage, step 24 =
  pages + attaching a workspace file to a message.
- 2026-11-30 — User request: server-side streaming before titles and
  tools (inactivity timeout instead of a total one for long / local
  generations, audio output). New step 22 (server-side streaming +
  audio output, moved from "Later"); former steps 22–24 renumbered
  23–25 (titles, tool loop, workspace pages; older log lines keep the
  old numbers). New optional step 26: progressive display in the
  browser (`streamToBrowser`, default off). Nothing implemented.
- 2026-11-30 — User answers: partial answer dropped by default,
  configurable (`keepPartialAnswer`); "time to first token" stat added;
  browser streaming moved right after step 22 (streaming finished
  before the tools): steps now 22 server streaming, 23 browser display,
  24 titles, 25 tool loop, 26 workspace pages; no `aria-busy` (useless
  outside a live region); only complete paragraphs / lists / tables
  shown while streaming. Free real requests on OpenRouter / Groq
  allowed for steps 22–23.
- 2026-11-30 — Step 22 done: `server/stream.js` (SSE parser, delta
  reassembly), streamed `llm.complete()` (inactivity / total timeouts,
  error event, interrupted stream, plain JSON fallback, `partial` on
  errors and stops), config `stream`, `streamUsage`,
  `maxRequestSeconds`, `keepPartialAnswer`, `audioVoice`,
  `audioFormat`; jobs keep the error of a stopped job; incomplete
  answers stored / displayed / re-sent as text; `firstTokenMs` stat;
  audio output (PCM16 -> WAV); mock streaming; capture tool `stream`
  command; README. Next step must know: the ws `answer` message may
  carry `incomplete` and `errorHtml` (app.js handles both).
- 2026-11-30 — Step 23 implemented (user test pending): config
  `streamToBrowser` / `streamToBrowserIntervalMs`,
  `renderCompleteBlocks()`, `onProgress` in `llm.complete()`, ws push
  `partial` and `state.live`, `#answer-in-progress` block (server-rendered
  on pages, appended by app.js), focus never moves when on, mock `#slow`
  streams slowly. Enabled in the local `config.json`, `config.mock.json`
  and `config.groq.local.json` for the user's tests. 191 tests.
- 2026-11-30 — Step 23 done: user test with JAWS 2027 + Chrome fine
  (reading position kept; design kept as is). Audio player fix: JAWS
  read Chrome's "Unable to play media" name given before the file
  loads; app.js re-sets the aria-label after `loadedmetadata`.
- 2026-11-30 — Step 24 implemented: `server/titles.js`, config
  `titleModel` / `titleMaxTokens` / `titleExtraBody` /
  `titleSystemPrompt`, automatic title after the first answer
  (`titleSource` words / model / user, rename wins), "Generate a title"
  link (JSON route + page without JS), `titleUsage` in the totals, mock
  title requests (`#titlefail`, `#titleslow`, `#titleempty`,
  `#titlemd`), `titleModel: "mock/title-model"` in `config.mock.json`.
  `llm.complete()` accepts `request.stream` / `request.extraBody`
  overrides. 205 tests. Checked in the browser pane (mock): title
  applied from `/`, focus kept, totals refreshed, manual link announced.
  Model advice given to the user: free `google/gemma-4-31b-it:free`
  (reasoning off), paid `mistralai/ministral-8b-2512`,
  `google/gemini-2.5-flash-lite`, `openai/gpt-4.1-nano`.
- 2026-11-30 — Step 24 real requests (user's agreement, 3 tests):
  both free Gemma 4 models returned 429 "rate-limited upstream" (Google
  AI Studio); `nvidia/nemotron-3.5-lightning:free` with reasoning off
  (about 195 + 6 tokens, under 0.5 s): plain message -> "Écosse mars
  voyage train" (keyword style but correct), "Définis « Voyage en
  Écosse » comme titre" -> "Voyage en Écosse", "J'aimerais que cette
  discussion s'appelle « Carnet écossais »" (wording not in the
  instruction) -> "Carnet écossais". Local `config.json` uses it;
  config keys starting with `//` are now comments (ignored).
- 2026-12-01 — Real paid image and audio output (user's request, cheap
  models, through `buildRequestBody` + streaming + `StreamAccumulator`
  + `extractGenerated`, same path as the app; about 0.10 USD in all):
  `google/gemini-3.1-flash-lite-image` (0.034 USD per image, 1120
  image tokens): `message.images` with a `data:image/jpeg` URL (JPEG,
  not PNG), stored fine; content sometimes empty (image only); finish
  reason `stop`. It also returns `reasoning_details` of type
  `reasoning.encrypted` (format `google-gemini-v1`) of about 0.8 MB,
  kept in `raw`: stored in the conversation JSON and re-sent each turn
  (not billed as prompt tokens). Follow-up turn ("make it green") with
  the image re-sent as `images` and the encrypted block: accepted,
  coherent edit. `openai/gpt-audio-mini` (0.00016 USD): streamed
  `delta.audio` with `id`, `transcript` pieces and PCM16 data;
  reassembled WAV checked (24 kHz mono, little-endian confirmed, 2.2 s);
  no `finish_reason` at all, only `[DONE]` (accepted by our rule).
  Open point: the 0.8 MB encrypted block per image answer (move large
  `reasoning.encrypted` data to the attachment storage?), to decide
  with the user. Models list refreshed (`models-full.local.json`).
- 2026-12-01 — Large encrypted reasoning blocks stored apart (user
  agreement): `extractGenerated` takes out `reasoning.encrypted` data
  of 32 K characters or more (`LARGE_REASONING_CHARS`), stored through
  the attachment storage (kind `reasoning`, never displayed), listed in
  the answer's `reasoningData: [{id, index, size}]`, left empty in
  `raw`; put back by `upstreamAssistant` in raw mode (a missing block
  removes its item); `attachmentIds` includes them (branch copy,
  loading). Mock keyword `#encrypted`. 207 tests. Plan: steps 25-28
  revised with the user's decisions (binary files in the workspace,
  limits 10 MB / 100 MB, `replace_all`, glob, `search_files`,
  `workspaceAccess` in the parameters dialog, `get_datetime`; step 26
  "Save to my workspace"; new step 27 web / conversations / date with
  OpenRouter server tools; step 28 projects; projects are now step 29).
- 2026-12-01 — Step 25 implemented. `server/workspace.js` (name rules,
  case-insensitive NFC lookup, limits, content version = SHA-256 start,
  one lock per workspace, `onChange`) over storage primitives
  `listWorkspaceFiles` / `getWorkspaceFile` / `writeWorkspaceFile` /
  `appendWorkspaceFile` / `renameWorkspaceFile` / `deleteWorkspaceFile`
  (prefixed names instead of the plan's `listFiles`…; `<dataDir>/
  workspace/<id>/<name>`, `isSafeFileName` checked again). `server/
  tools.js`: definitions per access, `workspacePrompt`, `createToolRunner`
  (results as short JSON or "Error: …" text; `action` metadata stored in
  the tool message as `tool: {name, action, error}`); regex search run in
  `vm` with a 2 s timeout (lines cut at 10 000 characters). Tool messages
  stored as `{role: "tool", tool_call_id, content, date, tool}` (no
  `raw`), sent as `{role, tool_call_id, content}`. Loop in
  `chat.js` (`runTurn` / `storeRound`): each round stored at once and
  pushed as `round`; tool calls not run (last round, no tools) are
  removed from the stored answer (`ignoredToolCalls`) so the history
  stays valid. Display: `displayGroups()` in views/messages.js; every
  index seen by pages and sockets (message-N, pagination, branch form,
  `messages` catch-up, `removedIndex`) is now a display index;
  `storedCount` added to pushes / state / `data-stored-count` so the
  client re-fetches a grown last message after a reconnection.
  `isContinued` (same-role grouping) removed: two consecutive user
  messages are now two displayed messages. Progressive display after a
  round: the live block has no heading (`continued`). Totals: answers =
  displayed answers, `requests` added (line shown when greater), a model
  counted once per answer. No announcement per round (only the usual
  "answer received"). Mock: `#tool-*` keywords (also `#tool-search`,
  `#tool-date`, `#tool-fail` = HTTP 500 after a round), streamed
  `tool_calls` deltas. Standard mode checked with the mock (`#strict`),
  not against Groq. 230 tests. Browser check (mock): parameters
  dialog, write/read round, actions list, stop between rounds.
- 2026-12-01 — Step 25 real request (user's agreement), through the
  app's code (chat + loop + tools, temporary data dir, OpenRouter,
  streamed, raw mode): `nvidia/nemotron-3.5-lightning:free`, "create
  hello.md ... read it back": 3 requests (1656/72, 1763/51, 1859/40
  tokens): `write_file` (finish reason `tool_calls`, ids
  `call-<uuid>`, arguments as a JSON string), `read_file` with offset 1
  / limit 1, then a text answer quoting the line. Tool calls work in
  Chat Completions, streamed, with our tool messages sent back.
- 2026-12-01 — Step 26 scope revised with the user: no view or edit
  page (edit = download, change, upload again under the same name), any
  file type in the workspace, every attached file also saved to the
  workspace (same name replaced, whatever the access setting); Actions
  links, "attach a workspace file" and "Save to my workspace" moved to a
  new step 28; projects become step 29.
- 2026-12-01 — Step 26 implemented. `workspace.js`: names = safety
  rules only (no `<>:"/\|?*`, control characters, leading dot, `..`,
  trailing dot / space, reserved names; 150 characters), kinds text /
  image / audio / video / pdf / other; "other" files are text for the
  tools when their content is UTF-8 without NUL (`isTextData`); rename
  kind rule dropped; `toWorkspaceName()` cleans uploaded names. `POST
  /attachments` also writes the file to the workspace and replies
  `workspace: {name, replaced} | {error, text}` (shown in the
  attachment list and announced). `/files` (views/files.js): usage,
  upload (JS, one file at a time, `POST /files` raw body), list (50 per
  page, by name), options menu; `/files/<name>` opens (text as
  text/plain UTF-8, Windows-1252 decoded; SVG, images, audio, video
  inline; all sandboxed, except inline PDF), `/download` always
  attachment; rename / delete pages + dialogs (JSON replies carry
  `text` and `focusId`). After an own change the page reloads (flash
  + pending focus); `workspace` pushes (socket with `hello` null) show
  the "files have changed" notice, announced once. "Files" link in the
  header. The browser pane has no PDF viewer (download offered): inline
  PDF in Chrome still to check by the user. 241 tests.
- 2026-12-02 — Step 27 real check (user's agreement, one request,
  0.001 USD): `tools/capture-fixtures.js servertools` with
  `nvidia/nemotron-3.5-lightning:free`, streamed Chat Completions,
  `openrouter:datetime` + `openrouter:web_search` (Parallel, turbo, 3
  results) + `openrouter:web_fetch` + one function tool,
  `max_tool_calls` 4: HTTP 200 in 10 s. The server tool calls never
  appear in the answer (no `tool_calls`, only the model's reasoning
  mentions them); results arrive as `delta.annotations` (one
  `url_citation` per chunk, before the content: url, title, content
  excerpt of 1-3 KB, `start_index`/`end_index` 0, `uncited: true`);
  the final usage has `server_tool_use_details: {web_search_requests: 1,
  tool_calls_requested: 2, tool_calls_executed: 2}` and `cost: 0.001`
  (the search; the model is free). The model cited the source inline as
  `【url】`. Fixture `mock/fixtures/servertools-stream.real.json`.
- 2026-12-02 — Step 27 implemented. Config `serverTools` (auto = host
  openrouter.ai), `webSearchEngine` (null = OpenRouter's choice),
  `webSearchMaxResults`, `webFetchEngine` ("openrouter", free),
  `maxServerToolCalls` (sent as `max_tool_calls` only with server
  tools; `buildRequestBody({maxToolCalls})`). Settings `webAccess`,
  `conversationsAccess` (booleans; form values "yes"/"no"); `features =
  {serverTools}` passed to `availableParameters` / `effectiveSettings`
  / `parseParametersForm` / `parametersSummary` / `parametersForm`.
  `tools.js`: `normalizeAccess` / `accessOf` (accesses object;
  a string = workspace access alone), `toolNames`,
  `serverToolDefinitions` (`openrouter:datetime` with the server time
  zone as soon as one access is given; web search / fetch),
  `toolsPrompt` (workspace, conversations, web paragraphs), conversation
  tools `list_conversations` (pages of `maxSearchResults`, current
  marked), `search_conversations` (titles + displayed message texts,
  one excerpt per message), `read_conversation` (display messages,
  `maxToolReadChars`), `rename_conversation` (through `chat.rename`:
  titleSource user, `renamed` push); runner deps `conversations`
  {list, get, rename} and `conversationId`. `server/citations.js`:
  url_citation annotations taken out of raw (other annotation types,
  e.g. PDF "file", kept) into `citations: [{url, title}]`; shown as
  "Sources (N)" after the content and generated files (same-tab links,
  host after the title). Display: `serverToolActions()` from
  `usage.server_tool_use_details` (also for a single answer),
  `sumUsage` sums it, "Web searches: N" stat. Mock: `#web`,
  `#tool-conv-*`, server tools listed in tool answers;
  `config.mock.json` has `serverTools: true`. 255 tests. Browser check
  (mock): parameters dialog groups, web answer with sources and
  actions, rename by the model updates H1 / title / sidebar live.
- 2026-12-02 — User requests before step 28 (done): (1) bug: on pages
  that are not a conversation (Files, parameters, 404…) "New
  conversation" in the sidebar also had `aria-current="page"`:
  `sidebar()`'s `currentId` defaulted to null (= new conversation
  page); now undefined = nothing marked. (2) "New conversation with this
  file" in each file's options menu on `/files`: link `/?attach=<name>`;
  the page renders `data-workspace-file`, app.js posts `POST
  /attachments/workspace` (form field `name`; a pending copy, same JSON
  as an upload; errors not_found / too_large (`maxAttachmentSize`) /
  empty), adds it to the attachment list, announces it, and removes
  `attach` from the URL (no second copy on reload). Step 28's "attach a
  workspace file to a message" can reuse this route. (3) Model list:
  `<details class="model-filters">` "Filters and sort: <state>" with
  check boxes (input text / image / audio / video / file; output image /
  audio / tool calls; a model must have all) and sort radio buttons
  (name, price lowest / highest first; price = input + output per
  million, unknown or variable last). Dialog: applied at once by app.js
  from `data-input` / `data-output` / `data-price` / `data-order`, count
  announced by the dialog status; page without JavaScript: GET form
  (`q`, `in`, `out`, `sort`, Apply / Clear) filtered by the server
  (`parseModelFilters` / `filterModels` in models.js). 257 tests.
  Browser check (mock) done.
- 2026-12-02 — User request: models without text output are no longer
  hidden (images and audio are displayed since step 21): the list keeps
  models with at least one output in `CHAT_OUTPUTS` (text, image,
  audio); Groq's "transcription" (Whisper) and "speech" (Orpheus) models
  stay out (not Chat Completions). "Text" added to the "Produces"
  filters. The mock's `mock/image-only` model is now listed. 257 tests.
- 2026-12-19 — Steps 30 (model list pagination) and 31 (several
  providers) discussed with the user and added. Step 30 implemented:
  `modelsPerPage` (25; 4 in `config.mock.json`), query `q`, `in`,
  `out`, `sort`, `page` handled by the server for both the page and the
  dialog fragment (`modelFragment()`: `<div class="model-results">` with
  `data-page`, `data-page-count`, `data-status`, `data-page-status`).
  The client-side filter and sort code and the items' data attributes are
  gone. `renderPagination({inPlace: true})`: commands are always `<a
  data-move>`; app.js updates the navs in place. `buildUrl` accepts
  arrays. Quick repeated presses add up (relative to the last page asked
  for). 258 tests. Browser check (mock) done.
- 2026-12-19 — Step 31 implemented. New `server/providers.js`
  (`findProvider`, `modelRef`, `modelKey`, `fallbackProvider`);
  `PROVIDER_DEFAULTS` in config.js; `loadConfig({env})` returns
  `getApiKey(providerName)`. `createModels`: one source per provider
  (cache file `models-cache-<name>-<hash>.json`, ignored when the baseUrl
  changed; the old `models-cache.json` is no longer used), `load()` ->
  `{models, unavailable}`, a failed list without cache is retried after
  one minute. `?provider=` filter (shown with two providers or more). A
  title model whose provider is ignored turns generated titles off. All
  config files converted; `config.mock.json` has two providers on the same
  stub ("Mock", "Mock standard"). 264 tests (`test/providers.test.js`).
  Real lists with the user's config.json: OpenRouter 443, Groq 7 models; no
  real chat request sent.
- 2026-12-19 — Step 30 done: user test of the pagination with JAWS fine.
  Step 31: provider filter tested by the user with JAWS, fine too.

- 2026-12-19 — Step 32 (Markdown export) added at the user's request and
  implemented. New `server/export.js` (`exportConversation`,
  `shiftHeadings`, `exportFileName`), route `GET /c/<id>/export`, link
  in the conversation options. 269 tests (`test/export.test.js`).
- 2026-12-30 — Three requests outside the plan: Ctrl+U attaches files,
  model text filter word by word, balance page (`/balance`,
  `server/balance.js`, provider option `balance`, mock `/v1/credits` and
  `/v1/key`). User test (JAWS) pending. Next is still step 28.

## 0. Architecture overview

- **Server**: Node.js (>= 22, currently v24), ES modules, `express` for HTTP
  and static files, `ws` for WebSocket, `markdown-it` for rendering.
  No other runtime dependency unless needed (`crypto.randomUUID()` for UUIDs,
  native `fetch` + `AbortController` for upstream calls, `node:test` for tests).
- **Navigation: server-rendered pages.** Each conversation and each page of
  it has a real URL (`/c/<id>?page=N`; conversation list page in the query,
  e.g. `?cpage=N`). Links are real links; following one loads a new page,
  which every screen reader / browser handles natively (new title, reading
  from the top, history, bookmarks). HTML is produced with plain template
  functions (template literals + an escaping helper), no template engine.
- **WebSocket only for live work** on the current page: sending a prompt,
  stop, receiving the answer, errors, dialog data (models, system prompts),
  rename/delete, settings changes. Automatic reconnection with exponential
  backoff (1 s, 2 s, 4 s … max 30 s).
- **Requests survive navigation** (requirement confirmed by the user):
  - in-flight upstream requests live in `jobs.js`, keyed by conversation id,
    independent of any socket;
  - when a conversation page is rendered while its job is pending, the HTML
    is rendered directly in the "waiting" state: stop button visible, send
    button hidden, a visible "Waiting for the answer…" notice;
  - each socket subscribes to the conversation of its page; when the job
    ends (answer, error, stop), every subscribed socket (several tabs
    possible) is notified;
  - if no socket is connected at that moment, the answer is simply stored and
    appears on the next page load;
  - after a reconnection, the client sends `hello {conversationId}` and the
    server replies with the current state (pending or not, number of
    messages) so the page can catch up (insert the missed answer or show a
    link to the last page).
- **Single rendering code path**: the server renders a message to an HTML
  fragment with the same function whether it is part of a full page or pushed
  over the WebSocket; the client only inserts fragments.
- **No streaming**: the full answer is sent once complete.
- **No auto-scroll, no infinite scroll**: only explicit pagination links.
- **Markdown rendered server-side** (`markdown-it`, raw HTML disabled, headings
  shifted by 2 levels: `#` → H3, `##` → H4 … capped at H6).
- **Storage**: flat JSON files behind a storage module (interface:
  list/get/save/delete conversations, system prompts, model cache), so it can
  be swapped for SQLite (`node:sqlite`) later.
- **Bind to 127.0.0.1 by default** (no authentication yet).
- **Accessibility**: standard semantic HTML first, ARIA only where HTML has
  no equivalent. No hack targeting one screen reader / browser combination if
  it degrades another. Targets: JAWS, NVDA, VoiceOver (macOS, iOS),
  TalkBack; Chrome, Firefox, Edge, Safari. Primary test setup: JAWS + Chrome.
- **Minimal CSS**: readable layout for sighted users, responsive (mobile),
  visible focus, good contrast, light/dark via `prefers-color-scheme`,
  `prefers-reduced-motion` respected.
- **Mock = separate stub server** (`mock/`): a tiny standalone
  OpenAI-compatible HTTP server (`/v1/chat/completions`, `/v1/models`) on its
  own port. The application contains **no mock code**: it is simply pointed
  at the stub via `baseUrl` in `config.json`.

### File layout

```
server/
  index.js            entry point: load config, start express + ws
  config.js           load & validate config.json, defaults
  i18n.js             locale detection (Accept-Language + cookie), string lookup
  routes.js           HTTP routes (pages)
  views/              template functions (layout, sidebar, messages, pagination, dialogs)
  ws.js               WebSocket protocol handlers, subscriptions per conversation
  llm.js              Chat Completions client (fetch, abort, usage/cost extraction)
  jobs.js             in-flight requests per conversation (independent of sockets)
  chat.js             send / answer / stop / error logic, shared by routes and ws
  models.js           /models fetch, raw JSON cache, periodic refresh, normalisation
  markdown.js         markdown-it instance with heading shift
  export.js           conversation -> Markdown file (YAML front matter)
  attachments.js      file kinds, request content parts, size / kind texts
  storage/
    index.js          storage interface
    json-files.js     flat JSON implementation
public/
  app.js              client logic (ws, sending, dialogs, focus management)
  styles.css
locales/
  en.json
  fr.json
mock/                 stub server, fully separate from the application
  server.js
  fixtures/           canned answers, models list, captured real responses,
                      sample attachments (sample.txt/.png/.pdf/.wav)
data/                 (git-ignored) runtime data
  conversations/<uuid>.json
  system-prompts.json
  models-cache.json
  last-settings.json
  attachments/pending/<id>.{json,data}          uploads not sent yet
  attachments/<conversation>/<id>.{json,data}   files of sent messages
test/                 node:test unit tests
config.example.json   committed; config.json is git-ignored
```

### Server configuration (`config.json`)

See `config.example.json` and the README (all options, providers table).
Since step 31 the endpoint options (URL, key, extra headers and body,
compatibility) belong to each entry of `providers`; `defaultModel` and
`titleModel` are `{provider, model}`. Keys are never logged, never sent to
the client.

### Conversation file format

```json
{
  "id": "uuid",                  // created at first message, also used as session id
  "title": "first words of the first message",
  "createdAt": "ISO date",
  "updatedAt": "ISO date",       // date of last message, used for sorting
  "settings": { "model": "...", "temperature": null, "maxTokens": null,
                "reasoningEffort": null },
  "systemPrompt": { "id": "...", "name": "...", "content": "...", "updatedAt": "ISO date" },
  "messages": [
    { "role": "user", "content": "...", "date": "ISO date" },
    { "role": "assistant", "date": "ISO date",
      "raw": { /* choices[0].message exactly as returned, re-sent as-is */ },
      "model": "model actually used (response.model)",
      "systemPromptName": "name of the system prompt in effect",
      "usage": { /* raw usage object */ },
      "cost": 0.00012 }
  ]
}
```

- Each user and assistant message is a separate item (pagination counts them
  individually: 20 messages per page = 10 exchanges).
- Only the upstream-relevant fields are sent back; our metadata (`date`,
  `usage`, `cost`, `model`, `systemPromptName`) is stripped when building
  the request.
- `systemPrompt` is a **snapshot** (copy) of the chosen system prompt. If the
  original prompt is later edited (its `updatedAt` is newer than the
  snapshot's), the conversation shows "The system prompt has been modified"
  with a button to apply the new version to this conversation. Choosing
  another system prompt in a conversation applies from the next turn.
- Future (tools): several consecutive messages of the same role may exist.
  Display code must be able to group consecutive messages under a single
  heading; storage keeps them separate.
- Error messages are never stored.

### WebSocket protocol (draft)

Client → server: `hello {conversationId?}`, `send {conversationId|null, text, settings}`,
`stop {conversationId}`, `renameConversation`, `deleteConversation`,
`listModels`, `listSystemPrompts`, `saveSystemPrompt`, `deleteSystemPrompt`,
`updateSettings {conversationId, settings}`, `applySystemPromptUpdate {conversationId}`.

Server → client: `state {pending, messageCount, lastPage}` (after hello),
`messageAccepted` (user message stored, conversation id + URL assigned,
rendered fragment), `answer` (rendered fragment + usage + totals), `error`
(rendered details, not stored; user text returned for the textarea),
`stopped` (user text returned to the textarea), `models`, `systemPrompts`,
generic `ack`/`fail` for request ids.

---

## Steps

Each step lists its tasks and a **Done when** list that must be verified
before ticking it.

### Step 1 — Project skeleton
- [x] `npm init`, `"type": "module"`, scripts `start`, `dev` (`node --watch`),
      `test` (the `mock` script is added in step 2 together with the stub).
- [x] Install `express`, `ws`, `markdown-it`.
- [x] `config.example.json`, `server/config.js` (defaults, validation, clear
      error if the key file is missing; key never printed).
- [x] Extend `.gitignore`: `node_modules/`, `data/`, `config.json` (done in the initial commit).
- [x] `server/index.js`: Express serves `public/` and a placeholder page;
      WebSocket server on the same port (path `/ws`) answering a `ping` with `pong`.

**Done when**: `npm start` starts the server on 127.0.0.1:3000, the
placeholder page loads, a WebSocket ping/pong works, `npm test` runs (even
with a single trivial test), a missing config/key gives a clear message.

### Step 2 — Mock stub server
- [x] `mock/server.js`: standalone HTTP server (port 3001 by default),
      no import from `server/`.
- [x] `POST /v1/chat/completions`: canned Markdown answers (headings, lists,
      code, links, long text), realistic `usage` (incl. cached and reasoning
      tokens, cost), optional `reasoning` field, configurable delay (to test
      stop and navigation during a request), simulated errors triggered by
      keywords in the prompt (full list in the header of `mock/server.js`).
- [x] `GET /v1/models`: fixture list (a few models with various modalities,
      pricing, supported parameters, one without text output).
- [x] **One** real request to `openrouter/free` and one to `/models` to
      capture the real response shapes; saved under `mock/fixtures/`
      (no secret; the models list may be trimmed). Make the stub faithful
      to them.

**Done when**: `npm run mock` starts the stub; requests with `curl` (or a
small Node script) return answers and errors matching the real captured
format; the real fixtures are saved.

### Step 3 — Internationalisation
- [x] `locales/en.json`, `locales/fr.json` (flat keys, `{placeholder}` interpolation).
- [x] `server/i18n.js`: detection from `Accept-Language`, overridden by a `lang` cookie.
- [x] `<html lang="…">`; strings needed by `app.js` embedded as JSON in the page.
- [x] Language menu (`<select>` + submit button in a small form) setting the cookie.

**Done when**: placeholder page shows in French with a French browser and
English otherwise; the menu switches language and the choice persists;
unit tests for detection and interpolation pass.

### Step 4 — Storage layer
- [x] Storage interface + flat JSON implementation (atomic write: temp file + rename).
- [x] In-memory index of conversations (id, title, updatedAt), rebuilt from
      files at startup, for sorted/paginated listing.
- [x] System prompts and last-used settings storage (plus models cache).

**Done when**: unit tests cover create/read/update/delete, sorted pagination
and index rebuild after restart.

### Step 5 — LLM client and jobs
- [x] `server/llm.js`: build request (model, messages, system prompt,
      temperature, max_tokens, reasoning, session id, `extraBody`), POST
      `{baseUrl}chat/completions`, abort support, timeout.
- [x] Extract usage: prompt / completion / cached / reasoning tokens, cost
      (from `usage.cost` if returned, else computed from model pricing).
- [x] Detailed error objects (HTTP status, provider error body, network error).
- [x] `server/jobs.js`: one in-flight request per conversation, independent
      of sockets, event emitter notifying completion / error / stop.

**Done when**: tests against the mock stub pass for success, abort, timeout
and HTTP errors; metadata is stripped from upstream messages.

### Step 6 — Page layout
- [x] Layout template: skip link to the prompt, `<nav>` sidebar, `<main>`
      with H1 = conversation title ("New conversation" initially),
      `<title>` = conversation title.
- [x] Routes: `/` (new conversation), `/c/<id>` (existing, 404 page if unknown).
- [x] Collapsible sidebar: toggle button with `aria-expanded` /
      `aria-controls`, state remembered (localStorage).
- [x] One polite live region (`role="status"`) for short announcements only.
- [x] Minimal CSS.

**Done when**: pages render with correct landmarks, headings and titles in
both languages; sidebar toggles by keyboard; layout usable at mobile width.

### Step 7 — WebSocket client and reconnection
- [x] `public/app.js` WebSocket wrapper: request ids, promises, reconnect
      with backoff, live-region announcement of connection lost / restored.
- [x] Server: subscriptions per conversation, `hello` → `state`.

**Done when**: stopping and restarting the server reconnects the page
automatically with both announcements; two tabs on the same conversation are
both subscribed.

### Step 8 — Sending and receiving messages
- [x] Textarea with label + send button; Ctrl+Enter sends.
- [x] While waiting: send button hidden, stop button shown; if focus was on
      the send button it moves to the stop button (and back afterwards);
      live region: "Message sent, waiting for the answer…".
- [x] Page rendered in waiting state when a job is pending (navigation
      during a request).
- [x] First message: UUID created, URL updated with `history.replaceState`
      to `/c/<id>`, title set from the first words of the message.
- [x] On answer: fragment appended, live region "Answer received", then
      focus according to `focusOnAnswer`:
  - `always`: focus the answer's H2 (`tabindex="-1"`);
  - `auto`: same, unless focus is in the prompt textarea or inside an open dialog;
  - `never`: focus untouched.
- [x] If the answer does not fit on the displayed page, show a link to the
      new last page instead of appending.
- [x] Stop: aborts the upstream request, removes the stored user message and
      puts its text back into the textarea; live region "Request stopped".
- [x] Error: displayed as a non-stored message block (H2 "Error" + details);
      the user message is removed and its text restored, as for stop.
- [x] Assistant message re-sent as-is on later turns.

**Done when** (with the mock): send, answer, stop, errors (429/500/timeout)
behave as described; navigating to another conversation during a `#slow`
request and coming back shows the waiting state with the stop button, and
the answer arrives on that page; with the server stopped during a request
the page catches up after reconnection; then **one** real request to
`openrouter/free` succeeds.

### Step 9 — Message display and Markdown
- [x] Each message: H2 "Your message" / "Assistant" + date (`<time>`).
- [x] `server/markdown.js`: heading shift (+2, capped at H6), `html: false`,
      `linkify: true`, external links with `rel="noopener noreferrer"`.
- [x] Below each assistant message: model actually used, system prompt
      name, tokens in / out / cached / reasoning, cost (available values only).
- [x] Reasoning text, if returned and `showReasoning` is true, in a
      collapsed `<details>` before the answer.
- [x] Display grouping of consecutive same-role messages (prepared for tools).

**Done when**: unit tests for heading shift and HTML escaping pass; stats
and reasoning display correctly with the mock and survive a page reload.

### Step 10 — Pagination
- [x] Shared component: `<nav aria-label="…">` with first / previous / next /
      last links + "Page X of Y"; hidden when only one page; links to the
      current page rendered as plain text.
- [x] Messages: 20 per page (configurable), opens on the last page.
- [x] Conversations: 25 per page (configurable), sorted by `updatedAt` descending.

**Done when**: unit tests for page computation pass; with small page sizes
in `config.json`, both paginations work and hide when unnecessary.

### Step 11 — Conversation list management
- [x] Sidebar: "New conversation" link + list of links (title + last message date).
- [x] Per item `<details><summary>Options for «title»</summary>`: open,
      rename (inline form), delete (confirmation).
- [x] Rename updates H1 and `<title>` when it is the current conversation;
      deleting the current conversation goes to `/`.

**Done when**: open / rename / delete work by keyboard with sensible focus
after each action and a live-region confirmation.

### Step 12 — Model choice dialog
- [x] `server/models.js`: fetch `{baseUrl}models`, store raw JSON + fetch
      date, refresh after `modelsRefreshHours`, survive restart; fallback to
      cache if fetch fails.
- [x] Normalise: name, id, input/output modalities, tool support, pricing
      per million tokens (input / output / cache read / cache write),
      context length, max completion tokens, supported parameters.
- [x] Hide models without text output; sort alphabetically by name.
      (Changed 2026-12-02: models with a text, image or audio output are
      listed, see Progress log.)
- [x] `<dialog>` (modal): text filter on the name (result count announced),
      one heading per model containing a button to select it, details below.
- [x] Current model shown near the prompt with a "Change model" link.

**Done when**: unit tests for normalisation pass (mock and real fixtures);
dialog opens with focus inside, Escape closes, focus returns to the opener;
selection is stored in the conversation settings.

### Step 13 — Generation parameters
- [x] Reasoning effort only if the model's `supported_parameters` contains `reasoning`.
- [x] Temperature and max tokens: empty = provider default; show model
      defaults when available, else reasonable suggestions.
- [x] Settings stored per conversation; a new conversation inherits the
      last used settings.

**Done when**: parameters appear/disappear according to the model, are sent
upstream (checked in the mock's log) and persist per conversation.

### Step 14 — System prompts
- [x] `<dialog>`: list of system prompts, select one or "none".
- [x] Create / edit / delete (name + content), stored in `system-prompts.json`.
- [x] Snapshot in the conversation; "modified" notice + "apply new version"
      button; choosing another prompt applies from the next turn.
- [x] Suggested-reply buttons (user request, after step 10): in assistant
      messages only, a fenced block ```` ```buttons ```` with one button per
      line; `Label | message to send` when the sent text differs (the sent
      text is then part of the button's accessible name, so a label never
      hides what is sent). Rendered server-side (markdown-it fence rule) as
      a labelled group "Suggested replies" of `<button>`s; a click sends the
      message like the send button (same busy/waiting rules). Without JS,
      or in user messages, it stays a plain code block. Ship an example
      system prompt explaining the syntax to the model.

**Done when**: CRUD works by keyboard; editing a prompt shows the notice in
conversations using it, and applying it updates the snapshot; with the mock
(a `#buttons` keyword) and the example system prompt, buttons render as a
labelled group and a click sends the expected text.

### Step 15 — Totals and context
- [x] Conversation totals: tokens in / out / cached / reasoning, total cost,
      models used.
- [x] Context size: last request's prompt + completion tokens / model context length.
- [x] Computed from stored usage, so kept when reopening the conversation.

**Done when**: totals are correct (unit test) and displayed after each answer
and on reload.

### Step 16 — Accessibility review (skipped)
- [-] JAWS + Chrome first, then NVDA + Firefox, VoiceOver macOS/iOS,
      TalkBack: headings navigation, live announcements, dialogs (focus in,
      Escape, focus return), focus after each action, pagination, sidebar.
- [-] Keyboard-only pass, visible focus, contrast, zoom 200 %, mobile width.

Skipped by user decision (2026-11-28): issues are handled one by one as the
user notices them in daily use (JAWS + Chrome). Other screen readers: left
to later / user reports. The automated part is kept below as an on-demand
procedure.

### Step 17 — Provider compatibility and packaging

Context (assessment of 2026-11-28, from the code, not tested against other
providers): the basic Chat Completions flow is standard, but some
OpenRouter specifics may cause HTTP 400 errors elsewhere (Groq, OpenAI,
Gemini's OpenAI-compatible endpoint, Mistral, DeepSeek, Ollama, LM
Studio, llama.cpp…). Without OpenRouter's /models fields, model names,
prices, context length and reasoning effort are missing; without
`usage.cost`, costs are unknown (degraded, no error).

Compatibility options (first part, before the README). Each new option
goes to `DEFAULTS` in `server/config.js`, its validation and
`config.example.json`; defaults keep the current OpenRouter behaviour.
- [x] Option to not send `session_id` (OpenAI, and probably Groq, reject
      unknown parameters). E.g. `sessionIdField`: `"session_id"` (default)
      or `null`.
- [x] Option to re-send only the standard fields of stored assistant
      messages (`role`, `content`, `tool_calls`, `name`…) instead of the raw
      message (DeepSeek rejects `reasoning_content` in input; other
      providers may reject `reasoning`, `annotations`…). Default: raw
      (needed by OpenRouter for `reasoning_details`).
      → `assistantMessages`: `"raw"` | `"standard"`.
- [x] Optional: name of the max tokens field (`max_tokens` default, or
      `max_completion_tokens`, required by recent OpenAI models).
- [x] Unit tests of the request body for each option.
- [x] If the user provides a key for another provider (e.g. Groq free
      tier): one short real test, results recorded here.

Groq results (2026-11-28, `openai/gpt-oss-120b`, 3 chat requests + 1
/models, fixtures `mock/fixtures/groq-*.real.json`):
- `session_id` rejected: HTTP 400 `property 'session_id' is unsupported`
  (`invalid_request_error`). Works with `"sessionIdField": null`.
- Raw assistant messages (with `reasoning`) accepted on the next turn:
  `assistantMessages` can stay `"raw"`. `max_tokens` accepted.
- Answer: `message.reasoning` (displayed like OpenRouter's), usage without
  `cost` (plus Groq timings), `x_groq`, `usage_breakdown`. Rate limit
  headers `x-ratelimit-*` (free tier seen: 8000 tokens/min).
- `/models` is rich, with other field names than OpenRouter: name,
  `context_length`/`context_window`, `max_completion_tokens`, top-level
  `input_modalities`/`output_modalities` (audio/speech models), pricing
  as OpenRouter strings, `supported_sampling_parameters`,
  `supported_features` (tools, reasoning). `normalizeModel` now reads
  these; transcription/speech models are left out. Reasoning effort is
  not offered for Groq (no efforts listed, Groq expects
  `reasoning_effort`, not `reasoning.effort`); `extraBody` can set it.
- Cost was "unknown": `computeCost` from model prices had never been
  wired (OpenRouter always returns `usage.cost`). Fixed: chat.js passes
  `tokenPricing(model)`; verified with the mock (`#nocost`), not with a
  further real request.
- Local config used: `config.groq.local.json` (git-ignored), launch
  configuration `app-groq` (port 3002, data in `data-groq/`).

Packaging (second part):
- [x] `README.md`: purpose, install, config, mock, accessibility notes,
      and a "Compatibility" section: tested (OpenRouter), expected to work
      with reduced features (other OpenAI-compatible endpoints: what is
      missing), settings to use per provider (options above), out of scope
      (native Anthropic / Gemini APIs, Azure OpenAI).
- [x] `LICENSE`: AGPL-3.0-or-later (user choice), official text from gnu.org.

**Done when**: the options are tested (unit tests), and a fresh clone can
be installed and started by following the README.

### Step 18 — Code blocks

User request (2026-11-28): show the language of a code block and a button
to copy it to the clipboard.
- [x] markdown-it `fence` and `code_block` rules (all rendered Markdown:
      user and assistant messages, reasoning) wrap the `<pre>` in
      `<div class="code-block">` with a header placed **before** the code:
      a visible label "Code python" (first word of the info string, as
      written and escaped; "Code" when none) and a "Copy" button whose
      accessible name includes the language ("Copy python code").
- [x] The button is shown only with JavaScript (same `js` class switch as
      the suggested replies); app.js copies the `<code>` text content and
      announces "Code copied" (or the failure) through `announce()`.
- [x] ```` ```buttons ```` blocks keep their behaviour (the source code
      block kept for pages without JS also gets the header).
- [x] Strings in both locales; unit tests of the rendered HTML (with and
      without language, escaping of a hostile info string).

**Done when**: with the mock (`#code`-style keyword or a fenced block in a
user message) code blocks show their label and the button copies exactly
the code; tests pass.

### Step 19 — Branch a conversation

User request (2026-11-28): in the message options, create a branch /
duplicate the conversation from a message.
- [x] In "Details of message N": a button "Create a branch from message
      N", in a small POST form (`POST /c/<id>/branch`, hidden `index`),
      so it works without JavaScript.
- [x] Server (`chat.js`): new conversation (new UUID, so a new session
      id) holding a deep copy of messages 1..N, the settings and the system
      prompt snapshot; title = original title + localised " (branch)"
      (user agreed; can be renamed); `createdAt`/`updatedAt` = now (top of
      the list). The original conversation is unchanged, even with a
      pending job (only stored messages are copied).
- [x] Redirect to the new conversation (last page). With JS, app.js sets
      the sessionStorage flash "Branch created: «title»" before the form
      submits normally.
- [x] Branching from a **user** message: the copy ends with a user message
      without answer, so the existing rule applies (removed on display, its
      text put back in the textarea): this is the way to "edit and resend".
      Document it in the README.
- [x] Invalid index / unknown conversation: 404 / 400 page. Tests
      (chat.test.js, pages.test.js).

**Done when**: branching at an assistant message and at a user message
gives the expected messages in the new conversation, the original is
unchanged, the sidebar lists the branch first; tests pass.

### Step 20 — File attachments

User request (2026-11-28): attach any kind of file to the prompt (text,
images, PDF, Word/Excel, audio, video…), according to what the model
supports. Limit: 5 MB per file, server option.

Request format (OpenAI-compatible content parts, as accepted by
OpenRouter; the user message `content` becomes an array when it has
attachments):
- text files (`text/*`, JSON, XML, source code… or any valid UTF-8 without
  NUL bytes): a `text` part "File: name" + fenced content, so every text
  model can read it;
- images: `image_url` with a `data:` URL (modality `image`);
- PDF and other documents (Word, Excel…): `file` part
  `{filename, file_data: data URL}` (modality `file`). Few providers read
  Office formats natively: if rejected, the provider error is displayed
  as usual (server-side text extraction possible later, not planned:
  it would add dependencies);
- audio: `input_audio` `{data, format}` (modality `audio`);
- video: `video_url` with a `data:` URL (modality `video`).

Tasks:
- [x] Config: `maxAttachmentSize` (default 5 MB) and `maxAttachments` per
      message (default 10), in `DEFAULTS`, validation, `config.example.json`.
- [x] Storage interface: attachments as separate files (not inside the
      conversation JSON), e.g. `saveAttachment`, `getAttachment`,
      `deleteAttachments(conversationId)`, `copyAttachments` (branch).
      Uploads before the first message go to a pending area; orphans older
      than a day are removed at startup.
- [x] Upload: `POST /attachments` with the raw file body (`express.raw`
      limited to `maxAttachmentSize`, name in a header), returns
      `{id, name, type, size, kind}`; errors (too big, too many) shown
      next to the file field. Done on selection, so errors come at once.
- [x] UI (JS only, like sending): native `<input type="file" multiple>`
      with a visible label near the prompt, then a list "Attached files
      (N)": name, type, size, a "Remove «name»" button each; announcements
      through `announce()`. Files whose kind the selected model does not
      accept (from `input_modalities`; unknown modalities = allowed) are
      marked in the list and sending is refused with an explanation;
      changing the model re-checks.
- [x] `send` carries attachment ids; the stored user message gets
      `attachments: [{id, name, type, size, kind}]`; content parts are
      built in `buildRequestBody()` from stored files on every request
      (attachments are re-sent each turn, like the text: noted in the
      README, cost).
- [x] Display in the user message: list of attached files (download link
      `GET /attachments/<conversation>/<id>`, size), images shown small
      with `alt` = file name. Copy button unchanged (text only).
- [x] Stop / error / interrupted request: the attachments go back to the
      list next to the textarea with the text.
- [x] Deleting a conversation deletes its attachments; branching (step
      19) copies them.
- [x] Mock: content arrays accepted; keyword `#attachments` answers with a
      summary of the received parts; a mock model with image, file, audio
      and video modalities; small sample files in `mock/fixtures/`.
- [x] Tests: storage, upload limits, request body per kind, modality
      check, display.

**Done when**: with the mock, a text file, an image, a PDF and an audio
file can be attached, removed, sent, displayed and downloaded; a too big
file and an unsupported kind are refused with a clear message; tests pass.
One short real request with an image on a free vision model, only if the
user agrees.

### Step 21 — Generated files and code block improvements

User request (2026-11-29): let the model send generated files to
download (scripts, small programs, images, audio…; important for models
generating images, PDF or audio), and improve code blocks (collapsible,
download button; question about syntax highlighting).

What Chat Completions can actually return (OpenRouter docs read on
2026-11-29: the image generation page now only documents the separate
`POST /api/v1/images` endpoint; the `/models` list still shows chat
models with `image` output (Gemini image models, GPT-5 image…), so the
`modalities` + `message.images` form is implemented, tolerant of the
answer shape; audio output requires `stream: true` and `pcm16`):
- **Images**: models with `image` in `output_modalities` answer
  `message.images: [{type: "image_url", image_url: {url: "data:image/png;base64,…"}}]`
  when the request has `modalities: ["image", "text"]` (image-only models:
  `["image"]`). No streaming needed.
- **Audio**: OpenAI-style `modalities: ["text", "audio"]` + `audio: {voice,
  format}`, answer `message.audio: {id, data (base64), transcript,
  expires_at}`. To verify: which OpenRouter models support it, and whether
  audio output requires streaming (if so: out of scope for now, we do not
  stream; record it).
- **Text files** (scripts, programs, CSV, SVG source…): only as text, in
  code blocks: covered by the code block download button (part B), with a
  file name convention in the info string.
- **PDF and other binary files**: no Chat Completions model returns them
  directly; this needs tools (code execution) or a provider-specific
  feature. Out of scope (see "Tools / function calling"); say so in the
  README.

Part A — generated files:
- [x] Request: send `modalities` only when the selected model lists
      `image` in its output modalities (`requestModalities()` in chat.js,
      `buildRequestBody()`). Deviation: audio is never asked for
      (OpenRouter needs streaming), and image-only models stay unlisted
      (the docs say they are served only by the Images API).
- [x] Storage: generated files saved through the storage interface, next
      to the attachments of the conversation (`attachments/<conversation>/`,
      same download route, same nosniff / CSP sandbox headers; raster
      images inline, everything else `attachment`). The stored assistant
      message keeps references `generated: [{id, name, type, size, kind}]`
      instead of the base64 data (conversation JSON stays small); data
      URL types whitelisted (PNG, JPEG, WebP, GIF; WAV, MP3, OGG…), size
      limit `maxGeneratedFileSize` (config: `DEFAULTS`, validation,
      `config.example.json`). File names: `image-N.png`, `audio-N.mp3`.
- [x] Re-sending: for multi-turn image editing the provider needs the
      previous images. Option `resendGeneratedFiles` (default true, user
      choice; README: cost), the `images` field rebuilt
      from the stored files in `buildRequestBody()` (raw mode only;
      standard mode drops it). Audio: re-send the transcript as content
      (the `audio.id` expires).
- [x] Display after the answer content: "Generated files (N)" list, like
      the attachments of user messages: download link, kind, size; images
      shown with `alt` = "Generated image N" (the model gives no
      description; the answer text is right before it), audio in a native
      `<audio controls>` with its transcript in a `<details>`.
- [x] Branch copies them, deleting a conversation deletes them, totals
      unchanged (image tokens are already in `usage`).
- [x] Mock: a mock model with image (and audio) output; keywords `#image`
      (returns a small PNG fixture), `#audio` (small WAV fixture).
- [x] Tests: request body (`modalities` only for capable models,
      re-sending), storage of generated files, data URL whitelist and size
      limit, display.

Part B — code blocks:
- [x] Each code block (fenced or indented, content and reasoning) becomes
      `<details class="code-block">`; `<summary>` = "Code python, 42
      lines" (label + line count; "Code, 3 lines" without language). The
      Copy and Download buttons sit right after the summary, inside the
      details (never inside `<summary>`: no interactive content there).
- [x] Open by default when the block has at most `codeBlockOpenLines`
      lines (server option, default 20, user choice; `0` = always
      collapsed), else collapsed. Works without JavaScript (native details).
- [x] Download button (JS only, like Copy; user agreed, no server
      route): Blob + temporary `<a
      download>`; file name = second word of the info string when it looks
      like a file name (```` ```python hello.py ````, also `file=hello.py`),
      else `code-<message N>-<k>.<extension>` from a small language →
      extension map (python → py, javascript → js, bash/sh → sh,
      unknown → txt). Visible text "Download", accessible name "Download
      python code (hello.py)"; announcement through `announce()`.
- [x] ```` ```buttons ```` blocks: the source block kept for pages without
      JS gets the same structure.
- [x] README: ask the model to put the file name after the language
      (no example prompt added).
- [x] Strings in both locales; tests of the rendered HTML (open /
      collapsed threshold, line count, file name parsing, hostile info
      string).

Part C — syntax highlighting (included, user decision 2026-11-29):
- [x] Server-side with highlight.js through markdown-it's `highlight`
      option (one dependency, no client build), only when a language is
      given and known to highlight.js (auto-detection is unreliable);
      server option `syntaxHighlight` (default on; `DEFAULTS`,
      validation, `config.example.json`).
- [x] `role="text"` on the highlighted `<code>` element so VoiceOver
      reads a line as one piece instead of stopping at each `<span>`
      (user tested: no effect with JAWS / NVDA as long as it is put on a
      non-semantic element such as div / pre / code, never on a button,
      field, heading…).
- [x] Colour theme in `styles.css` (own CSS, no theme file from a CDN),
      contrast at least 4.5:1 against the code background in light and
      dark mode; colour carries no information of its own.
- [x] Copy/Download keep using the text content (unchanged code).
- [x] Tests: highlighted HTML for a known language, plain escaped code
      for an unknown one or with the option off, hostile content still
      escaped.

**Done when**: with the mock, an image (and audio, if supported) answer is
stored as files, displayed, downloadable, re-sent on the next turn and
copied by a branch; code blocks are collapsible with the right default
state, highlighted when a known language is given, and the downloaded
file has the right name and exact content;
tests pass. One short real image generation request on a free model, only
if the user agrees and one exists.

Result (2026-11-29): done with the mock (`#image`, `#badimage`, `#audio`)
and in the browser pane (light and dark mode); 165 tests pass. Generated
files reuse the attachment storage (`saveAttachment` + `claimAttachments`,
`attachmentIds()` includes `generated`, so branch / delete / clean-up
work unchanged); answers keep `droppedFiles` (count) when a file was
refused, shown as a notice. Code highlighting colours have a contrast of
at least 5.7:1 in both modes. Not done: a real image request (no free
image model in the last /models list; needs the user's agreement).

### Step 22 — Server-side streaming (and audio output)

User request (2026-11-30): use `stream: true` upstream now, before the
titles and the tools. Reasons: a long or local (slow) generation no
longer hits the request timeout (the timeout becomes an inactivity
timeout: data keeps arriving, including OpenRouter's keep-alive
comments, so a 10-minute answer is fine), and models generating audio
become usable (OpenRouter returns audio only when streaming). The
browser still receives one complete answer, exactly as today: nothing
changes for the user interface (progressive display in the browser is
step 23, done right after this one: the user wants streaming finished
before the tools). User decisions (2026-11-30): partial answers dropped
by default, configurable; "time to first token" stat wanted; free
requests on OpenRouter and Groq allowed for these streaming steps (audio
and image generation tested later with a paid model).

Tasks:
- [x] Config (`DEFAULTS`, validation, `config.example.json`, README):
      `stream` (default `true`; `false` keeps today's non-streaming
      path, for a provider that misbehaves), `streamUsage` (default
      `true`: sends `stream_options: {include_usage: true}`, needed by
      OpenAI / Groq to get the usage in the last chunk; `false` for a
      server rejecting it). `requestTimeoutSeconds` keeps its name and
      default (300) but means, when streaming, "no data received for N
      seconds" (first byte included: a local server may process a long
      prompt for minutes before the first token); new
      `maxRequestSeconds` = total cap (default 3600, `0` = none). Both
      timeouts give the same `timeout` error as today, the message names
      which one. `stream` / `stream_options` from `extraBody` are
      overridden.
- [x] SSE reader in `llm.js` (no dependency): native `fetch` body read
      as a stream, `TextDecoder` in streaming mode (a UTF-8 character
      may be split between chunks), lines split on LF / CRLF, `data:`
      lines joined per event, comment lines (`: OPENROUTER PROCESSING`)
      only reset the inactivity timer, `data: [DONE]` ends, invalid
      JSON in one event = `invalid_response` error. The stop button
      aborts the read as today (closing the connection also stops the
      generation and its billing at most providers).
- [x] Message reassembly (`server/stream.js`, pure functions, tested):
      the chunks' `choices[0].delta` are merged into one message of the
      same shape as a non-streamed `choices[0].message`, so storage,
      re-sending (`raw` mode), display, totals and generated files work
      unchanged. Rules: string fields concatenated (`content`,
      `reasoning`, `refusal`…); `tool_calls` merged by `index` (`id`,
      `type`, `function.name` set once, `function.arguments`
      concatenated: needed by step 25); `reasoning_details` merged by
      `index` (text fields concatenated, other fields such as
      `signature` / encrypted `data` kept as received: OpenRouter needs
      them back unchanged); `images` appended; `audio` (`data`
      base64 concatenated, `transcript` concatenated, `id`, `format`,
      `expires_at` kept); other arrays appended, other scalars last
      value wins; `role` defaults to `assistant`. Top level: `id`,
      `model`, `provider` from the first chunk carrying them,
      `finish_reason` from the last, `usage` from the chunk carrying it
      (usually the last, with empty `choices`).
- [x] Errors while streaming: HTTP error before the stream = unchanged
      handling (JSON body); an SSE event with `error` (OpenRouter sends
      it after an HTTP 200, with `finish_reason: "error"`) = `provider`
      error; connection closed without `[DONE]` nor `finish_reason` =
      `network` error ("answer interrupted"). A server answering plain
      JSON despite `stream: true` is accepted.
- [x] Verification against real answers: capture with
      `tools/capture-fixtures.js` (new `stream` command) one streamed
      answer with reasoning from OpenRouter's free model and one from
      Groq (2 short requests, with the user's agreement), stored as
      `mock/fixtures/*-stream.real.txt` (raw SSE text); a test replays
      them and compares the reassembled message with the non-streamed
      fixtures of the same models (same fields, same types).
      Deviation: saved as `mock/fixtures/*chat-stream-success.real.json`
      (request + raw SSE text in `sse`), not `.txt`.
- [x] Audio output (moved here from "Later"): `audio` in the model's
      output modalities → `modalities: ["text", "audio"]` and `audio:
      {voice, format: "pcm16"}` (config `audioVoice`, default `alloy`;
      `audioFormat` default `pcm16`), only when streaming is on. PCM16
      (24 kHz mono, little-endian, OpenAI's format) wrapped in a WAV
      header (`server/generated.js`, `pcm16ToWav()`), stored and
      displayed like today's generated audio (`<audio controls>` +
      transcript). Re-sent as its transcript (unchanged rule).
- [x] Mock: `stream: true` supported (instead of the 400 error): the
      same answers sent as SSE chunks (content split in small pieces,
      reasoning first, usage in a last chunk with empty `choices` when
      `stream_options.include_usage`), keep-alive comments every
      second while waiting; `#slow` streams slowly (stop works
      mid-stream), new keywords `#stall` (stops sending mid-answer:
      inactivity timeout), `#streamerror` (error event after some
      content), `#cut` (connection closed without `[DONE]`); `#audio`
      streamed as PCM16 chunks; `#tool-*` (step 25) will stream
      `tool_calls` deltas.
- [x] Partial answer on stop / error / timeout (user decision): config
      `keepPartialAnswer` (default `false` = today's rule: the user
      message is removed, its text and files go back near the prompt).
      `true`: when some content (or reasoning) already arrived, the user
      message stays and the partial answer is stored with `incomplete:
      "stopped" | "error"` (+ usage / cost when known); shown with a
      notice "Incomplete answer (stopped)" / "(error: …)" before its
      content; the error itself is displayed as today (never stored).
      Re-sent next turn as `{role, content}` only (an unfinished
      `reasoning_details` signature or `tool_calls` could be refused).
      Nothing arrived yet = today's rule in both modes.
- [x] Stats (user decision): duration unchanged (whole request); new
      `firstTokenMs` = time until the first delta with content,
      reasoning, audio or tool calls (keep-alive comments and role-only
      deltas do not count); shown as "Time to first token" in the
      message details stats list (only when known, i.e. streamed).
- [x] Tests: SSE parsing (split lines, split UTF-8 characters, CRLF,
      comments, `[DONE]`), reassembly rules (each field kind),
      inactivity and total timeouts, stop mid-stream, error event,
      interrupted stream, `stream: false` path unchanged, audio WAV
      header, replay of the real fixtures.
- [x] CLAUDE.md decision "No streaming" updated; README (options,
      audio).

**Done when**: with the mock and `stream: true`, answers (content,
reasoning, suggested replies, images, audio) are stored and displayed
exactly as without streaming; a slow answer streamed for longer than
`requestTimeoutSeconds` succeeds; `#stall` gives the inactivity timeout;
stop mid-stream works; `#streamerror` and `#cut` give clean errors;
`stream: false` still works; `keepPartialAnswer` both ways; the time to
first token is shown; the real fixtures replay to the same message
shape; tests pass. Short real requests on OpenRouter and Groq (free,
allowed by the user). Real audio later with a paid model.

Result (2026-11-30): done. Real streams captured (OpenRouter free model
routed to Nvidia, Groq gpt-oss-120b): OpenRouter sends one keep-alive
comment and usage in the last chunk; Groq adds `channel: "analysis"`
to reasoning deltas (dropped) and usage in an extra chunk with empty
`choices`; both replay to the non-streamed message shape. Mock streams
(`--keepalive`, `--chunk-delay`; `#stall`, `#streamerror`, `#cut`,
PCM16 `#audio`). New `test/stream.test.js`; 185 tests pass. Checked
in the browser pane (mock): streamed answer with reasoning and files,
time to first token in the details, stop mid-stream. One real streamed
request each on OpenRouter and Groq through the app client. Not done:
real audio (paid models, later).

### Step 23 — Progressive display in the browser

Follow-up of step 22, done right after it (user decision 2026-11-30:
finish streaming before the tools). User answers (2026-11-30): replace
the block by the stored message at the end (first try; if it disturbs
reading, keep the shown blocks and only add the rest); with
`streamToBrowser` the focus never moves to the answer; no announcement
when the answer starts (the heading appearing is enough); one update
per second at most (first try, may be slowed down).

- [x] Config `streamToBrowser` (default `false`; needs `stream`) and
  `streamToBrowserIntervalMs` (default 1000): `DEFAULTS`, validation,
  `config.example.json`, README. Off = exactly the step 22 behaviour.
  Later maybe a per-user preference (with `focusOnAnswer`, see "Later").
- [x] Complete blocks: `renderCompleteBlocks(text, options, from)` in
  `markdown.js`: every top-level block but the last one (an unclosed
  fence runs to the end, so it stays last), each rendered with the
  tokens of the whole text (same options, same code block numbering).
- [x] `llm.complete(request, signal, {onProgress})`: called with the live
  rebuilt message after each read bringing output.
- [x] `chat.js`: live state per conversation; publishes `partial
  {conversationId, index, content: {start, blocks}, reasoning: {start,
  blocks}}` at most every interval and only when blocks were completed
  (rendered once per language); never after the answer;
  `chat.liveAnswer(id, ctx, 'blocks' | 'html')` for `hello` (`state.live`)
  and for a page rendered during the answer.
- [x] Display: `#answer-in-progress` at the end of `#messages`, H2 "N.
  Assistant, answer in progress", reasoning `<details>` "Reasoning (in
  progress)" (hidden until it has a block), content; `data-blocks`
  counts the blocks shown; app.js only appends the missing ones (page
  render, `partial`, `state` after a reconnection). No live region, no
  `aria-busy`, no focus move, no scrolling. Only on the page the answer
  belongs to.
- [x] End: the block is removed and the stored message inserted (same
  announcement); stop / error / interrupted: the block is removed.
  Focus inside the removed block (e.g. a copy button) goes to the new
  message heading (answer), the error heading or the prompt (stop).
- [x] `streamToBrowser` forces `focusOnAnswer: "never"` (client config).
- [x] Mock: `#slow` streams 16 characters every `--slow-chunk-delay` ms
  (default 300, about 50 characters per second); reasoning in 3
  paragraphs, streamed in small pieces; default `--slow` 5000 ms.
- [x] Tests (`test/live.test.js`): block splitting and numbering,
  pushes contiguous / throttled / identical to the final rendering,
  nothing after the answer, stop, option off, live markup, page
  rendered during the answer, focus rule; config errors.
- [x] Browser check with the mock: blocks appended, first paragraph node
  kept until the end, focus left in the prompt, "Answer received"; page
  reloaded during the answer shows the blocks so far and goes on; stop.
- [x] User test with JAWS 2027 + Chrome (2026-11-30): the virtual cursor
  never jumped while blocks were appended; replacement at the end and
  1 s interval kept as they are. NVDA / VoiceOver still to try.
- [x] Fix found while testing (#audio): just after an `<audio>` element
  is displayed, Chrome names it "Unable to play media" (file not loaded
  yet) and JAWS kept that text ("Start of group Unable to play media")
  although the player worked. app.js sets the aria-label again once the
  metadata is loaded (`setupMediaNames`), so Chrome recomputes the name.

Done when: the boxes above are ticked, the user test included.

### Step 24 — Generated titles

User request (2026-11-29): optionally generate the title of a new
conversation from its first message with a small model, instead of the
first words. The first-words title (`makeTitle`) stays: it is the
immediate title, the fallback and the only one when the option is off.
User decisions (2026-11-29): request after the first answer; no
announcement, but the H1 and `<title>` must be updated correctly; cost
added to the totals; a "Generate a title" link in the options menu.

Tasks:
- [x] Config (in `DEFAULTS`, validation, `config.example.json`):
      `titleModel` (`null` = feature off, default), `titleMaxTokens`
      (default 30), `titleExtraBody` (e.g. to turn reasoning off:
      reasoning models may spend all tokens thinking and return no
      content). Same provider, key and compat options as the chat.
      The instruction sent to the title model is fixed in the code
      (English: "a title of at most N words in the language of the
      message, no quotes, no final punctuation"), not a UI string.
- [x] Flow: the conversation gets the first-words title at once
      (unchanged); after the first answer is stored, a title request
      runs in the background, outside the job manager (never blocks
      sending, stop or the busy state; the next message can be sent
      meanwhile). Sent: the first user message text only (attachments:
      their names), truncated to a few thousand characters.
- [x] Result cleaning: first line only, quotes / Markdown / final
      punctuation removed, spaces collapsed, capped at `maxTitleLength`
      and the 80-character cap of automatic titles; empty or failed
      result = keep the current title (logged, never shown as an error).
- [x] Never overwrite a title the user chose: the conversation records
      `titleSource: "words" | "model" | "user"` (rename sets `user`;
      branch keeps the original's title and source; missing = `words`).
      The automatic generation applies its result only while the source
      is still `words`, checked under the conversation lock when the
      result arrives.
- [x] Applying it goes through the rename path (`renamed` ws message:
      sidebar link, options label, H1 `#conversation-title` and
      `document.title` in every tab, `applyRename()` in app.js) without
      moving the focus, without announcement, without changing
      `updatedAt`. Check: tab still on `/` when the answer arrives, an
      open rename dialog (its field is not changed under the user),
      pages rendered later get the new title from the server.
- [x] Cost: the title request's usage and cost stored in the
      conversation (`titleUsage`, summed over generations), added to
      the totals cost (not to answers, tokens or context); totals
      refreshed (`totals` ws request) when a title arrives.
- [x] "Generate a title" link in the conversation options menu (only
      when `titleModel` is set): without JavaScript a POST form (page
      like the rename page, redirect to `return`); with JavaScript
      posted with fetch, status announced ("Generating the title…",
      then "Title: …" or the error, through `announce()`, since the
      user asked for it). Always applies its result (sets
      `titleSource: "model"`), from the first user message as above.
- [x] Mock: the title request is recognised (its instruction) and
      answered with a short fixed title built from the message;
      keyword `#titlefail` makes it fail, `#titleslow` delays it.
- [x] Strings in both locales; README (option, cost, recommended small
      non-reasoning model).
- [x] Tests: cleaning, fallback, user rename wins (also a rename while
      the request runs), option off = no request, cost in the totals,
      menu link and route with and without JS.

Implementation notes (2026-11-30): `server/titles.js` (instruction,
`cleanTitle`, `createTitler`); built-in instruction in English, the first
message sent between `<message>` tags as data, and an explicit title
request in it ("Title: XYZ", "Set XYZ as the title", "Définis XYZ comme
titre") is followed (user request: ChatGPT ignores such requests). Added
`titleSystemPrompt` (null = built-in, `{words}` = `titleWords`);
`titleMaxTokens` default 60 (an explicit title may be long);
`titleExtraBody` merged over `extraBody`. The title request is never
streamed and sends no session id. Usage stored in `titleUsage`
`{requests, promptTokens, completionTokens, cost, costUnknown}` (a
failed request has no usage: not counted). Totals: own line "Title
generation: N requests, cost". Mock: also `#titleempty`, `#titlemd`.

**Done when**: with the mock, a new conversation first shows the
first-words title, then after the answer the generated title in the
sidebar, H1 and `<title>` of every open tab, focus unchanged; a rename
before the title arrives is kept; "Generate a title" works with and
without JavaScript; with `titleModel: null` no request is made and the
link is absent; a failed title request keeps the title; the totals
include the title cost; tests pass. One short real request, only if the
user agrees.

### Step 25 — Tool loop and workspace file tools

User request (2026-11-29): a file storage space and agent tools to list,
read and write files in it: a memory shared between conversations, and
long Markdown documents written by the model that the user can download
or work on at the same time. No advanced coding features. Split in two
steps (user decision): this step = tool loop + tools + workspace
storage; step 26 = pages to manage the workspace.

How other chat apps do it (for reference): the tools are simple, the
work is around them. The Claude API "memory" tool gives a `/memories`
directory with view / create / str_replace / insert / delete / rename
commands; Claude Code's Read / Write / Edit (exact string replacement)
are the same idea. ChatGPT canvas uses create / update (pattern
replacement) on one document; its memory is a list of short notes
injected into the context. What matters: an edit tool (rewriting a
long document costs all its output tokens and hits the output limit;
long documents are written in parts), reading in parts, telling the
model that the space exists, a bounded tool loop (each round is a
request: quota, cost), names confined to the space, and clean failures
when the user changed a file meanwhile.

User decisions (2026-11-29): one shared workspace, max file count and
total size in the config from the start; flat list (folders maybe
later); per-conversation setting off / read only / read and write,
inherited by new conversations like the other settings; after an error
or stop, finished rounds are kept; no file list in the system prompt
(the model calls `list_files` itself); rename and delete offered, no
version history.

Tasks:
- [x] Workspace storage through the storage interface (`listFiles`,
      `getFile`, `saveFile`, `appendFile`, `renameFile`, `deleteFile`),
      stored under `<dataDir>/workspace/`, never read directly by other
      modules. Each file has a version (content hash) returned by reads,
      for the conflict checks of step 26. Writes serialised (one lock
      for the workspace). Every function takes a workspace id
      ("default" for now) so step 29's projects need no migration.
- [x] Names: flat, letters (any script), digits, space, `-_.`, one
      extension from a whitelist; no `/`, `\`, `..`, leading dot,
      control characters, reserved Windows names; case-insensitive
      uniqueness (Windows). Two kinds (user decision 2026-12-01: images
      and audio too, to avoid downloading / uploading them again):
      text (`.md`, `.txt`, `.json`, `.csv`, `.html`, `.xml`, `.yaml`,
      `.yml`, `.svg`…, UTF-8) and binary (`.png`, `.jpg`, `.jpeg`,
      `.webp`, `.gif`, `.wav`, `.mp3`, `.ogg`, `.flac`, `.pdf`). SVG is
      text (readable and editable by the model); it is served only as a
      download or in `<img>` (never as a page of our origin: it may
      contain scripts). The text tools refuse binary files with a clear
      message ("photo.png is an image: it cannot be read as text").
- [x] Config (`DEFAULTS`, validation, `config.example.json`):
      `maxWorkspaceFiles` (default 100), `maxWorkspaceSize` (total,
      default 100 MB), `maxWorkspaceFileSize` (default 10 MB),
      `maxToolRounds` (default 10), `maxToolReadChars` (what one
      `read_file` returns, default 50 000), `maxSearchResults` (default
      50).
- [x] Setting `workspaceAccess` (user decision 2026-12-01): `none`
      (default) | `read` | `write`, stored in the conversation settings
      and the last settings (new conversations inherit it). In the
      generation parameters dialog / page, in a fieldset "Access"
      (radio buttons; step 27 adds web and conversations to it); the
      "Parameters: summary" link names the accesses given. Offered only
      when the selected model supports tools (`model.tools`); when it
      does not, tools are not sent (the stored value is kept, like
      parameters).
- [x] Tools (OpenAI function format, English descriptions; only
      `list_files`, `read_file`, `search_files` in `read` mode):
      `list_files {pattern?}` → names, kinds, sizes, dates, and the
      limits left; `pattern` = simple glob (`*`, `?`, case-insensitive);
      `read_file {name, offset?, limit?}` → lines from offset (1-based),
      total line count, truncated at `maxToolReadChars` with a note;
      `search_files {query, regex?, pattern?}` → matching lines of the
      text files (name, line number, line shortened), at most
      `maxSearchResults` with a note; `regex: true` = JavaScript regular
      expression (invalid one = error result; time-bounded: lines of
      limited length, no catastrophic pattern can block the server for
      long), otherwise case-insensitive plain text;
      `write_file {name, content}` → create or replace;
      `append_file {name, content}`;
      `edit_file {name, old_text, new_text, replace_all?}` → exact
      match; without `replace_all` it must be unique (error otherwise),
      with it every occurrence is replaced and the count returned;
      `rename_file {name, new_name}`, `delete_file {name}` (both work on
      binary files too).
      `get_datetime {}` → current date, time and time zone of the
      server (user decision: the date is available as soon as one
      access is given; step 27 uses OpenRouter's `openrouter:datetime`
      instead when available).
      Results: short JSON; errors as text the model can act on ("file
      not found", "old_text found 3 times", "limit reached: 100 files").
      Invalid JSON arguments = error result, not a crash.
- [x] Short fixed paragraph appended to the system prompt sent upstream
      (not to the stored snapshot) when tools are sent: there is a
      persistent workspace shared between conversations, call
      `list_files` to see it, read relevant files before answering,
      write long documents in parts (`write_file` then `append_file`),
      prefer `edit_file` for changes. No file list (user decision).
- [x] Tool loop in the job (`chat.js` / `llm.js`): when the answer has
      `tool_calls`, run them in order, store the assistant message
      (raw, with `tool_calls`) and one `role: "tool"` message per call
      (`tool_call_id`, content = result; our metadata: tool name, short
      summary, error flag), request again; at most `maxToolRounds`
      rounds, the last one sent with `tool_choice: "none"` so a text
      answer comes back. Stop is checked between rounds and between
      tool calls. Each round is stored as soon as it is done (a page
      rendered meanwhile shows the rounds done so far plus the waiting
      state).
- [x] `assistantMessages: "standard"` already keeps `tool_calls` /
      `tool_call_id`; check Groq-style answers too.
- [x] Error / stop after at least one finished round: the user message
      and the finished rounds are kept (user decision), the error or
      stopped notice is shown as today, the text is not put back in the
      textarea. Without any finished round: unchanged rule (message
      removed, text and attachments put back). A conversation may then
      end with a `tool` message: the next request must still be valid
      (check with the mock and once for real); the interrupted-request
      repair on display must not remove these rounds.
- [x] Display: one displayed message per exchange (decision: group for
      display, keep separate in storage): H2 "N. assistant, date" for
      the group, reasoning, a collapsed `<details>` "Actions (3)" before
      the content, one line per tool call ("Listed the files", "Read
      memory.md, lines 1–40", "Wrote notes.md (12 KB)", "Edit of
      plan.md failed: text not found"), then the final content and the
      details block with summed tokens / cost / duration and the number
      of requests. Message numbering, pagination (`messagesPerPage`),
      branch indexes and totals count displayed messages; check every
      user of message indexes (`renderMessageAt`, pagination, branch,
      totals, copy source).
- [x] Branch copies the rounds (workspace files are shared, not copied).
- [x] Live notification `workspace` (published to all sockets) when a
      file changes, for step 26's pages (no UI yet).
- [x] Mock: a model with `tools`; keywords `#tool-list`, `#tool-read`,
      `#tool-write`, `#tool-append`, `#tool-edit`, `#tool-rename`,
      `#tool-delete`, `#tool-error` (bad arguments), `#tool-loop`
      (never stops: round limit) answering with `tool_calls`, then a
      final text answer summarising the tool results once they come
      back; `#slow` still works per round (stop between rounds).
- [x] Strings in both locales; README (what the tools do, cost: one
      request per round, shared workspace, no undo of deletions).
- [x] Tests: name validation and confinement, limits, each tool and its
      errors (binary files refused by the text tools, glob, search with
      and without regex, invalid regex, replace_all), read modes,
      get_datetime only with an access, loop and round limit, stop between rounds,
      error after a finished round, display grouping, numbering and
      pagination, branch, totals.

**Done when**: with the mock and a tools model, the model lists, reads,
writes, appends, edits, renames and deletes workspace files through tool
calls in `write` mode, only lists, searches and reads in `read` mode,
and gets no tools in `none` mode or with a model without tools; actions are listed in
the answer; the round limit and stop work; an error after a round keeps
the rounds; a new conversation inherits the setting; tests pass. One
short real request on a free model supporting tools, only if the user
agrees (each round uses quota).

### Step 26 — Workspace page

Pages for the user to manage the workspace of step 25. Scope revised
with the user (2026-12-01): no view or edit page in the app (a file is
edited by downloading it and uploading it again under the same name),
no file type restriction, and every file attached in a conversation is
also saved to the workspace. Links from the Actions list, attaching a
workspace file and "Save to my workspace" moved to step 28.

- [x] Any file type in the workspace (user decision): names keep the
      safety rules (flat, no path or control characters, no Windows
      forbidden character `<>:"/\|?*`, no leading dot, no `..`, not a
      reserved Windows name) but any extension (or none) is accepted.
      Kinds from the extension: text, image, audio, video, pdf, other;
      an "other" file whose content is UTF-8 text (no NUL byte) is
      readable and editable by the text tools; the rename kind rule is
      dropped. Uploaded names are cleaned into valid ones
      (`toWorkspaceName`).
- [x] Every file attached in a conversation (`POST /attachments`) is
      also written to the shared workspace, whatever the access setting;
      a file with the same name (case-insensitive) is replaced without
      asking. The message keeps its own copy (attachment storage, so
      past messages are re-sent unchanged). The attachment list says
      when a workspace file was replaced, or why the file could not be
      saved there (limits); the attachment works anyway.
- [x] `/files`: H1 "Files", space used against the limits, upload
      (JavaScript only, like attachments: several files, same name =
      replaced), list (pagination, sorted by name): name link (Open)
      and info (kind, size, date), menu `<details>` "Options for
      «name»" with Open / Download / Rename / Delete. "Files" link in
      the header.
- [x] Open (`/files/<name>`): shown by the browser. Text (and "other"
      text) as `text/plain; charset=utf-8` (Markdown and HTML show
      their source; non-UTF-8 text decoded as Windows-1252); images
      (SVG included), audio, video with their type; all with
      `nosniff` and the CSP sandbox, except PDF (the browser viewer does
      not work in a sandbox; to check); other binary files downloaded.
      Download (`/files/<name>/download`): always `attachment`.
- [x] Rename / delete: modal dialogs with JavaScript (error in the
      dialog, "exists" refused), pages without, like the conversations.
- [x] Live: a `workspace` push shows a notice "The files have changed"
      with a reload link on `/files`, announced once; never replaces
      the list under the user. Own actions reload the page (flash +
      focus kept).
- [x] Both locales, README, tests.

**Done when**: the user can list, open, download, upload (replacing),
rename and delete workspace files with and without JavaScript (upload:
with), files attached in a conversation appear in the workspace, any
file type is accepted, the `/files` page shows a notice when the model
or another tab changes a file; tests pass.

### Step 27 — Web and conversation access, date

User decisions (2026-12-01). Three access settings in the parameters
dialog ("Access" fieldset of step 25), all off by default, inherited
like the other settings: workspace (step 25), web: no | yes,
conversations: no | yes (renaming included). The date tool is sent as
soon as one access is given (no use without outside access).
- [x] First check (one cheap real request, with the user's agreement):
      OpenRouter documents its server tools (`tools: [{type:
      "openrouter:web_search"}]`, `openrouter:web_fetch`,
      `openrouter:datetime`; executed by OpenRouter, mixed with our
      function tools; `max_tool_calls`; citations in
      `message.annotations` `url_citation`; `usage.server_tool_use_details`;
      cost included in `usage.cost`) with examples on its Responses API
      only. Verify they work in Chat Completions, streamed, and what the
      answer contains. If not: stop and discuss (Responses API or local
      tools).
- [x] Config `serverTools`: `auto` (default: on when the `baseUrl` host
      is openrouter.ai) | `true` | `false`. Web access offered only
      with server tools (no local web search). Date:
      `openrouter:datetime` when server tools are on, otherwise our
      `get_datetime`.
- [x] Web: `openrouter:web_search` (`max_results` from config) and
      `openrouter:web_fetch`; paid (about 0.001-0.015 USD per search,
      fetch free with engine `openrouter`): the help text says so.
      Citations shown after the content as a list of links "Sources";
      search / fetch counts in the message stats and the Actions list.
- [x] Conversations: `list_conversations {page?}` (titles, ids, dates),
      `search_conversations {query}` (matching messages, shortened),
      `read_conversation {id, offset?, limit?}` (messages in parts,
      truncated like `read_file`), `rename_conversation {title}`
      (current conversation; `titleSource` becomes `user`, so the
      automatic title never overwrites it; `renamed` push). The help
      text says that past conversations are then sent to the provider.
- [x] Mock keywords, both locales, README, tests.

Notes: the fetch count is not reported apart by OpenRouter
(`server_tool_use_details` = web searches + tool calls requested /
executed): the Actions list shows the web searches and "other
OpenRouter tool calls (date, reading web pages)"; the message stats
show the web searches. Web search results arrive as annotations, not
as tool calls (nothing for our tool loop to run).

**Done when**: with the mock, web access sends the server tools (only
with `serverTools` on and a tools model) and shows the sources, the
searches in the Actions list and the stats; conversation access lists,
searches, reads conversations and renames the current one (title kept
over the automatic one); the date is offered as soon as one access is
given; settings inherited; tests pass. User test (JAWS) and one real
web search with the user's agreement.

### Step 28 — Workspace links and saving (to detail when we get there)

Moved from step 26 (user decision 2026-12-01):
- Links from the "Actions" list of step 25 to the files (Open).
- Attach a workspace file to a message (works without file tools): a
  copy goes into the message attachments.
- "Save to my workspace" for message attachments, generated files and
  code blocks (next to Copy / Download): a dialog with the proposed
  name, editable (error if it exists or is invalid; "Replace"
  offered), a page without JavaScript.

### Step 29 — Projects (to detail when we get there)

User ideas (2026-12-01): a project is a partition: project A has no
access to the files and conversations of project B; project
instructions in a visible, editable workspace file (e.g.
`instructions.md`) appended to the system prompt; open question:
conversations grouped by project (folders) or a project chosen per
conversation. Step 25 keeps the workspace storage ready for this (a
workspace id, "default" for now), so no data migration is needed.

### Step 30 — Model list pagination (before step 28)

Why: about 440 models on OpenRouter, 440 KB of HTML and 7,500 elements
loaded each time the dialog opens. User decisions (2026-12-19).
- [x] Config `modelsPerPage` (default 25). Filters, sort and pages are
      applied by the server for the dialog and for the page without
      JavaScript (one implementation; no more client-side filtering).
- [x] Same pagination nav as the messages, above and below the list.
      A filter or sort change goes back to page 1; focus does not move,
      count announced by the dialog status after a typing pause.
- [x] Changing page keeps the focus on the command used (so that Next /
      Previous can be repeated quickly); the page is announced by the
      dialog status. On the first / last page the command stays in place
      and focusable, marked unavailable, so the focus is never lost.
- [x] Tests, locales, README, mock config with a small page size.

**Done when**: with the mock, the dialog and the page show one page at a
time, filters apply to the whole list, repeated Next keeps the focus,
also at the last page; tests pass. User test (JAWS).

### Step 31 — Several providers (after step 30, before step 28)

Implemented 2026-12-19. User decisions (2026-12-19):
- Config `providers`: list of `{name, baseUrl, apiKeyFile, apiKeyEnvVar,
  extraHeaders, extraBody, sessionIdField, assistantMessages,
  maxTokensField, streamUsage, serverTools}`; everything else stays
  global. `defaultModel` / `titleModel` = `{provider, model}`. No
  backward compatibility with the old format: refused with a clear
  message; all existing config files are updated (`config.json` with
  OpenRouter and Groq, example, mock, Groq, mock-alt).
- Key: `apiKeyEnvVar` wins when the variable is set, else `apiKeyFile`.
  Neither configured = provider without a key (e.g. llama.cpp), used
  normally. Configured but not found = provider ignored with a console
  warning; startup fails only when no provider is usable.
- The name identifies the provider (unique). Model ids exist at several
  providers: conversations store provider + model. A provider renamed or
  removed = clear error asking to choose another model, never a silent
  switch. Old conversations without a provider use the first one.
- List = all providers together; one whose list cannot be loaded does
  not hide the others (notice). Filter "Provider" (check boxes, OR; none
  checked = all).
- The provider is always shown: model details, link near the prompt
  ("Model: GPT OSS 120B (Groq)"), message details.
- Answers of another provider are re-sent in `standard` form. Web access
  offered only for a provider with server tools.

**Done when**: with two mock providers, requests (chat and titles) go to
the right one with its own key and options; same id at two providers,
missing key, no key, failed list and removed provider are tested; both
real lists load with the user's config.json.

### Step 32 — Export a conversation as Markdown

Implemented 2026-12-19 (user request): download a whole conversation as
a Markdown file with YAML metadata.
- [x] YAML front matter between `---` lines: title, id, dates, time zone,
      provider, model, models used, system prompt name, generation
      parameters, message count, totalCost, tokens, contextSize. Unknown
      values left out.
- [x] `# System prompt`, then `# User, 2026-12-19 14:00:00` /
      `# Assistant, …`, one per displayed message (display groups), server
      time zone, always in English (user decision).
- [x] Headings inside the texts shifted one level (user decision), code
      blocks untouched.
- [x] Attachments, generated files and sources listed by name; reasoning
      and tool actions left out (user decision).
- [x] "Export (Markdown)" link in the conversation options, plain download
      link (works without JavaScript), file name from the title.
- [-] Import: dropped (user decision). An exported file can be attached to
      a new conversation to continue from it.

**Done when**: tests pass; with the mock, the link downloads a complete
file. User test (JAWS).

### On-demand accessibility checks (run only when the user asks)

Run with the mock (`mock` + `app-mock` launch configurations) in the
browser pane. Report findings to the user before fixing; fixes follow the
usual rules (no hack for one screen reader that degrades another).

1. **Automated audit (axe-core)**: inject axe-core into the page from a CDN
   (pinned version, e.g. `https://cdnjs.cloudflare.com/ajax/libs/axe-core/<version>/axe.min.js`;
   audit only, never a project dependency), run `axe.run()` and list the
   violations on:
   - new conversation page (`/`), a conversation with several message
     pages (`?page=1` and last page), sidebar collapsed and expanded,
     conversation list page 2 (`?cpage=2`);
   - each modal dialog open: model choice (list loaded, filter typed),
     parameters (also after an invalid value), system prompts (list,
     create, edit, delete forms), rename (also after an empty title),
     delete;
   - pages without JavaScript: model, parameters, system prompt pages,
     rename and delete confirmation pages, 404, error block of a failed
     request (`#error429`), an answer with suggested replies (`#buttons`)
     and reasoning (`#reasoning`), the totals block open.
2. **Keyboard-only pass**: send (Ctrl+Enter and button), stop, error,
   catch-up after reconnection; each dialog: focus on opening, Escape and
   Cancel, focus return to the opening link; rename / delete (current and
   other conversation); pagination links; sidebar toggle; language menu.
   Check where the focus lands after every action and that nothing
   focusable is hidden or unreachable.
3. **Visual checks**: visible focus on every control, contrast in light
   and dark mode (`resize_window` colorScheme), zoom 200 % (no horizontal
   scroll, nothing cut off), mobile width (375 px).
4. **Source review against the rules of `CLAUDE.md`**: one H1 outside
   dialogs and one per dialog, a single live region used only through
   `announce()`, no `target` on links, every UI string in both locales,
   unique ids, labels on every field, `aria-describedby` / `aria-invalid`
   on fields with errors.

### Later / optional (not scheduled)
- (Done 2026-12-02: model sorting by price, filtering by modality.)
- Transcription and speech synthesis models (not handled for now; user
  note 2026-12-02): e.g. Groq's Whisper (output "transcription") and
  Orpheus (output "speech"), OpenAI's whisper / tts models. They do not
  use Chat Completions but `/audio/transcriptions` (audio file in, text
  out) and `/audio/speech` (text in, audio file out), so they are left
  out of the model list (`CHAT_OUTPUTS` in models.js). Possible later:
  a separate page or tool (transcribe an attached / workspace audio
  file, read an answer aloud), with its own model choice.
- Authentication / multi-user (default server key, optional per-user key).
- Export a conversation (Markdown / JSON).
- Other tools / function calling experiments (after step 25).
- `focusOnAnswer` as a per-user preference in the UI.
