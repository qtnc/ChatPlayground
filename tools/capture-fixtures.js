// Development tool: capture real responses from the configured endpoint and
// save them as fixtures for the mock stub server.
//
// Usage:
//   node tools/capture-fixtures.js [options] models          GET {baseUrl}models (no chat quota used)
//   node tools/capture-fixtures.js [options] chat [model]    ONE chat completion (uses quota!)
//   node tools/capture-fixtures.js [options] followup [model]
//       ONE chat completion (uses quota!) continuing the conversation of the
//       last saved chat success: its assistant message is re-sent as the app
//       would send it (assistantMessages option), then a second user message.
//   node tools/capture-fixtures.js [options] stream [model]
//       ONE streamed chat completion (uses quota!), same prompt as "chat":
//       the raw SSE text is saved (chat-stream.real.json, field "sse").
//   node tools/capture-fixtures.js [options] servertools [model] [--no-stream]
//       ONE chat completion (uses quota and a little money: one Parallel
//       "turbo" web search, about 0.001 USD) with OpenRouter server tools
//       (openrouter:datetime, openrouter:web_search, openrouter:web_fetch)
//       mixed with one function tool; streamed unless --no-stream
//       (servertools-stream.real.json / servertools.real.json).
//
// Options:
//   --config <file>   configuration file (default: config.json)
//   --provider <name> provider (default: the one of the default model)
//   --prefix <name>   fixture name prefix, e.g. "groq" -> groq-chat-success.real.json
//
// Request bodies are built by server/llm.js (buildRequestBody) with the
// compatibility options of the configuration, so a capture checks exactly
// what the app sends. The API key is read through server/config.js and never
// written anywhere: only request and response bodies (and status) are saved.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { loadConfig, ROOT_DIR } from '../server/config.js';
import { buildRequestBody } from '../server/llm.js';
import { findProvider, providerNames } from '../server/providers.js';

const FIXTURES_DIR = path.join(ROOT_DIR, 'mock', 'fixtures');
const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: { config: { type: 'string' }, provider: { type: 'string' }, prefix: { type: 'string' }, 'no-stream': { type: 'boolean' } },
});
const { config, getApiKey } = loadConfig({ configPath: opts.config });
const provider = findProvider(config, opts.provider ?? config.defaultModel.provider);
if (!provider) {
  console.error(`Provider not available. Providers: ${providerNames(config).join(', ')}`);
  process.exit(1);
}
const defaultModel = provider.name === config.defaultModel.provider ? config.defaultModel.model : null;
const fixtureName = (name) => (opts.prefix ? `${opts.prefix}-${name}` : name);

function headers() {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json', ...provider.extraHeaders };
  const key = getApiKey(provider.name);
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

function save(name, data) {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  const file = path.join(FIXTURES_DIR, fixtureName(name));
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`Saved ${path.relative(ROOT_DIR, file)}`);
}

async function captureModels() {
  const res = await fetch(new URL('models', provider.baseUrl), { headers: headers() });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { nonJsonBody: text }; }
  console.log(`HTTP ${res.status}, ${body.data?.length ?? 0} models`);
  // Full list kept out of git (may be large); a trimmed copy is built by the caller.
  save('models-full.local.json', body);
}

const compat = () => ({
  sessionIdField: provider.sessionIdField, assistantMessages: provider.assistantMessages, maxTokensField: provider.maxTokensField,
});

async function post(request, kind) {
  const started = Date.now();
  const res = await fetch(new URL('chat/completions', provider.baseUrl), {
    method: 'POST', headers: headers(), body: JSON.stringify(request),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { nonJsonBody: text }; }
  console.log(`HTTP ${res.status} in ${Date.now() - started} ms`);
  if (!res.ok) console.log(JSON.stringify(body, null, 2));
  // Rate limit headers (Groq: x-ratelimit-*), useful to understand quotas.
  const rateLimit = Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('x-ratelimit') || k === 'retry-after'));
  save(`${kind}-${res.ok ? 'success' : 'error'}.real.json`, { request, status: res.status, rateLimit, body });
}

const userMsg = (content) => ({ role: 'user', content });

async function captureChat(model) {
  const request = buildRequestBody({
    model,
    messages: [userMsg('Reply in Markdown: a level-1 heading "Test", then a list of two fruits. Nothing else.')],
    systemPrompt: 'You are a concise assistant.',
    settings: { maxTokens: 1000 },
    sessionId: randomUUID(),
    extraBody: provider.extraBody,
    compat: compat(),
  });
  await post(request, 'chat');
}

async function captureFollowup(model) {
  const previous = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, fixtureName('chat-success.real.json')), 'utf8'));
  const firstUser = previous.request.messages.find((m) => m.role === 'user');
  const request = buildRequestBody({
    model,
    messages: [
      userMsg(firstUser.content),
      { role: 'assistant', raw: previous.body.choices[0].message },
      userMsg('Add a third fruit. Same format.'),
    ],
    systemPrompt: 'You are a concise assistant.',
    settings: { maxTokens: 1000 },
    sessionId: previous.request.session_id ?? randomUUID(),
    extraBody: provider.extraBody,
    compat: compat(),
  });
  await post(request, 'followup');
}

async function captureStream(model) {
  const request = buildRequestBody({
    model,
    messages: [userMsg('Reply in Markdown: a level-1 heading "Test", then a list of two fruits. Nothing else.')],
    systemPrompt: 'You are a concise assistant.',
    settings: { maxTokens: 1000 },
    sessionId: randomUUID(),
    extraBody: provider.extraBody,
    compat: compat(),
    stream: true,
    streamUsage: provider.streamUsage,
  });
  const started = Date.now();
  const res = await fetch(new URL('chat/completions', provider.baseUrl), {
    method: 'POST', headers: { ...headers(), Accept: 'text/event-stream' }, body: JSON.stringify(request),
  });
  const sse = await res.text();
  console.log(`HTTP ${res.status} in ${Date.now() - started} ms, ${sse.length} characters, content-type ${res.headers.get('content-type')}`);
  const rateLimit = Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('x-ratelimit') || k === 'retry-after'));
  save(`chat-stream-${res.ok ? 'success' : 'error'}.real.json`, { request, status: res.status, rateLimit, sse });
}

async function captureServerTools(model) {
  const stream = !opts['no-stream'];
  const tools = [
    { type: 'openrouter:datetime', parameters: { timezone: 'Europe/Zurich' } },
    { type: 'openrouter:web_search', parameters: { engine: 'parallel', mode: 'turbo', max_results: 3 } },
    { type: 'openrouter:web_fetch', parameters: { engine: 'openrouter', max_content_tokens: 4000 } },
    {
      type: 'function',
      function: {
        name: 'list_files',
        description: 'List the files of the user workspace.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
    },
  ];
  const request = buildRequestBody({
    model,
    messages: [userMsg('What is the date and time now? Then search the web once for the latest Node.js LTS version and answer in two short sentences, citing your source.')],
    systemPrompt: 'You are a concise assistant.',
    settings: { maxTokens: 2000 },
    sessionId: randomUUID(),
    extraBody: provider.extraBody,
    compat: compat(),
    stream,
    streamUsage: provider.streamUsage,
    tools,
  });
  request.max_tool_calls = 4;
  const started = Date.now();
  const res = await fetch(new URL('chat/completions', provider.baseUrl), {
    method: 'POST', headers: { ...headers(), Accept: stream ? 'text/event-stream' : 'application/json' }, body: JSON.stringify(request),
  });
  const text = await res.text();
  console.log(`HTTP ${res.status} in ${Date.now() - started} ms, ${text.length} characters, content-type ${res.headers.get('content-type')}`);
  let body = null;
  if (!stream) { try { body = JSON.parse(text); } catch { body = { nonJsonBody: text }; } }
  const rateLimit = Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('x-ratelimit') || k === 'retry-after'));
  save(`servertools${stream ? '-stream' : ''}.real.json`, { request, status: res.status, rateLimit, ...(stream ? { sse: text } : { body }) });
}

const [cmd, arg] = positionals;
if (cmd && cmd !== 'models' && !arg && !defaultModel) {
  console.error('Give a model id: the default model belongs to another provider.');
  process.exit(1);
}
if (cmd === 'models') await captureModels();
else if (cmd === 'chat') await captureChat(arg || defaultModel);
else if (cmd === 'followup') await captureFollowup(arg || defaultModel);
else if (cmd === 'stream') await captureStream(arg || defaultModel);
else if (cmd === 'servertools') await captureServerTools(arg || defaultModel);
else {
  console.error('Usage: node tools/capture-fixtures.js [--config file] [--provider name] [--prefix name] models | chat [model] | followup [model] | stream [model] | servertools [model] [--no-stream]');
  process.exit(1);
}
