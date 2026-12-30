// Mock stub server: a tiny OpenAI/OpenRouter-compatible endpoint for
// development without spending real quota. Fully independent from server/
// (no shared code); the application is pointed at it through "baseUrl".
//
// Usage: node mock/server.js [--port 3001] [--delay 800] [--slow 5000] [--keepalive 1000] [--chunk-delay 20] [--slow-chunk-delay 300] [--strict] [--verbose]
//   --strict      every request is checked like #strict below
//
// Endpoints:
//   GET  /v1/models             -> mock/fixtures/models.json
//   GET  /v1/credits, /v1/key   -> account balance and key limits, like
//                                  OpenRouter
//   POST /v1/chat/completions   -> canned answer, shape copied from a real
//                                  OpenRouter response (fixtures/chat-success.real.json)
//
// Keywords in the last user message change the behaviour:
//   #error400 #error401 #error402 #error429 #error500 #error502
//                 HTTP error with an OpenRouter-like error body
//   #error200     HTTP 200 whose body is an error (happens with OpenRouter)
//   #network      connection destroyed without response
//   #timeout      never answers (until the client aborts)
//   #slow         answers after --slow ms instead of --delay ms
//   #long         long multi-section answer
//   #reasoning    include reasoning text, 3 paragraphs (also when the
//                 request asks for reasoning); streamed in 16-character pieces
//   #nousage      no usage object
//   #nocost       usage without cost (like Groq: the app computes it from prices)
//   #empty        empty content
//   #length       finish_reason "length"
//   #buttons      answer ending with a suggested replies block (```buttons)
//   #attachments  answer listing the content parts of the last user message
//                 (attached files: text, image_url, file, input_audio,
//                 video_url), with their sizes
//   #image        answer with a generated image (message.images, data URL of
//                 fixtures/sample.png), like OpenRouter image models; also
//                 when the request asks for modalities ["image", ...]. The
//                 text says how many images came back in the history.
//   #badimage     generated image of an unsupported type (SVG data URL)
//   #encrypted    adds a large reasoning_details item of type
//                 "reasoning.encrypted" (40 000 characters), like Gemini
//                 image models; the text says how many characters of
//                 encrypted reasoning came back in the history
//   #audio        answer with message.audio {id, data (fixtures/sample.wav),
//                 transcript, expires_at}, like OpenAI's non-streamed audio
//   Streaming (request with "stream": true): status 200 at once, keep-alive
//   comments (": OPENROUTER PROCESSING") every --keepalive ms while
//   waiting, then the same answer as chunks every --chunk-delay ms (usage
//   in an extra chunk when stream_options.include_usage, else in the last
//   one, like OpenRouter), then [DONE]. HTTP errors (#error4xx/5xx) are
//   not streamed; #error200 becomes an error event.
//   #slow         (streamed) then chunks of 16 characters every
//                 --slow-chunk-delay ms (default 300: about 50 characters
//                 per second, to watch the progressive display)
//   #stall        (streamed) stops sending after 3 chunks, connection open
//   #streamerror  (streamed) error event after 3 chunks
//   #cut          (streamed) connection closed after 3 chunks, no [DONE]
//                 #audio streamed with audio.format "pcm16" requested sends
//                 raw PCM16 data (a tone) in several deltas
//   Title requests (system message mentioning "title", user message
//   between <message> tags, as sent by server/titles.js) get a short
//   non-streamed JSON answer: the title asked for explicitly in the message
//   ("Title: XYZ", "Set XYZ as the title", "Définis XYZ comme titre"…),
//   else "Mock title: " + the first 3 words. Other keywords are ignored;
//   only these apply:
//   #titlefail    HTTP 500
//   #titleslow    answers after --slow ms
//   #titleempty   empty content
//   #titlemd      title wrapped in Markdown bold and quotes, with a period
//                 (to check the cleaning)
//   Tools (step 25): when the request offers tools (body.tools) and the
//   last user message has #tool-... keywords, the answer is a tool call
//   (finish_reason "tool_calls"; streamed as tool_calls deltas, arguments
//   in pieces), one call per keyword in the order of the message, only for
//   the tools offered. Once tool results come back after the last user
//   message, the answer is a text listing them (and the tools offered).
//   File names in the message (e.g. "plan.md", no spaces) are used: the first one
//   (default notes.md), the second one for #tool-rename (default
//   renamed.md). With tool_choice "none" no tool is called.
//   #tool-list    list_files
//   #tool-read    read_file
//   #tool-search  search_files for "mock"
//   #tool-date    get_datetime
//   #tool-write   write_file "# Notes / Written by the mock model."
//   #tool-append  append_file "Appended by the mock model."
//   #tool-edit    edit_file "Written by" -> "Edited by"
//   #tool-rename  rename_file to the second name
//   #tool-delete  delete_file
//   #tool-error   write_file (or read_file) with invalid JSON arguments
//   #tool-fail    HTTP 500 once tool results came back (error after a round)
//   #tool-loop    list_files at every round, never a text answer (round
//                 limit); with #slow, time to press stop between rounds
//   #tool-conv-list    list_conversations
//   #tool-conv-search  search_conversations for "mock"
//   #tool-conv-read    read_conversation of the first id (UUID) in the
//                      message, else "unknown-id"
//   #tool-conv-rename  rename_conversation to "Renamed by the mock"
//   Server tools (step 27; real shapes: fixtures/servertools-stream.real.json):
//   the text answer names the OpenRouter server tools offered
//   (body.tools items of type "openrouter:..." and max_tool_calls).
//   #web          with openrouter:web_search offered: the answer carries
//                 3 url_citation annotations (streamed before the content,
//                 like OpenRouter) and usage.server_tool_use_details (one
//                 search, plus the date when openrouter:datetime is
//                 offered); 0.005 USD added to the cost
//   #strict       strict provider (like Groq): a top-level property outside
//                 the standard Chat Completions set (session_id, reasoning…)
//                 is rejected with HTTP 400, body copied from a real Groq
//                 error (fixtures/groq-chat-error.real.json)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

const ERRORS = {
  400: { message: 'Mock: invalid request (simulated)', code: 400 },
  401: { message: 'No auth credentials found (simulated)', code: 401 },
  402: { message: 'Insufficient credits (simulated)', code: 402 },
  429: {
    message: 'Rate limit exceeded: free-models-per-day (simulated)',
    code: 429,
    metadata: { headers: { 'X-RateLimit-Limit': '50', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Date.now() + 3600_000) } },
  },
  500: { message: 'Internal Server Error (simulated)', code: 500 },
  502: { message: 'Provider returned error (simulated)', code: 502, metadata: { provider_name: 'Mock', raw: 'upstream connection reset' } },
};

// Standard Chat Completions request properties (OpenAI, plus Groq's
// reasoning_format / include_reasoning). Anything else fails in strict mode.
const STANDARD_PARAMS = new Set([
  'model', 'messages', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'seed', 'n',
  'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format',
  'frequency_penalty', 'presence_penalty', 'logprobs', 'top_logprobs', 'logit_bias', 'user',
  'reasoning_effort', 'reasoning_format', 'include_reasoning', 'metadata', 'service_tier', 'modalities', 'audio',
]);

const ANSWERS = [
  (turn, prompt) => `# Mock answer ${turn}

You wrote: *${prompt.slice(0, 80)}*

## A list

- First item
- Second item with \`inline code\`
- Third item with a [link](https://example.com)

## Some code

\`\`\`js
console.log("<script>alert('escaped?')</script>");
\`\`\`
`,
  (turn) => `Answer number ${turn}, without any heading.

1. Numbered item
2. Another numbered item

> A quotation.

| Column A | Column B |
|----------|----------|
| 1        | 2        |

Raw HTML should be escaped: <b>not bold</b> <img src=x onerror=alert(1)>
`,
  (turn) => `### Small heading (turn ${turn})

A short paragraph. **Bold**, _italic_, and a bare URL: https://openrouter.ai
`,
];

const BUTTONS_BLOCK = [
  '```buttons',
  'Yes',
  'No, thanks',
  'More details | Please explain this in more detail.',
  'Code example | Show me a short code example.',
  '```',
  '',
].join(String.fromCharCode(10));

function longAnswer(turn) {
  const sections = [];
  for (let i = 1; i <= 6; i++) {
    sections.push(`## Section ${i}\n\n${'This is a long paragraph used to test the display of long answers. '.repeat(8)}\n\n- Point ${i}.1\n- Point ${i}.2`);
  }
  return `# Long answer (turn ${turn})\n\n${sections.join('\n\n')}\n`;
}

const estimateTokens = (text) => Math.max(1, Math.ceil(text.length / 4));

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
  return '';
}

/** Bytes of a base64 string or of a base64 data: URL. */
function base64Bytes(value) {
  const data = typeof value === 'string' ? value.replace(/^data:[^,]*,/, '') : '';
  return Buffer.from(data, 'base64').length;
}

const mediaType = (url) => (typeof url === 'string' ? /^data:([^;,]+)/.exec(url)?.[1] ?? 'url' : '?');

/** Markdown list describing the content parts of a message (#attachments). */
function describeParts(content) {
  if (!Array.isArray(content)) return 'Received a plain text message (no content parts).';
  const lines = content.map((part, i) => {
    switch (part?.type) {
      case 'text': {
        const first = String(part.text ?? '').split(String.fromCharCode(10))[0];
        return `${i + 1}. text: ${String(part.text ?? '').length} characters, first line: "${first.slice(0, 60)}"`;
      }
      case 'image_url':
        return `${i + 1}. image_url: ${mediaType(part.image_url?.url)}, ${base64Bytes(part.image_url?.url)} bytes`;
      case 'file':
        return `${i + 1}. file: ${part.file?.filename}, ${mediaType(part.file?.file_data)}, ${base64Bytes(part.file?.file_data)} bytes`;
      case 'input_audio':
        return `${i + 1}. input_audio: format ${part.input_audio?.format}, ${base64Bytes(part.input_audio?.data)} bytes`;
      case 'video_url':
        return `${i + 1}. video_url: ${mediaType(part.video_url?.url)}, ${base64Bytes(part.video_url?.url)} bytes`;
      default:
        return `${i + 1}. unknown part type: ${part?.type}`;
    }
  });
  const nl = String.fromCharCode(10);
  return `Received ${content.length} content part${content.length === 1 ? '' : 's'}:${nl}${nl}${lines.join(nl)}${nl}`;
}

function isFree(model) {
  return model === 'openrouter/free' || model.endsWith(':free');
}

/** 0.5 s of a 440 Hz tone, PCM16 24 kHz mono (streamed audio answers). */
function makePcmTone() {
  const rate = 24000;
  const samples = rate / 2;
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  return buffer;
}
const pcmTone = makePcmTone();

export function createMockServer({ delay = 800, slow = 15000, strict = false, verbose = false, log = console.log, keepAlive = 1000, chunkDelay = 20, slowChunkDelay = null } = {}) {
  const modelsFixture = fs.readFileSync(path.join(FIXTURES, 'models.json'));
  const samplePng = fs.readFileSync(path.join(FIXTURES, 'sample.png')).toString('base64');
  const sampleWav = fs.readFileSync(path.join(FIXTURES, 'sample.wav')).toString('base64');
  const sessions = new Map(); // session key -> previous prompt tokens (cache simulation)
  let counter = 0;

  function sendJson(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
    res.end(data);
  }

  /** Tool calls asked for by #tool-... keywords (in the order of the message), for the tools offered. */
  function mockToolCalls(text, offered) {
    const names = [...text.matchAll(/[\p{L}\p{N}_-][\p{L}\p{N}_.-]*?\.(?:md|txt|json|csv|svg|png|jpg|wav|pdf)\b/gu)].map((m) => m[0].trim());
    const first = names[0] ?? 'notes.md';
    const second = names[1] ?? 'renamed.md';
    const nl = String.fromCharCode(10);
    const calls = [];
    const id = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? 'unknown-id';
    for (const keyword of (text.match(/#tool-[a-z-]+/g) || [])) {
      let name = null;
      let args = {};
      switch (keyword) {
        case '#tool-list': case '#tool-loop': name = 'list_files'; break;
        case '#tool-read': name = 'read_file'; args = { name: first }; break;
        case '#tool-search': name = 'search_files'; args = { query: 'mock' }; break;
        case '#tool-date': name = 'get_datetime'; break;
        case '#tool-write': name = 'write_file'; args = { name: first, content: `# Notes${nl}${nl}Written by the mock model.${nl}` }; break;
        case '#tool-append': name = 'append_file'; args = { name: first, content: `${nl}Appended by the mock model.${nl}` }; break;
        case '#tool-edit': name = 'edit_file'; args = { name: first, old_text: 'Written by', new_text: 'Edited by' }; break;
        case '#tool-rename': name = 'rename_file'; args = { name: first, new_name: second }; break;
        case '#tool-delete': name = 'delete_file'; args = { name: first }; break;
        case '#tool-error': name = offered.has('write_file') ? 'write_file' : 'read_file'; args = null; break;
        case '#tool-conv-list': name = 'list_conversations'; break;
        case '#tool-conv-search': name = 'search_conversations'; args = { query: 'mock' }; break;
        case '#tool-conv-read': name = 'read_conversation'; args = { id }; break;
        case '#tool-conv-rename': name = 'rename_conversation'; args = { title: 'Renamed by the mock' }; break;
        default: break;
      }
      if (!name || !offered.has(name)) continue;
      calls.push({
        id: `call_mock_${++counter}`,
        type: 'function',
        function: { name, arguments: args === null ? '{"name": "broken.md", "content": ' : JSON.stringify(args) },
      });
    }
    return calls;
  }

  function buildAnswer(body, keywords) {
    const messages = body.messages;
    const userMessages = messages.filter((m) => m.role === 'user');
    const turn = userMessages.length;
    const prompt = textOf(userMessages.at(-1)?.content).replace(/#[\w-]+/g, '').trim();

    // Tools: a call while no result came back (always with #tool-loop),
    // then a text answer listing the results.
    const offered = new Set((Array.isArray(body.tools) ? body.tools : []).map((t) => t?.function?.name).filter(Boolean));
    const lastUser = messages.findLastIndex((m) => m.role === 'user');
    const results = messages.slice(lastUser + 1).filter((m) => m.role === 'tool');
    const toolKeywords = [...keywords].some((k) => k.startsWith('#tool-'));
    if (offered.size && body.tool_choice !== 'none' && toolKeywords && (!results.length || keywords.has('#tool-loop'))) {
      const calls = mockToolCalls(textOf(userMessages.at(-1)?.content), offered);
      if (calls.length) return toolCallAnswer(body, calls, results.length);
    }

    let content = keywords.has('#long') ? longAnswer(turn) : ANSWERS[(turn - 1) % ANSWERS.length](turn, prompt);
    if (keywords.has('#buttons')) content += `
What next?

${BUTTONS_BLOCK}`;
    if (keywords.has('#attachments')) content = describeParts(userMessages.at(-1)?.content);
    if (toolKeywords) {
      const nl = String.fromCharCode(10);
      const lines = results.map((m, i) => `${i + 1}. ${String(m.content ?? '').slice(0, 300).replace(/\s+/g, ' ')}`);
      content = `Mock answer after ${results.length} tool result${results.length === 1 ? '' : 's'}.${nl}${nl}${lines.join(nl)}${lines.length ? nl + nl : ''}Tools offered: ${offered.size ? [...offered].join(', ') : 'none'}${body.tool_choice ? ` (tool_choice: ${body.tool_choice})` : ''}.${nl}`;
    }
    // OpenRouter server tools offered (run by OpenRouter: never sent back as tool calls).
    const serverTools = (Array.isArray(body.tools) ? body.tools : []).map((t) => t?.type).filter((t) => typeof t === 'string' && t.startsWith('openrouter:'));
    const annotations = [];
    let serverUse = null;
    if (keywords.has('#web')) {
      const nl = String.fromCharCode(10);
      if (serverTools.includes('openrouter:web_search')) {
        const pages = [
          ['https://example.com/mock-search/first', 'First mock search result'],
          ['https://example.org/docs/page?id=2', 'Second result: documentation page'],
          ['https://www.example.net/news/third', ''],
        ];
        for (const [url, title] of pages) {
          annotations.push({ type: 'url_citation', url_citation: { url, title, start_index: 0, end_index: 0, content: `Excerpt of ${url} (mock).`, uncited: true } });
        }
        const date = serverTools.includes('openrouter:datetime') ? 1 : 0;
        serverUse = { web_search_requests: 1, tool_calls_requested: 1 + date, tool_calls_executed: 1 + date };
        content = `Mock answer from a web search: three pages found (see the sources).${nl}${nl}According to the first result, this is a mock 【https://example.com/mock-search/first】.${nl}`;
      } else content = `No web search: openrouter:web_search was not offered.${String.fromCharCode(10)}`;
    }
    if (serverTools.length && (keywords.has('#web') || toolKeywords)) {
      content += `${String.fromCharCode(10)}Server tools offered: ${serverTools.join(', ')}${body.max_tool_calls ? ` (max_tool_calls: ${body.max_tool_calls})` : ''}.${String.fromCharCode(10)}`;
    }
    if (keywords.has('#empty')) content = '';

    const wantsImage = keywords.has('#image') || (Array.isArray(body.modalities) && body.modalities.includes('image'));
    const images = [];
    if (wantsImage) {
      const previous = messages.filter((m) => m.role === 'assistant')
        .reduce((n, m) => n + (Array.isArray(m.images) ? m.images.length : 0), 0);
      content = `Here is a generated image (request modalities: ${JSON.stringify(body.modalities ?? null)}; images re-sent in the history: ${previous}).`;
      images.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${samplePng}` }, index: 0 });
    }
    if (keywords.has('#badimage')) {
      images.push({ type: 'image_url', image_url: { url: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}` }, index: images.length });
    }

    if (keywords.has('#encrypted')) {
      const back = messages.filter((m) => m.role === 'assistant' && Array.isArray(m.reasoning_details))
        .flatMap((m) => m.reasoning_details).filter((d) => d?.type === 'reasoning.encrypted')
        .reduce((n, d) => n + (typeof d.data === 'string' ? d.data.length : 0), 0);
      content += ` Answer with encrypted reasoning (encrypted reasoning re-sent in the history: ${back} characters).`;
    }

    const wantsReasoning = keywords.has('#reasoning') || (body.reasoning && body.reasoning.effort !== 'none' && body.reasoning.enabled !== false);
    const reasoningText = wantsReasoning
      ? [`The user is on turn ${turn}. I should produce a mock answer with some Markdown.`,
        'First, I will think about the structure: a heading, a few paragraphs, maybe a list or a table.',
        'Then I will write the answer itself, keeping it short and clear.'].join(String.fromCharCode(10, 10))
      : null;

    const message = { role: 'assistant', content, refusal: null };
    if (annotations.length) message.annotations = annotations;
    if (images.length) message.images = images;
    if (keywords.has('#audio')) {
      message.content = '';
      message.audio = { id: `audio_mock_${Date.now()}`, data: sampleWav, transcript: 'Hello, this is a short mock audio answer.', expires_at: Math.floor(Date.now() / 1000) + 3600 };
    }
    if (reasoningText) {
      message.reasoning = reasoningText;
      message.reasoning_details = [{ type: 'reasoning.text', text: reasoningText, format: 'unknown', index: 0 }];
    }
    if (keywords.has('#encrypted')) {
      const details = message.reasoning_details ?? [];
      details.push({ type: 'reasoning.encrypted', data: 'QUJD'.repeat(10000), format: 'google-gemini-v1', index: details.length });
      message.reasoning_details = details;
    }

    const promptTokens = estimateTokens(messages.map((m) => textOf(m.content)).join('\n'));
    const reasoningTokens = reasoningText ? estimateTokens(reasoningText) : 0;
    const completionTokens = estimateTokens(content) + reasoningTokens;
    const sessionKey = body.session_id || body.user || null;
    const cachedTokens = sessionKey && sessions.has(sessionKey) ? Math.min(sessions.get(sessionKey), promptTokens) : 0;
    if (sessionKey) sessions.set(sessionKey, promptTokens);

    const free = isFree(body.model);
    const promptCost = free ? 0 : ((promptTokens - cachedTokens) * 1e-6 + cachedTokens * 0.25e-6);
    const completionCost = free ? 0 : completionTokens * 2e-6;
    const cost = Number((promptCost + completionCost + (serverUse ? 0.005 : 0)).toFixed(10));

    const finish = keywords.has('#length') ? 'length' : 'stop';
    const response = {
      id: `gen-mock-${Date.now()}-${++counter}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body.model === 'openrouter/free' ? 'mock/free-model-a:free' : body.model,
      provider: 'Mock',
      system_fingerprint: null,
      service_tier: null,
      choices: [{ index: 0, logprobs: null, finish_reason: finish, native_finish_reason: finish, message }],
    };
    if (!keywords.has('#nousage')) {
      response.usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        cost,
        is_byok: false,
        prompt_tokens_details: { cached_tokens: cachedTokens, cache_write_tokens: cachedTokens ? 0 : promptTokens, audio_tokens: 0, video_tokens: 0 },
        cost_details: {
          upstream_inference_cost: cost,
          upstream_inference_prompt_cost: Number(promptCost.toFixed(10)),
          upstream_inference_completions_cost: Number(completionCost.toFixed(10)),
        },
        completion_tokens_details: { reasoning_tokens: reasoningTokens, image_tokens: 0, audio_tokens: 0 },
      };
      if (serverUse) response.usage.server_tool_use_details = serverUse;
      if (keywords.has('#nocost')) {
        delete response.usage.cost;
        delete response.usage.cost_details;
      }
    }
    return response;
  }

  /** Answer asking for tool calls (finish_reason "tool_calls"). */
  function toolCallAnswer(body, calls, round) {
    const promptTokens = estimateTokens(body.messages.map((m) => textOf(m.content)).join('\n'));
    const completionTokens = estimateTokens(calls.map((c) => c.function.name + c.function.arguments).join(''));
    const cost = isFree(body.model) ? 0 : Number((promptTokens * 1e-6 + completionTokens * 2e-6).toFixed(10));
    log(`[mock] -> tool calls (round ${round + 1}): ${calls.map((c) => c.function.name).join(', ')}`);
    return {
      id: `gen-mock-${Date.now()}-${++counter}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body.model === 'openrouter/free' ? 'mock/free-model-a:free' : body.model,
      provider: 'Mock',
      choices: [{ index: 0, logprobs: null, finish_reason: 'tool_calls', native_finish_reason: 'tool_calls', message: { role: 'assistant', content: '', refusal: null, tool_calls: calls } }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens, cost },
    };
  }

  /** Chunks (data objects) of a streamed answer built from a complete one. */
  function toChunks(answer, body) {
    const base = { id: answer.id, object: 'chat.completion.chunk', created: answer.created, model: answer.model, provider: answer.provider };
    const choice = answer.choices[0];
    const message = choice.message;
    const chunk = (delta, extra = {}) => ({ ...base, choices: [{ index: 0, delta, finish_reason: null, native_finish_reason: null }], ...extra });
    const pieces = (text, size) => {
      const out = [];
      for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
      return out;
    };
    const chunks = [];
    if (message.reasoning) {
      for (const p of pieces(message.reasoning, 16)) {
        chunks.push(chunk({ role: 'assistant', content: '', reasoning: p, reasoning_details: [{ type: 'reasoning.text', text: p, format: 'unknown', index: 0 }] }));
      }
    }
    // Citations: one annotation per chunk, before the content (as OpenRouter does).
    for (const a of message.annotations ?? []) chunks.push(chunk({ role: 'assistant', content: '', annotations: [a] }));
    for (const p of pieces(message.content ?? '', 16)) chunks.push(chunk({ role: 'assistant', content: p }));
    // Tool calls: id, type and name first, then the arguments in pieces.
    (message.tool_calls ?? []).forEach((call, index) => {
      chunks.push(chunk({ role: 'assistant', content: null, tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.function.name, arguments: '' } }] }));
      for (const p of pieces(call.function.arguments, 20)) chunks.push(chunk({ tool_calls: [{ index, function: { arguments: p } }] }));
    });
    for (const d of message.reasoning_details ?? []) {
      if (d.type === 'reasoning.encrypted') chunks.push(chunk({ role: 'assistant', content: '', reasoning_details: [d] }));
    }
    if (message.images) chunks.push(chunk({ role: 'assistant', content: '', images: message.images }));
    if (message.audio) {
      const { id, transcript, expires_at: expiresAt } = message.audio;
      if (body.audio?.format === 'pcm16') {
        // OpenRouter / OpenAI: raw PCM16 (24 kHz mono) in several deltas, no format field.
        const data = pcmTone.toString('base64');
        const parts = pieces(data, Math.ceil(data.length / 16) * 4);
        const words = pieces(transcript, Math.ceil(transcript.length / parts.length));
        parts.forEach((p, i) => chunks.push(chunk({ audio: { id, data: p, transcript: words[i] ?? '', expires_at: expiresAt } })));
      } else chunks.push(chunk({ audio: message.audio }));
    }
    const last = { ...base, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason, native_finish_reason: choice.finish_reason }] };
    if (answer.usage && body.stream_options?.include_usage) {
      // OpenAI / Groq style: usage in an extra chunk with no choices.
      chunks.push(last, { ...base, choices: [], usage: answer.usage });
    } else chunks.push(answer.usage ? { ...last, usage: answer.usage } : last); // OpenRouter style
    return chunks;
  }

  /**
   * Streamed answer (Server-Sent Events): headers at once, keep-alive
   * comments while "thinking", then the chunks. #stall stops sending after
   * a few chunks, #streamerror sends an error event, #cut closes the
   * connection without [DONE].
   */
  function streamChat(res, body, keywords, wait) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (data) => res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
    const timers = [];
    const keepAliveTimer = setInterval(() => res.write(': OPENROUTER PROCESSING\n\n'), keepAlive);
    const step = keywords.has('#slow') ? slowChunkDelay ?? chunkDelay * 5 : chunkDelay;
    timers.push(setTimeout(() => {
      clearInterval(keepAliveTimer);
      if (keywords.has('#error200')) {
        log('[mock] -> stream: error event');
        send({ error: ERRORS[502], choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] });
        return res.end();
      }
      const answer = buildAnswer(body, keywords);
      const chunks = toChunks(answer, body);
      const breakAt = keywords.has('#stall') || keywords.has('#streamerror') || keywords.has('#cut') ? Math.min(3, chunks.length - 1) : Infinity;
      let i = 0;
      const next = () => {
        if (i === breakAt) {
          if (keywords.has('#stall')) return log('[mock] -> stream stalled');
          if (keywords.has('#streamerror')) {
            log('[mock] -> stream: error event after some content');
            send({ id: answer.id, object: 'chat.completion.chunk', error: ERRORS[502], choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] });
            return res.end();
          }
          log('[mock] -> stream cut');
          return res.end();
        }
        if (i === chunks.length) {
          send('[DONE]');
          log(`[mock] -> 200 streamed (${chunks.length} chunks, ${answer.usage?.completion_tokens ?? '?'} completion tokens)`);
          return res.end();
        }
        send(chunks[i++]);
        timers.push(setTimeout(next, step));
      };
      next();
    }, wait));
    res.on('close', () => {
      clearInterval(keepAliveTimer);
      for (const t of timers) clearTimeout(t);
      if (!res.writableEnded) log('[mock] -> client aborted');
    });
  }

  /** Title asked for explicitly in a message, as an obedient model would return it. */
  function explicitTitle(text) {
    const patterns = [
      /^\s*(?:title|titre)\s*:\s*(.+)$/im,
      /(?:^|\s)(?:set|use)\s+["«“]?(.+?)["»”]?\s+as\s+(?:the\s+)?title(?:[\s.!]|$)/im,
      /(?:^|\s)call\s+(?:this|the)\s+conversation\s+["«“]?(.+?)["»”]?\s*(?:[.!]|$)/im,
      /(?:^|\s)(?:définis|utilise|mets)\s+["«“]?(.+?)["»”]?\s+comme\s+(?:le\s+)?titre(?:[\s.!]|$)/im,
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) return m[1].trim();
    }
    return null;
  }

  function handleTitle(req, res, body, text) {
    const keywords = new Set((text.match(/#\w+/g) || []).map((k) => k.toLowerCase()));
    const clean = text.replace(/#\w+/g, '').trim();
    log(`[mock] title: model=${body.model} max_tokens=${body.max_tokens ?? body.max_completion_tokens ?? '-'}${keywords.size ? ` keywords=${[...keywords].join(',')}` : ''}`);
    if (verbose) log(JSON.stringify(body, null, 2));
    const timer = setTimeout(() => {
      if (keywords.has('#titlefail')) {
        log('[mock] -> title HTTP 500');
        return sendJson(res, 500, { error: ERRORS[500] });
      }
      let title = explicitTitle(clean) ?? `Mock title: ${clean.split(/\s+/).filter(Boolean).slice(0, 3).join(' ')}`;
      if (keywords.has('#titlemd')) title = `**"${title}".**`;
      if (keywords.has('#titleempty')) title = '';
      const promptTokens = estimateTokens(body.messages.map((m) => textOf(m.content)).join(' '));
      const completionTokens = estimateTokens(title);
      const cost = isFree(body.model) ? 0 : Number((promptTokens * 0.1e-6 + completionTokens * 0.4e-6).toFixed(10));
      log(`[mock] -> title ${JSON.stringify(title)}`);
      sendJson(res, 200, {
        id: `gen-mock-title-${Date.now()}-${++counter}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        provider: 'Mock',
        choices: [{ index: 0, finish_reason: 'stop', native_finish_reason: 'stop', message: { role: 'assistant', content: title, refusal: null } }],
        usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens, cost },
      });
    }, keywords.has('#titleslow') ? slow : Math.min(delay, 300));
    res.on('close', () => {
      if (!res.writableEnded) {
        clearTimeout(timer);
        log('[mock] -> title request aborted');
      }
    });
  }

  function handleChat(req, res, raw) {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, { error: { message: 'Mock: body is not valid JSON', code: 400 } });
    }
    if (typeof body.model !== 'string' || !body.model) {
      return sendJson(res, 400, { error: { message: 'Mock: "model" is required', code: 400 } });
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return sendJson(res, 400, { error: { message: 'Mock: "messages" must be a non-empty array', code: 400 } });
    }
    const lastUser = body.messages.filter((m) => m.role === 'user').at(-1);
    const systemText = textOf(body.messages.find((m) => m.role === 'system')?.content);
    const titleMatch = /title/i.test(systemText) && textOf(lastUser?.content).match(/^<message>\s([\s\S]*)\s<\/message>$/);
    if (titleMatch) return handleTitle(req, res, body, titleMatch[1]);
    const keywords = new Set((textOf(lastUser?.content).match(/#[\w-]+/g) || []).map((k) => k.toLowerCase()));

    const { messages, ...params } = body;
    const system = messages.find((m) => m.role === 'system');
    log(`[mock] chat: model=${body.model} messages=${messages.length}${system ? ` system=${JSON.stringify(textOf(system.content).slice(0, 40))}` : ''} ` +
      `params=${JSON.stringify({ ...params, ...(params.tools ? { tools: params.tools.map((t) => t?.function?.name ?? t?.type) } : {}) })}${keywords.size ? ` keywords=${[...keywords].join(',')}` : ''}`);
    if (verbose) log(JSON.stringify(body, null, 2));

    if (strict || keywords.has('#strict')) {
      const unsupported = Object.keys(body).find((k) => !STANDARD_PARAMS.has(k));
      if (unsupported) {
        log(`[mock] -> HTTP 400 (strict: ${unsupported})`);
        return sendJson(res, 400, { error: { message: `property '${unsupported}' is unsupported`, type: 'invalid_request_error' } });
      }
    }
    if (keywords.has('#network')) {
      log('[mock] -> connection destroyed');
      return req.socket.destroy();
    }
    if (keywords.has('#timeout')) {
      log('[mock] -> never answering');
      return; // the 'close' handler logs the abort
    }

    const wait = keywords.has('#slow') ? slow : delay;
    const afterUser = body.messages.slice(body.messages.findLastIndex((m) => m.role === 'user') + 1);
    const errorKey = keywords.has('#tool-fail') && afterUser.some((m) => m.role === 'tool')
      ? '#error500'
      : [...keywords].find((k) => /^#error\d{3}$/.test(k));
    // HTTP errors come before any stream; everything else is streamed when asked.
    if (body.stream && (!errorKey || errorKey === '#error200')) return streamChat(res, body, keywords, wait);
    const timer = setTimeout(() => {
      if (errorKey === '#error200') {
        log('[mock] -> 200 with error body');
        return sendJson(res, 200, { error: ERRORS[502] });
      }
      if (errorKey) {
        const status = Number(errorKey.slice(6));
        log(`[mock] -> HTTP ${status}`);
        return sendJson(res, status, { error: ERRORS[status] ?? { message: `Simulated error ${status}`, code: status } });
      }
      const answer = buildAnswer(body, keywords);
      log(`[mock] -> 200 (${answer.usage?.completion_tokens ?? '?'} completion tokens)`);
      sendJson(res, 200, answer);
    }, wait);
    res.on('close', () => {
      if (!res.writableEnded) {
        clearTimeout(timer);
        log('[mock] -> client aborted');
      }
    });
  }

  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      log('[mock] models');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(modelsFixture);
    }
    if (req.method === 'GET' && url.pathname === '/v1/credits') {
      return sendJson(res, 200, { data: { total_credits: 28, total_usage: 14.937549336 } });
    }
    if (req.method === 'GET' && url.pathname === '/v1/key') {
      return sendJson(res, 200, { data: { limit: 100, limit_reset: null, limit_remaining: 85.103134664, usage: 14.896865336, is_free_tier: false, free_model_daily_requests: { used: 3, limit: 1000, remaining: 997 } } });
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => handleChat(req, res, Buffer.concat(chunks).toString('utf8')));
      return;
    }
    sendJson(res, 404, { error: { message: `Mock: no route for ${req.method} ${url.pathname}`, code: 404 } });
  });
}

// Run directly: node mock/server.js
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: process.env.MOCK_PORT || '3001' },
      delay: { type: 'string', default: '800' },
      slow: { type: 'string', default: '5000' },
      keepalive: { type: 'string', default: '1000' },
      'chunk-delay': { type: 'string', default: '20' },
      'slow-chunk-delay': { type: 'string', default: '300' },
      strict: { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false },
    },
  });
  const server = createMockServer({ delay: Number(values.delay), slow: Number(values.slow), keepAlive: Number(values.keepalive), chunkDelay: Number(values['chunk-delay']), slowChunkDelay: Number(values['slow-chunk-delay']), strict: values.strict, verbose: values.verbose });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Mock: port ${values.port} already in use.` : `Mock error: ${err.message}`);
    process.exit(1);
  });
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`Mock LLM server listening on http://127.0.0.1:${server.address().port}/v1/`);
  });
}
