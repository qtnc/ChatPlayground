# CLAUDE.md — ChatPlayground

Small accessible web chat application for an OpenAI-compatible Chat
Completions endpoint. Original request (French): `prompt-initial.md`.

## Start of every session

Read `plan.md` first: its "How to resume work" section, "Current status"
and "Progress log" tell where the project stands and what to do next.
Follow its end-of-step procedure (tick boxes, update status and log, record
decisions here, propose a commit).

## Working rules

- The user is a **screen reader user**. Never use the AskUserQuestion tool:
  ask questions in plain text. Accessibility is a primary requirement, not a polish step.
- Talk to the user in **French**; code, comments, `plan.md`, commit messages in **English**.
- Files are UTF-8.
- Implement **one step of `plan.md` at a time**; a step is done only when its
  "Done when" list is verified.
- **Never read `openrouter.key`** (or any `*.key` file) yourself. The server
  reads it at runtime; never log it, never send it to the client.
- **Free quota is limited** (OpenRouter free model: ~50 requests/day, burst
  and token limits). Use the mock stub server (`npm run mock`, `mock/`) for
  development; send real requests sparingly, one at a time, short prompts.
- Shell: Windows; PowerShell is the user's shell, Git Bash available.
- Escapes pitfall: `\uXXXX` escapes written through the file tools or the
  shell may end up as literal characters (U+2028 breaks JS regexes) or
  lose a backslash. For special characters in source code use
  `String.fromCharCode()` constants, and check generated files.
  `test/sources.test.js` fails if invisible special characters appear in sources.
- Data access only through the storage interface (`server/storage/index.js`),
  never by reading `data/` files directly from other modules.
- HTML is produced only through the `html` tagged template
  (`server/views/html.js`), which escapes interpolations; use `raw()` only
  for markup that is already safe (e.g. rendered Markdown).
- Every UI string goes in **both** `locales/en.json` and `locales/fr.json`
  (a test checks the key sets are identical); `client.*` keys are sent to the browser.

## Running with the mock

- Terminal 1: `npm run mock` (stub on http://127.0.0.1:3001/v1/).
- Terminal 2: `npm run dev:mock` (app with `config.mock.json`, data in `data-mock/`).
- Keywords in a prompt trigger behaviours (`#slow`, `#timeout`, `#error429`,
  `#reasoning`, `#long`…): full list at the top of `mock/server.js`.
- Real response shapes: `mock/fixtures/*.real.json` (OpenRouter) and
  `mock/fixtures/groq-*.real.json` (Groq); refresh with
  `tools/capture-fixtures.js [--config file] [--provider name] [--prefix name]` (the `chat`
  and `followup` commands use quota).
- Groq free key: `groq.key` (never read it), config
  `config.groq.local.json` (Groq alone) or `config.json`, launch configuration `app-groq`. Very limited
  quota (requests and tokens per minute/day): avoid real requests.

## Accessibility checks

Automated accessibility checks (axe-core audit, keyboard pass, visual
checks, source review) are described in `plan.md`, "On-demand
accessibility checks". Run them only when the user asks.

## Stack

- Node.js v24 (ES modules), `express`, `ws`, `markdown-it`. Keep dependencies minimal.
- Client: plain HTML/CSS/vanilla JS, no build step.
- Tests: `node:test`.

## Test endpoint

- `config.json`: providers OpenRouter and Groq (step 31).
- Base URL: `https://openrouter.ai/api/v1/`
- Model: `openrouter/free` (verify exact id against `/models`)
- Key file: `openrouter.key` (git-ignored via `*.key`)

## Decisions taken

- **Navigation**: real server-rendered pages with real URLs (`/c/<id>?page=N`);
  WebSocket only for live work on the current page. Chosen for robustness
  with every screen reader and for stable URLs.
- **Requests survive navigation**: in-flight jobs are independent of sockets;
  a page rendered while its conversation has a pending job shows the waiting
  state (stop button visible); all sockets subscribed to the conversation are
  notified when it ends; after reconnection the client resyncs via `hello`.
- **System prompt**: snapshot copied into the conversation (reproducibility,
  explicit control over cache invalidation). If the original is edited, the
  conversation shows a notice with a button to apply the new version.
  Another prompt can be chosen at any time, effective from the next turn.
  Each assistant message records the system prompt name in effect.
- Mock = standalone stub server in `mock/`, no mock code inside `server/`;
  the app is pointed at it through `baseUrl`.
- No streaming to the browser: one complete answer per message.
  Upstream streaming done in step 22 (config `stream`, default true;
  `false` = plain JSON path kept); progressive display in the browser is step 23
  (`streamToBrowser`, default off; only complete blocks shown, no
  `aria-busy`: useless outside a live region). ARIA live region
  only for short status announcements, never for message content.
- No auto-scroll, no infinite scroll; explicit pagination only.
- No hacks for one screen reader/browser combination that degrade another.
  Allowed (user tested, 2026-11-29): `role="text"` on non-semantic
  elements (div, span, pre, code) so VoiceOver reads them as one piece;
  never on elements with an important role (button, field, heading…).
  Targets: JAWS, NVDA, VoiceOver, TalkBack; Chrome, Firefox, Edge, Safari;
  desktop and mobile. User's own setup: JAWS + Chrome.
- Minimal CSS is required (sighted users too).
- Model and system prompt choice in native modal `<dialog>` elements.
- Markdown rendered server-side, raw HTML disabled, headings shifted +2
  (`#` → H3), capped at H6. Links open in the same tab (no `target`),
  with `rel="noopener noreferrer"`. User messages are Markdown too, with
  single line breaks kept (`breaks: true`).
- Message display (user feedback after step 10): H2 = "N. role, date"
  (N = message number, 1-based; unique headings in the headings list),
  reasoning `<details>`, content, then `<details>` "Details of message N"
  holding a Copy button (copies the Markdown source, `data-source`), the
  model / system prompt lines and a 3-item list: tokens, cost, duration.
  Dates/numbers use the browser's regional variant of the UI language
  (`formatLocale`: fr + fr-CH → 27.11.2026 16:58). Recent dates are
  relative, computed server-side (server time zone, no live refresh):
  "today 17:43", "yesterday 19:11", weekday name for 2–6 days back (a
  weekday never means today), full date beyond. The conversation list
  shows the last message date in each link. All message rendering goes
  through `renderMessageAt()` with `displayOptions(config)`.
- Pagination: shared `renderPagination()` (nothing for one page; links to
  the current page shown as plain text). Messages: nav above and below
  (`?page=N`). Conversation list: `?cpage=N`, kept in sidebar links; nested
  nav at the end of the sidebar. Message page count changes are pushed by
  re-fetching the server-rendered nav (`pagination` ws request).
- Assistant messages stored as returned (`choices[0].message`) and re-sent
  unchanged; our metadata (date, usage, cost, model…) is stripped upstream.
- Error messages are displayed, never stored.
- Stop or error: the unanswered user message is removed and its text put back in the textarea.
- Display groups (step 25): storage keeps every message apart; the display
  shows one message per exchange (`displayGroups()`: a user message alone,
  a run of assistant / tool messages together). Every index seen by pages
  and the browser (message-N, pagination, branch, `removedIndex`,
  `messages` catch-up) is a display index; storage indexes stay in
  chat.js. Pushes carry `storedCount` (tool rounds grow the last message).
- Conversation UUID (created at first message) doubles as session id for prompt caching.
- Settings stored per conversation; a new conversation inherits the last used ones.
- Title = first words of the first message; optional generated title
  (step 24, `server/titles.js`, config `titleModel`, null = off):
  requested in the background after the first answer, outside the job
  manager, never streamed, no session id; first message sent between
  `<message>` tags with a fixed English instruction (overridable:
  `titleSystemPrompt`) that follows an explicit title request in it.
  `titleSource` words | model | user (rename = user, branch copies it);
  the automatic title applies only while the source is still `words`
  (checked under the lock when it arrives); applied through the
  `renamed` push (+ `titleGenerated`, which refreshes the totals), no
  announcement, `updatedAt` kept. "Generate a title" link in the
  conversation options (only with `titleModel`): fetch + announcements
  with JS, `GET/POST /c/<id>/title` page without; always applies.
  Usage summed in `titleUsage`, cost added to the totals (own line).
- Config keys starting with `//` are comments (removed before validation).
- Reasoning shown in a collapsed `<details>`, server option `showReasoning`.
- Focus on answer: server option `focusOnAnswer` = `always` | `auto` | `never`.
  `auto` focuses the answer H2 (`tabindex="-1"`) unless focus is in the
  prompt textarea or in an open dialog.
- Pagination counts user and assistant messages separately (20 = 10 exchanges);
  a conversation opens on its last page. Sending a message that belongs
  to another page (new page, or an older page displayed) goes to that
  page at once (flash + focus restored on prompt / stop button); an
  answer never changes the page (notice link only).
- Model actually used shown with token/cost stats, per message and in totals.
- Storage: flat JSON files behind a storage module (SQLite possible later).
- All UI strings in `locales/*.json` (en, fr); no hard-coded UI text.
- Server binds to 127.0.0.1 by default; no authentication for now.
- README + LICENSE planned (last step).
- Providers (step 31, `server/providers.js`): config `providers`
  [{name, baseUrl, apiKeyEnvVar, apiKeyFile, extraHeaders, extraBody,
  streamUsage, sessionIdField, assistantMessages, maxTokensField,
  serverTools, balance}] (`PROVIDER_DEFAULTS`); the old flat format is refused, no
  backward compatibility. Key: variable first when set, else file; none
  configured = no key; configured but not found = provider ignored with a
  warning, startup fails only without any usable provider.
  A model is always a reference `{provider: name, model: id}`
  (`modelRef(config, settings)`; ids are not unique across providers):
  settings `provider` + `model`, `defaultModel`, `titleModel`,
  `models.peek/get/labelOf(ref)`, form value `modelKey(ref)`. No stored
  name = `config.fallbackProvider` (first configured, even if ignored).
  Provider gone = `provider_unavailable` error on sending, never another
  provider silently. Messages store `providerName` (`provider` = upstream
  provider returned by OpenRouter); answers of another provider are
  re-sent in `standard` form. The provider is always shown (user
  decision): "Model: name (Groq)", model and message details, totals.
  One models cache per provider (with its baseUrl). Tests: `testConfig()`
  in `test/helpers.js` builds a one-provider config from flat options.
- Page structure: skip link, `<header>` (app name, sidebar toggle,
  language menu), `<nav>` sidebar (H2 "Conversations"), `<main>` (H1 =
  conversation title, live region `#live-status` at its end), then the
  option dialogs; no `<footer>`. Nothing may sit between the sidebar and
  `<main>` (CSS `.sidebar[hidden] + main`). `<title>` = "title –
  ChatPlayground". Sidebar collapse state in localStorage; without stored
  choice, collapsed on narrow screens.
- Menus are built the same way (user request): `<details>` whose summary
  names the current state ("Language: Français", "Options for «title»")
  and a list of links; no `<select>`, no inline forms. Language links:
  `GET /lang/<code>?return=` (cookie, redirect back); the current
  language is plain text.
- Client code: `window.ChatPlayground.announce(text)` is the only way to
  use the live region.
- WebSocket: one subscription per socket (its page's conversation, via
  `hello`); server pushes go through `publish(conversationId, msg)` to all
  subscribed tabs. Client code uses `ChatPlayground.connection`
  (`request`/`on`), never a raw WebSocket.
- Chat logic lives in `server/chat.js` (one instance shared by routes and
  ws); a trailing user message with no pending job means an interrupted
  request and is removed on display (text put back in the textarea).
- Message fragments are rendered per socket language (`publish` with a
  `(ctx) => message` function).
- Configuration: `config.json` (git-ignored) copied from `config.example.json`;
  every new option must be added to `DEFAULTS` in `server/config.js`, to
  its validation, and to `config.example.json`.
- Conversation management: each sidebar item has a `<details>` "Options
  for «title»" with three links (Open, Rename, Delete), never inline
  forms. Without JavaScript Rename/Delete lead to a rename page and a
  confirmation page (forms redirect to a `return` URL); with it they open
  native modal `<dialog>`s (rename: focus in the field; delete: focus on
  Cancel) and app.js posts with fetch (`Accept: application/json`).
  Errors inside a modal dialog are shown in the dialog (`role="alert"`),
  never through the live region (inert behind the modal).
  Renaming keeps `updatedAt` (list order unchanged). Deleting stops a
  pending request. Other tabs are notified with `renamed` / `deleted`.
- Announcements meant for the next page (e.g. after deleting the current
  conversation) go through the sessionStorage flash of app.js.
- Model choice: a single link "Model: name" near the prompt opens a modal
  dialog (filter + count + one H2 per model with a select button, then
  description, details "Input/Output capabilities", prices…, links),
  without JavaScript a model page. The list HTML is
  rendered by the server and fetched when the dialog opens (`?fragment=1`),
  never embedded in every page. Only listed models (or `defaultModel`) can
  be chosen. A choice is stored in the conversation settings and as last
  settings (the next new conversation inherits it); on the new
  conversation page it only sets the last settings.
- Inside a modal dialog, announcements go to a status/alert element of the
  dialog itself (the page live region is inert behind it).
- Modal dialogs are titled with an H1 (the page behind is inert); their
  content headings start at H2.
- Model list filters (user request 2026-12-02): `<details>` "Filters and
  sort: state" (check boxes input / output capabilities incl. text
  and tool calls, AND; sort radio name / price / price-desc, unknown prices
  last), same markup in the dialog (applied at once) and in the page's
  GET form. Always applied by the server (`parseModelFilters`,
  `filterModels`), never in app.js.
- Model list pagination (step 30, `modelsPerPage`): the dialog asks for
  one page at a time (`?fragment=1&page=N` + filters). Changing page
  keeps the focus on the command used (user decision: quick repeated
  Next / Previous): its navs are updated in place, a command with no
  effect stays a focusable link with `aria-disabled`. Filters go back to
  page 1. Count and page announced by the dialog status.
- Models listed: at least one output the app shows (`CHAT_OUTPUTS`:
  text, image, audio); models without text output are listed too.
- Model links (user request 2026-12-20): the OpenRouter API cuts
  descriptions (list and endpoints API alike); the full one is only on
  the model web page. `pageUrl` = `https://openrouter.ai/<id>` (built
  from the id: the JSON has no such link; works for `:free` / `:batch`
  variants and `~` aliases), only when the provider baseUrl host is
  openrouter.ai. It replaced the JSON `links.details` link (dropped).
- Workspace file into a new conversation: options link `/?attach=name`,
  app.js posts `/attachments/workspace` (pending copy) and removes the
  parameter from the URL. `sidebar()` marks "New conversation" current
  only when `currentId === null` (undefined = another page).
- Generation parameters: link "Parameters: summary" under the model link
  opens a modal dialog (form fragment fetched on each opening; page
  without JavaScript). Only parameters the model's `supported_parameters`
  accepts are offered and sent (`effectiveSettings`); stored values of
  other parameters are kept (they apply again with a model accepting
  them). Empty = provider default (null). Invalid values: the server
  returns the form with errors, focus goes to the first invalid field.
- Numbers and costs use `numberLocale(ctx)`: config `numberLocale` when set
  (the OS regional settings are not readable from a page), else the
  browser's format locale.
- System prompts: link "System prompt: name" near the prompt opens a
  modal dialog (choice list, then create / edit / delete forms loaded into
  the same dialog; pages without JavaScript). Last settings hold
  `systemPromptId`: a new conversation copies the last used prompt.
  Names are unique (case-insensitive). A deleted original leaves the
  copies untouched (no notice). Example prompts are seeded only when
  `system-prompts.json` does not exist yet.
  Loading from a file (user request 2026-12-20): file field after the
  content (JS only, no name, never submitted), read by app.js (UTF-8,
  no NUL, `maxSystemPromptLength`); its text replaces the textarea
  content, fills an empty name with the file name, nothing saved before
  Save; focus to the textarea, success in the dialog status, refusals in
  the field's own alert. No server change.
- Lines near the prompt (model, parameters, system prompt) sit in
  `#prompt-options`, outside `#prompt-form` (they may hold forms).
- Branch: "Create a branch from message N" form in the message details
  (`POST /c/<id>/branch`, works without JS; app.js posts it with fetch
  and uses the flash). New conversation = copy of messages 1..N +
  settings + system prompt snapshot, title "title (branch)", updatedAt =
  now; the original is untouched (even with a pending request).
- Code blocks (fenced or indented, in message content and reasoning): a
  header before the `<pre>` with a visible label "Code <lang>" (first
  word of the info string, "Code" without one) and a copy button (JS
  only; visible "Copy", accessible name "Copy <lang> code"), via the
  `code` option of `renderMarkdown` (`codeOptions(ctx)`).
- Suggested replies: ```buttons fenced blocks in assistant messages
  become a labelled group of buttons (code block kept for pages without
  JavaScript, CSS switch on the `js` class); "Label | text" buttons
  include the sent text in their visible name. Clicking sends like the
  send button.
- Conversation totals: computed from stored messages (`server/totals.js`),
  never stored. Shown at the end of `#prompt-options` as a collapsed
  `<details>` "Totals: N answers, cost, context P %" (hidden without
  answers); refreshed by the `totals` ws request after an answer or a
  settings change. Context = last answer's prompt + completion tokens
  against the selected model's context length (else the last answer's
  model).
- Provider compatibility options (per provider, defaults = OpenRouter): `sessionIdField`
  (`null`/`""` = not sent; Groq and OpenAI reject `session_id`),
  `assistantMessages` (`raw` re-sends the provider message unchanged,
  `standard` keeps role/content/name/tool_calls/tool_call_id),
  `maxTokensField` (`max_tokens` | `max_completion_tokens`). Applied only
  in `buildRequestBody()`.
- Models from other providers: `normalizeModel` also reads Groq's field
  names (top-level modalities, `max_completion_tokens`, `context_window`,
  `supported_sampling_parameters` + `supported_features`). Reasoning
  effort is offered only from OpenRouter-style `supported_parameters`.
- Cost: `usage.cost` when returned, otherwise computed from the model
  prices (`tokenPricing(model)` passed by chat.js); unknown otherwise.
- Attachments (step 20): files kept apart from the conversation JSON,
  through the storage interface (`attachments/pending/` until sent, then
  `attachments/<conversation>/`). Upload on selection (`POST
  /attachments`, raw body, name in `X-File-Name`), ids sent with `send`;
  the stored user message keeps `content` as text plus `attachments:
  [{id, name, type, size, kind}]`; content parts are built only in
  `buildRequestBody()` (`files` map) and re-sent every turn. Kinds:
  text (fenced text part, any model), image, file (PDF, Office…), audio,
  video; checked against the model's `inputModalities` (empty = unknown
  = all accepted) on the client (mark + refusal) and the server.
  Stop / error / interrupted: files go back to pending and to the list
  near the prompt. Branch copies them; deleting a conversation deletes
  them; orphans cleaned at startup. Downloads: raster images inline,
  everything else as `attachment` (nosniff, CSP sandbox). Images in
  messages: `alt` = file name. A suggested reply is sent without the
  attached files. The file field is JS only (like sending).
- Code blocks (step 21): `<details class="code-block">` (summary "Code
  python (hello.py), 42 lines"; open up to `codeBlockOpenLines`, default
  20), Copy and Download buttons after the summary (never inside it; JS
  only). Download name from the info string (`python hello.py`,
  `file=hello.py`), else `message-N-code-K.<ext>`. Syntax highlighting
  server-side (highlight.js, known language only, `syntaxHighlight`),
  `role="text"` on the highlighted `<code>`, own colour theme in
  styles.css (contrast >= 4.5:1 both modes).
- Generated files (step 21, `server/generated.js`): `modalities` sent
  only to models with `image` output; `message.images` / image parts /
  `message.audio` data taken out of the raw message, stored through the
  attachment storage, referenced as `generated: [{id, name, type, size,
  kind}]` (+ `droppedFiles` count). Only PNG, JPEG, WebP, GIF images
  (never SVG). Images re-sent as `images` data URLs when
  `resendGeneratedFiles` (raw mode only); audio re-sent as its
  transcript. Displayed after the content: list with download links,
  images (alt "Generated image N"), `<audio controls>` + transcript.
  Audio output (step 22): `modalities: ["text", "audio"]` + `audio:
  {voice, format}` only when streaming; PCM16 wrapped in WAV
  (`pcm16ToWav`). Large `reasoning.encrypted` blocks (Gemini image
  models, about 0.8 MB) stored the same way (`reasoningData`, kind
  `reasoning`, not displayed), put back when re-sent in raw mode.
- Streaming (step 22, `server/stream.js`): `SseParser` +
  `StreamAccumulator` rebuild a message of the same shape as a
  non-streamed `choices[0].message` (strings concatenated,
  `tool_calls` / `reasoning_details` merged by `index`, `audio` data
  and transcript concatenated, stream-only fields such as Groq's
  `channel` dropped). `requestTimeoutSeconds` = inactivity timeout
  when streaming, `maxRequestSeconds` = total cap. An error event or a
  stream ending without `[DONE]` / finish reason is an error. Errors
  and stops carry `LlmError.partial` (never sent to the client);
  `keepPartialAnswer` (default false = today's rule) stores it as an
  answer with `incomplete: "stopped" | "error"` (notice before the
  content; re-sent as `{role, content}` only). `firstTokenMs` stored
  and shown as "Time to first token".
- Progressive display (step 23, `streamToBrowser`, default off, needs
  `stream`): only complete top-level Markdown blocks
  (`renderCompleteBlocks`: all but the last), rendered by the server as
  in the final message, pushed as `partial` (append-only block lists
  with `start`) at most every `streamToBrowserIntervalMs`; block
  `#answer-in-progress` (H2 "N. Assistant, answer in progress")
  rendered with the page or built by app.js, which only appends missing
  blocks (`data-blocks`) and never re-renders. Replaced by the stored
  message at the end (user's first choice). On = focus never moves
  (`focusOnAnswer` forced to `never`); no announcement at the start.
- Workspace and tools (step 25): one shared workspace ("default" id
  passed everywhere for step 29), only through `server/workspace.js`
  (name rules, case-insensitive NFC lookup, limits, version hash, one
  lock) over storage primitives. Setting `workspaceAccess` none | read |
  write (parameters dialog, fieldset "Access"; tools sent only for a
  model with `tools`, stored value kept otherwise). Tools in
  `server/tools.js`; a fixed paragraph is added to the system prompt
  sent (never stored), no file list. Loop in chat.js: each round
  (assistant with `tool_calls` + one `{role: "tool", tool_call_id,
  content, tool: {name, action, error}}` per call) stored at once and
  pushed as `round`; stop checked between calls (not run = error
  result) and rounds; last round (`maxToolRounds`) sent with
  `tool_choice: "none"`; tool calls not run are removed from a stored
  answer. Error / stop after a round: question and rounds kept, nothing
  back in the textarea, "No final answer" notice. Actions shown in a
  collapsed `<details>` "Actions (N)" before the content; stats summed
  with "Requests: N". `workspace` pushed to every socket on a change.
- Workspace page (step 26, user decisions): no view or edit page in
  the app (edit = download, change, upload again under the same name).
  Any file type: names follow safety rules only (`nameProblem`,
  `toWorkspaceName` for uploads); kinds text | image | audio | video |
  pdf | other, an "other" file is text for the tools when its content
  is UTF-8 without NUL. Every file attached in a conversation is also
  written to the workspace (same name replaced without asking, whatever
  the access setting; the message keeps its own copy); the attachment
  list says when it replaced a file or why it was not saved. `/files`
  ("Files" link in the header): usage, upload (JS only), list with an
  options `<details>` (Open / Download / Rename / Delete, dialogs with
  JS, pages without). Open = shown by the browser: text as
  `text/plain; charset=utf-8` (Markdown / HTML show their source), SVG
  and media inline, all with `nosniff` + CSP sandbox, except inline PDF
  (no sandbox, the viewer needs it); other binary files downloaded.
  Own changes reload the page (flash + pending focus); `workspace`
  pushes show a notice with a reload link, announced once.
- Web and conversation access (step 27): settings `webAccess`,
  `conversationsAccess` (booleans, off by default, inherited; radio
  groups No / Yes in the "Access" fieldset; only for a tools model).
  Web = OpenRouter server tools only (`serverTools` auto | true |
  false, auto = host openrouter.ai; never a local web search):
  `openrouter:web_search` / `openrouter:web_fetch`, `max_tool_calls`
  from `maxServerToolCalls`; their calls never come back to us.
  Date: `openrouter:datetime` (server time zone) with server tools,
  else our `get_datetime`, as soon as one access is given. Server
  tool use shown from `usage.server_tool_use_details` (Actions lines
  + "Web searches" stat). `url_citation` annotations moved out of raw
  into `citations: [{url, title}]` (`server/citations.js`), shown as
  "Sources (N)" after the content, never re-sent. Conversation tools
  (`list_conversations`, `search_conversations`, `read_conversation`
  over display messages, `rename_conversation` of the current one
  through `chat.rename`: titleSource user). Accesses handled as one
  object (`accessOf` / `normalizeAccess` in tools.js); `features =
  {serverTools}` passed to the parameters functions.
- Markdown export (step 32, `server/export.js`, `GET /c/<id>/export`):
  format always in English; YAML front matter, then one H1 per displayed
  message ("User, 2026-12-19 14:00:00", server time zone); headings inside
  texts shifted +1 (markdown-it tokens, never a plain regex: code blocks
  stay untouched). Files and sources by name only; no reasoning, no tool
  actions. No import (user decision).
- Balance (user request 2026-12-30, `server/balance.js`): page `/balance`,
  header link shown only when a provider supports it (provider option
  `balance` auto | true | false, auto = host openrouter.ai). `GET credits`
  (account; works with the user's normal key, may be refused to others)
  and `GET key` (key limit, free requests left), asked on each opening,
  never cached.
- Ctrl+U on chat pages opens the file chooser (replaces the browser's view
  source; not while a modal dialog is open); focus not moved.
- Model text filter: every word must be in the name or id, in any order.
- Limits (config, defaults in `DEFAULTS`): `maxSystemPromptLength`,
  `maxMessageLength`, `maxTitleLength` (characters),
  `maxAttachmentSize`, `maxAttachments`, `maxAttachmentsTotalSize`
  (per message). Read as `config.x ?? DEFAULTS.x`; never hard-code a
  limit. Body parsers must accept what the validation accepts (system
  prompt forms: own parser, 9 bytes per character); WebSocket
  maxPayload follows `maxMessageLength`. Error and help texts name the
  limit.
