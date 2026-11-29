// Mock stub server: a tiny OpenAI/OpenRouter-compatible endpoint for
// development without spending real quota. Fully independent from server/
// (no shared code); the application is pointed at it through "baseUrl".
//
// Usage: node mock/server.js [--port 3001] [--delay 800] [--slow 15000] [--strict] [--verbose]
//   --strict      every request is checked like #strict below
//
// Endpoints:
//   GET  /v1/models             -> mock/fixtures/models.json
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
//   #reasoning    include reasoning text (also when the request asks for reasoning)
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
//   #audio        answer with message.audio {id, data (fixtures/sample.wav),
//                 transcript, expires_at}, like OpenAI's non-streamed audio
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

export function createMockServer({ delay = 800, slow = 15000, strict = false, verbose = false, log = console.log } = {}) {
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

  function buildAnswer(body, keywords) {
    const messages = body.messages;
    const userMessages = messages.filter((m) => m.role === 'user');
    const turn = userMessages.length;
    const prompt = textOf(userMessages.at(-1)?.content).replace(/#\w+/g, '').trim();

    let content = keywords.has('#long') ? longAnswer(turn) : ANSWERS[(turn - 1) % ANSWERS.length](turn, prompt);
    if (keywords.has('#buttons')) content += `
What next?

${BUTTONS_BLOCK}`;
    if (keywords.has('#attachments')) content = describeParts(userMessages.at(-1)?.content);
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

    const wantsReasoning = keywords.has('#reasoning') || (body.reasoning && body.reasoning.effort !== 'none' && body.reasoning.enabled !== false);
    const reasoningText = wantsReasoning ? `The user is on turn ${turn}. I should produce a mock answer with some Markdown.` : null;

    const message = { role: 'assistant', content, refusal: null };
    if (images.length) message.images = images;
    if (keywords.has('#audio')) {
      message.content = '';
      message.audio = { id: `audio_mock_${Date.now()}`, data: sampleWav, transcript: 'Hello, this is a short mock audio answer.', expires_at: Math.floor(Date.now() / 1000) + 3600 };
    }
    if (reasoningText) {
      message.reasoning = reasoningText;
      message.reasoning_details = [{ type: 'reasoning.text', text: reasoningText, format: 'unknown', index: 0 }];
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
    const cost = Number((promptCost + completionCost).toFixed(10));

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
      if (keywords.has('#nocost')) {
        delete response.usage.cost;
        delete response.usage.cost_details;
      }
    }
    return response;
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
    if (body.stream) {
      return sendJson(res, 400, { error: { message: 'Mock: streaming is not supported', code: 400 } });
    }

    const lastUser = body.messages.filter((m) => m.role === 'user').at(-1);
    const keywords = new Set((textOf(lastUser?.content).match(/#\w+/g) || []).map((k) => k.toLowerCase()));

    const { messages, ...params } = body;
    const system = messages.find((m) => m.role === 'system');
    log(`[mock] chat: model=${body.model} messages=${messages.length}${system ? ` system=${JSON.stringify(textOf(system.content).slice(0, 40))}` : ''} ` +
      `params=${JSON.stringify(params)}${keywords.size ? ` keywords=${[...keywords].join(',')}` : ''}`);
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
    const timer = setTimeout(() => {
      const errorKey = [...keywords].find((k) => /^#error\d{3}$/.test(k));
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
      slow: { type: 'string', default: '15000' },
      strict: { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false },
    },
  });
  const server = createMockServer({ delay: Number(values.delay), slow: Number(values.slow), strict: values.strict, verbose: values.verbose });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Mock: port ${values.port} already in use.` : `Mock error: ${err.message}`);
    process.exit(1);
  });
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`Mock LLM server listening on http://127.0.0.1:${server.address().port}/v1/`);
  });
}
