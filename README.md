# ChatPlayground

A small, accessible web chat application for OpenAI-compatible Chat
Completions endpoints (OpenRouter, Groq and others).

It is meant to learn the Chat Completions API, to experiment with models
and generation parameters, and to serve as a base for more specialised
applications. It is designed first for screen reader users, and works for
everyone.

## Features

- Conversations stored locally as JSON files, with a conversation list
  (rename, delete), titles taken from the first message.
- Real server-rendered pages with stable URLs (`/c/<id>?page=N`); a
  WebSocket is only used for the live work on the current page.
  Requests survive page changes and reconnections.
- Model choice in a dialog with a filter, the model's capabilities,
  prices and context length (from the provider's `/models` list).
- Generation parameters: temperature, maximum output tokens, reasoning
  effort (only those the model supports).
- System prompts: create, edit, choose; each conversation keeps a copy of
  the prompt it uses, with a notice when the original changes.
- Messages rendered from Markdown (server side, raw HTML disabled), with
  the reasoning in a collapsed section, a copy button, and per-message
  details: model, system prompt, tokens, cost, duration.
- Branches: "Create a branch from message N" (in the message details)
  copies the conversation up to that message into a new one. Branching
  from one of your own messages puts its text back in the prompt field
  of the branch: the way to edit a message and resend it.
- Code blocks show their language and a button copying the code.
- File attachments (any kind, 5 MB per file by default): text files are
  sent as text to every model; images, PDF and other documents, audio and
  video as content parts, when the selected model accepts them (its input
  modalities). Attached files are shown in the message (images as small
  pictures) and can be downloaded. Note: the files of a conversation are
  sent again with every following request, like the text, which costs
  input tokens each time; a branch from an earlier message avoids them.
- Suggested replies: a ```` ```buttons ```` block in an answer becomes a
  group of buttons.
- Conversation totals: answers, tokens, cost, context usage.
- Stop button; on stop or error, the unanswered message is put back in
  the text field, and its attached files in the list.
- User interface in English and French.

## Accessibility

Accessibility is a primary requirement, not a polish step:

- Plain HTML first: real links and forms work without JavaScript; native
  `<dialog>`, `<details>` and form controls; no ARIA widgets where HTML
  does the job.
- One H1 per page (the conversation title), one H2 per message
  ("N. role, date"), so messages can be reached with the headings list.
- A single live region, used only for short status announcements, never
  for message content. No streaming, no auto-scroll, no infinite scroll:
  pagination is explicit.
- After an answer, focus can move to it (option `focusOnAnswer`).
- Target screen readers: JAWS, NVDA, VoiceOver, TalkBack, with Chrome,
  Firefox, Edge and Safari, desktop and mobile. Developed and used daily
  with JAWS and Chrome; other combinations have had less testing.
  Reports of problems are welcome in the
  [issues](https://github.com/qtnc/ChatPlayground/issues).

## Requirements

- [Node.js](https://nodejs.org/) 22 or later (developed with Node.js 24).
- An API key for an OpenAI-compatible endpoint, for example a free
  [OpenRouter](https://openrouter.ai/) key. No key is needed to try the
  application with the included mock server.

## Installation

```sh
git clone https://github.com/qtnc/ChatPlayground.git
cd ChatPlayground
npm install
```

## Trying it without an API key (mock server)

The mock server is a small stub of an OpenAI-compatible endpoint, with
answers copied from real responses. It uses no quota and needs no key.

In a first terminal:

```sh
npm run mock
```

In a second terminal:

```sh
npm run start:mock
```

Then open <http://127.0.0.1:3000/>. Data goes to `data-mock/`.

Keywords in a message trigger test behaviours, for example `#slow`,
`#timeout`, `#error429`, `#reasoning`, `#long`, `#buttons`, `#strict`,
`#attachments` (the answer lists the received content parts). Small
sample files to attach are in `mock/fixtures/` (`sample.txt`, `.png`,
`.pdf`, `.wav`).
The full list is at the top of `mock/server.js`.

## Configuration

Copy `config.example.json` to `config.json` and adjust it. Put your API
key alone on one line in a file (by default `openrouter.key` in the
project folder); files ending in `.key` and `config.json` are ignored by
git. The key is only read by the server: it is never logged or sent to
the browser.

Start the application:

```sh
npm start
```

and open <http://127.0.0.1:3000/>. Another configuration file can be
used with `node server/index.js --config <file>`.

Options (all optional, defaults shown in `config.example.json`):

| Option | Meaning |
|---|---|
| `host`, `port` | Address of the server. Default `127.0.0.1:3000`. There is no authentication: keep it on localhost. |
| `baseUrl` | Base URL of the endpoint, ending with `/v1/` or equivalent. |
| `apiKeyFile` | File containing the API key; `""` or `null` for no key (mock, local servers). |
| `defaultModel` | Model of the first conversation. |
| `extraBody` | Fields added to every request body (e.g. `{"provider": {"sort": "price"}}`). |
| `extraHeaders` | Headers added to every request. |
| `messagesPerPage`, `conversationsPerPage` | Pagination sizes. |
| `modelsRefreshHours` | How long the `/models` list is cached. |
| `requestTimeoutSeconds` | Time limit of one answer. |
| `dataDir` | Folder of the stored data. |
| `showReasoning` | Show the model's reasoning when returned. |
| `focusOnAnswer` | Move the focus to a new answer: `always`, `auto` (unless you are typing or in a dialog), `never`. |
| `titleWords` | Number of words of a conversation title. |
| `numberLocale` | Number format (e.g. `"de-CH"`); default: the browser's language. |
| `sessionIdField` | Field carrying the conversation id for prompt caching (`session_id`); `null` to not send it. |
| `assistantMessages` | `raw`: previous answers are re-sent as returned; `standard`: only role, content, name and tool calls. |
| `maxTokensField` | `max_tokens` or `max_completion_tokens`. |
| `maxAttachmentSize` | Maximum size of an attached file, in bytes (5242880 = 5 MB). |
| `maxAttachments` | Maximum number of files attached to one message. |

## Compatibility

The application uses the standard Chat Completions API without
streaming, so most OpenAI-compatible endpoints should work. Features
that depend on the provider:

- **OpenRouter**: tested, all features. The defaults are for OpenRouter.
- **Groq**: tested (free tier) with these settings:

  ```json
  {
    "baseUrl": "https://api.groq.com/openai/v1/",
    "apiKeyFile": "groq.key",
    "defaultModel": "openai/gpt-oss-120b",
    "sessionIdField": null
  }
  ```

  Model names, prices, context length and reasoning are available; the
  cost is computed from the prices. Reasoning effort is not offered in
  the parameters dialog (it can be set with
  `"extraBody": {"reasoning_effort": "high"}`).
- **Other OpenAI-compatible endpoints** (OpenAI, Mistral, DeepSeek,
  Gemini's OpenAI-compatible endpoint, Ollama, LM Studio, llama.cpp…):
  expected to work, not tested. Use `"sessionIdField": null` if the
  provider rejects unknown fields, `"assistantMessages": "standard"` if it
  rejects fields of previous answers (e.g. DeepSeek and
  `reasoning_content`), `"maxTokensField": "max_completion_tokens"` for
  recent OpenAI models. When the provider's `/models` list has no names,
  prices or context lengths, they are not shown, costs are unknown and
  the context usage is not computed.
- **Attachments** use OpenRouter's content parts (`image_url`, `file`,
  `input_audio`, `video_url`). Images are widely supported; PDF, Word,
  Excel, audio and video depend on the provider and model: a refused
  file shows the provider's error. Without input modalities in the
  `/models` list, every kind of file can be attached.
- **Out of scope**: native APIs that are not Chat Completions compatible
  (Anthropic Messages, Google Gemini native API) and Azure OpenAI.

The free tiers have small quotas (OpenRouter free models: about 50
requests per day; Groq: requests and tokens per minute and per day).

## Development

- `npm test`: unit and integration tests (`node:test`, against the mock).
- `npm run dev` / `npm run dev:mock`: restart the server when a file
  changes.
- `tools/capture-fixtures.js`: captures real responses as fixtures for
  the mock (`models` uses no chat quota; `chat` and `followup` do).
- Plain HTML, CSS and JavaScript on the client, no build step; three
  server dependencies (`express`, `ws`, `markdown-it`).
- User interface strings are in `locales/en.json` and `locales/fr.json`.
- `plan.md` and `CLAUDE.md` describe the design decisions and how the
  project was built.

## License

Copyright (C) 2026 QuentinC.

This program is free software: you can redistribute it and/or modify it
under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or (at
your option) any later version. See [LICENSE](LICENSE).

In short: you may use, modify and sell it, but if you run a modified
version as a service over a network, you must offer its source code to
its users under the same license.
