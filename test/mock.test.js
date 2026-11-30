// Tests of the mock stub server: it must stay faithful to the real captured
// OpenRouter responses (mock/fixtures/*.real.json).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMockServer } from '../mock/server.js';

const realSuccess = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/chat-success.real.json', import.meta.url), 'utf8')).body;
const realError = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/chat-error.real.json', import.meta.url), 'utf8')).body;

let server;
let base;

before(async () => {
  server = createMockServer({ delay: 5, slow: 300, keepAlive: 100, log: () => {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/v1/`;
});

after(() => server.close());

function chat(body, signal) {
  return fetch(`${base}chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
}

const ask = (text, extra = {}) => ({ model: 'openrouter/free', messages: [{ role: 'user', content: text }], ...extra });

/** Recursively list "a.b.c" key paths of an object (arrays: first element). */
function keyPaths(obj, prefix = '') {
  if (Array.isArray(obj)) return obj.length ? keyPaths(obj[0], `${prefix}[]`) : [];
  if (obj === null || typeof obj !== 'object') return [];
  return Object.entries(obj).flatMap(([k, v]) => [`${prefix}${k}`, ...keyPaths(v, `${prefix}${k}.`)]);
}

test('models fixture', async () => {
  const body = await (await fetch(`${base}models`)).json();
  assert.ok(Array.isArray(body.data) && body.data.length > 5);
  assert.ok(body.data.some((m) => m.id === 'openrouter/free'));
  assert.ok(body.data.some((m) => !m.architecture.output_modalities.includes('text')), 'has a model without text output');
});

test('success response has the same shape as the real one', async () => {
  const res = await chat(ask('hello #reasoning'));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(new Set(keyPaths(body)), new Set(keyPaths(realSuccess)));
  assert.equal(body.model, 'mock/free-model-a:free', 'router picks another model');
  assert.equal(body.usage.cost, 0, 'free model');
  assert.match(body.choices[0].message.content, /# Mock answer 1/);
});

test('reasoning only when asked', async () => {
  const plain = await (await chat(ask('hello'))).json();
  assert.equal(plain.choices[0].message.reasoning, undefined);
  const asked = await (await chat(ask('hello', { reasoning: { effort: 'low' } }))).json();
  assert.ok(asked.choices[0].message.reasoning);
  assert.ok(asked.usage.completion_tokens_details.reasoning_tokens > 0);
});

test('cache simulation per session and cost for paid models', async () => {
  const first = await (await chat(ask('cache test', { model: 'paid/model', session_id: 's1' }))).json();
  assert.equal(first.usage.prompt_tokens_details.cached_tokens, 0);
  assert.ok(first.usage.cost > 0);
  const second = await (await chat({ model: 'paid/model', session_id: 's1', messages: [
    { role: 'user', content: 'cache test' }, first.choices[0].message, { role: 'user', content: 'again' },
  ] })).json();
  assert.ok(second.usage.prompt_tokens_details.cached_tokens > 0);
});

test('keywords: nousage, empty, length, long', async () => {
  assert.equal((await (await chat(ask('#nousage'))).json()).usage, undefined);
  assert.equal((await (await chat(ask('#empty'))).json()).choices[0].message.content, '');
  assert.equal((await (await chat(ask('#length'))).json()).choices[0].finish_reason, 'length');
  assert.ok((await (await chat(ask('#long'))).json()).choices[0].message.content.length > 2000);
});

test('HTTP errors use the real error shape', async () => {
  for (const status of [400, 401, 402, 429, 500, 502]) {
    const res = await chat(ask(`#error${status}`));
    assert.equal(res.status, status);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), Object.keys(realError));
    assert.equal(body.error.code, status);
    assert.equal(typeof body.error.message, 'string');
  }
});

test('error inside a 200 response', async () => {
  const res = await chat(ask('#error200'));
  assert.equal(res.status, 200);
  assert.ok((await res.json()).error);
});

test('timeout can be aborted, network error rejects', async () => {
  await assert.rejects(chat(ask('#timeout'), AbortSignal.timeout(100)), { name: 'TimeoutError' });
  await assert.rejects(chat(ask('#network')), TypeError);
});

test('slow answer uses the slow delay', async () => {
  const start = Date.now();
  await (await chat(ask('#slow'))).json();
  assert.ok(Date.now() - start >= 280);
});

test('invalid requests', async () => {
  assert.equal((await chat({ messages: [{ role: 'user', content: 'x' }] })).status, 400);
  assert.equal((await chat({ model: 'm', messages: [] })).status, 400);
  assert.equal((await fetch(`${base}nothing`)).status, 404);
});

/** Data events of an SSE text (comments counted apart). */
function sseEvents(text) {
  const blocks = text.split('\n\n').filter(Boolean);
  return {
    comments: blocks.filter((b) => b.startsWith(':')).length,
    data: blocks.filter((b) => b.startsWith('data: ')).map((b) => b.slice(6)),
  };
}

test('streaming: same keys as the real captured stream, keep-alive, usage styles', async () => {
  const real = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/chat-stream-success.real.json', import.meta.url), 'utf8'));
  const realChunk = JSON.parse(sseEvents(real.sse).data[0]);
  const res = await chat(ask('hello #reasoning #slow', { stream: true }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const { comments, data } = sseEvents(await res.text());
  assert.ok(comments >= 1, 'keep-alive comments while waiting');
  assert.equal(data.at(-1), '[DONE]');
  const chunks = data.slice(0, -1).map((d) => JSON.parse(d));
  for (const key of ['id', 'object', 'created', 'model', 'provider', 'choices']) assert.ok(key in chunks[0], key);
  assert.deepEqual(Object.keys(chunks[0].choices[0].delta).sort(), Object.keys(realChunk.choices[0].delta).sort());
  assert.ok(chunks.at(-1).usage, 'OpenRouter style: usage in the last chunk');
  // OpenAI / Groq style: an extra chunk without choices.
  const groq = sseEvents(await (await chat(ask('hi', { stream: true, stream_options: { include_usage: true } }))).text()).data;
  const last = JSON.parse(groq.at(-2));
  assert.deepEqual(last.choices, []);
  assert.ok(last.usage);
});

test('streaming: error event, cut, HTTP errors not streamed', async () => {
  const error = sseEvents(await (await chat(ask('x #streamerror', { stream: true }))).text()).data;
  assert.ok(JSON.parse(error.at(-1)).error);
  assert.ok(!error.includes('[DONE]'));
  const cut = sseEvents(await (await chat(ask('x #cut', { stream: true }))).text()).data;
  assert.ok(!cut.includes('[DONE]'));
  assert.equal(JSON.parse(cut.at(-1)).choices[0].finish_reason, null);
  assert.equal((await chat(ask('x #error429', { stream: true }))).status, 429);
  const e200 = sseEvents(await (await chat(ask('x #error200', { stream: true }))).text()).data;
  assert.ok(JSON.parse(e200[0]).error);
});

test('strict mode rejects non-standard properties like Groq', async () => {
  const realGroq = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/groq-chat-error.real.json', import.meta.url), 'utf8'));
  const res = await chat(ask('Hi #strict', { session_id: 'abc', max_tokens: 10 }));
  assert.equal(res.status, realGroq.status);
  assert.deepEqual(await res.json(), realGroq.body, 'same body as the real Groq error');
  const ok = await chat(ask('Hi #strict', { max_completion_tokens: 10, user: 'u' }));
  assert.equal(ok.status, 200, 'standard properties accepted');

  const strictServer = createMockServer({ delay: 5, strict: true, log: () => {} });
  await new Promise((resolve) => strictServer.listen(0, '127.0.0.1', resolve));
  try {
    const r = await fetch(`http://127.0.0.1:${strictServer.address().port}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ask('Hi', { reasoning: { effort: 'low' } })),
    });
    assert.equal(r.status, 400, 'strict option applies without keyword');
  } finally {
    strictServer.close();
  }
});
