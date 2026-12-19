// Conversation totals and context size (step 15).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { createI18n } from '../server/i18n.js';
import { conversationTotals, contextLengthFor } from '../server/totals.js';
import { totalsBlock, totalsSummary, totalsLines } from '../server/views/totals.js';
import { tempStorage, testConfig } from './helpers.js';

const i18n = createI18n();
const ctxOf = (locale, extra = {}) => ({ locale, formatLocale: locale, t: (key, params) => i18n.t(locale, key, params), ...extra });
const en = ctxOf('en');
const fr = ctxOf('fr');

const date = '2026-11-28T10:00:00.000Z';
const user = (content) => ({ role: 'user', content, date });
function answer(model, usage, cost) {
  return { role: 'assistant', date, raw: { role: 'assistant', content: 'a' }, model, usage, ...(cost === undefined ? {} : { cost }) };
}
function usage(prompt, completion, { cached = 0, written = 0, reasoning = 0, cost } = {}) {
  return {
    prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion,
    ...(cost === undefined ? {} : { cost }),
    prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: written },
    completion_tokens_details: { reasoning_tokens: reasoning },
  };
}

const MESSAGES = [
  user('q1'),
  answer('model/a', usage(100, 20, { written: 100, reasoning: 5 }), 0.001),
  user('q2'),
  answer('model/b', usage(150, 30, { cached: 100, cost: 0.0005 })), // cost only in usage
  user('q3'),
  answer('model/a', usage(220, 40, { cached: 150, reasoning: 10 }), 0.002),
];

test('totals: sums of tokens and cost, models in order of first use, context', () => {
  const t = conversationTotals(MESSAGES, { contextLength: 1000 });
  assert.equal(t.answers, 3);
  assert.equal(t.promptTokens, 470);
  assert.equal(t.completionTokens, 90);
  assert.equal(t.cachedTokens, 250);
  assert.equal(t.cacheWriteTokens, 100);
  assert.equal(t.reasoningTokens, 15);
  assert.ok(Math.abs(t.cost - 0.0035) < 1e-12);
  assert.equal(t.costUnknown, 0);
  assert.deepEqual(t.models, [{ model: 'model/a', count: 2 }, { model: 'model/b', count: 1 }]);
  // Context = prompt + completion tokens of the last answer.
  assert.deepEqual(t.context, { tokens: 260, limit: 1000, ratio: 0.26 });
});

test('totals: no answer, unknown values, partial cost, unknown limit', () => {
  const none = conversationTotals([user('q')]);
  assert.equal(none.answers, 0);
  assert.equal(none.promptTokens, null);
  assert.equal(none.cost, null);
  assert.equal(none.context, null);
  assert.deepEqual(none.models, []);
  assert.equal(conversationTotals(undefined).answers, 0);

  const partial = conversationTotals([
    user('q'), answer('m', null), // no usage at all (e.g. #nousage)
    user('q'), answer('m', { total_tokens: 70 }, 0.01), // only a total
    user('q'), answer('', null),
  ]);
  assert.equal(partial.answers, 3);
  assert.equal(partial.promptTokens, null);
  assert.equal(partial.cost, 0.01);
  assert.equal(partial.costUnknown, 2);
  assert.deepEqual(partial.models, [{ model: 'm', count: 2 }]);
  // The last answer has no usage: the context comes from the last one that has.
  assert.deepEqual(partial.context, { tokens: 70, limit: null, ratio: null });

  // Invalid context lengths are ignored.
  assert.equal(conversationTotals(MESSAGES, { contextLength: 0 }).context.limit, null);
  assert.equal(conversationTotals(MESSAGES, { contextLength: Number.NaN }).context.limit, null);
});

test('contextLengthFor: selected model first, else the model of the last answer', () => {
  const known = new Map([['sel', { contextLength: 8000 }], ['model/a', { contextLength: 4000 }], ['router', { contextLength: null }]]);
  const models = { peek: ({ model }) => known.get(model) ?? null };
  assert.equal(contextLengthFor({ settings: { model: 'sel' }, messages: MESSAGES }, models), 8000);
  assert.equal(contextLengthFor({ settings: { model: 'router' }, messages: MESSAGES }, models), 4000);
  assert.equal(contextLengthFor({ settings: { model: 'unknown' }, messages: [] }, models), null);
  assert.equal(contextLengthFor({ settings: { model: 'sel' } }, null), null);
});

test('totals view: summary and lines, en and fr', () => {
  const t = conversationTotals(MESSAGES, { contextLength: 1000 });
  assert.equal(totalsSummary(en, t), '3 answers, $0.0035, context 26%');
  const { lines, models } = totalsLines(en, t);
  assert.deepEqual(lines, [
    'Answers: 3',
    'Tokens: 470 in, 90 out, 250 cached, 100 written to cache, 15 reasoning',
    'Cost: $0.0035',
    'Context of the last request: 260 tokens of 1,000 (26%)',
  ]);
  assert.deepEqual(models, ['model/a (2 answers)', 'model/b (1 answer)']);

  const frSummary = totalsSummary(fr, t);
  assert.match(frSummary, /^3 réponses, 0,0035\s\$US, contexte 26\s%$/);
  assert.match(totalsLines(fr, t).lines[3], /^Contexte de la dernière requête : 260 jetons sur 1\s000 \(26\s%\)$/);

  const one = conversationTotals([user('q'), answer('m', { total_tokens: 70 })]);
  assert.equal(totalsSummary(en, one), '1 answer, context 70 tokens');
  assert.deepEqual(totalsLines(en, one).lines, [
    'Answers: 1', 'Cost: unknown', 'Context of the last request: 70 tokens (context length of the model unknown)',
  ]);
  const partial = conversationTotals([user('q'), answer('m', null, 0.5), user('q'), answer('m', null)]);
  assert.equal(totalsLines(en, partial).lines[1], 'Cost: at least $0.5 (some costs unknown)');

  // numberLocale from the config applies.
  const swiss = totalsLines(ctxOf('fr', { numberLocale: 'de-CH' }), conversationTotals(MESSAGES, { contextLength: 100000 }));
  assert.match(swiss.lines[3], /260 jetons sur 100.000 \(0\.26\s?%\)$/);
});

test('totals block: hidden without answers, details with summary and list', () => {
  assert.match(String(totalsBlock(en, null)), /<div id="conversation-totals" class="conversation-totals" hidden>/);
  assert.match(String(totalsBlock(en, conversationTotals([user('q')]))), / hidden>/);
  const block = String(totalsBlock(en, conversationTotals(MESSAGES)));
  assert.doesNotMatch(block, /hidden/);
  assert.match(block, /<summary>Totals: <span id="totals-summary">3 answers, \$0.0035, context 260 tokens<\/span><\/summary>/);
  assert.match(block, /<div id="totals-content"><ul class="totals-list">/);
  assert.match(block, /<li>Models used:\n<ul>\n<li>model\/a \(2 answers\)<\/li>/);
  // Model ids come from the provider: escaped.
  assert.match(String(totalsBlock(en, conversationTotals([answer('<b>', null)]))), /&lt;b&gt; \(1 answer\)/);
});

// --- Pages, WebSocket request and end to end with the mock stub.

let mock;
let server;
let wsApi;
let storage;
let base;
const MODELS = new Map([
  ['openrouter/free', { id: 'openrouter/free', name: 'Free', contextLength: 10000 }],
  ['paid/model', { id: 'paid/model', name: 'Paid', contextLength: 10000, pricing: { input: 2, output: 10, cacheRead: null, cacheWrite: null } }],
]);
const models = {
  labelOf: ({ model }) => MODELS.get(model)?.name ?? model, peek: ({ model }) => MODELS.get(model) ?? null,
  load: async () => ({ models: [...MODELS.values()], unavailable: [] }), get: async ({ model }) => MODELS.get(model) ?? null,
};

before(async () => {
  mock = createMockServer({ delay: 5 });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  ({ storage } = await tempStorage());
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25, titleWords: 3,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null });
  const chat = createChat({ config, storage, jobs, llm, models, notify: (...args) => wsApi?.publish(...args) });
  server = http.createServer(createApp({ config, storage, jobs, chat, models }));
  wsApi = setupWebSocket(server, { config, storage, jobs, chat, models });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `127.0.0.1:${server.address().port}`;
});

after(() => {
  wsApi.close();
  server.close();
  mock.close();
});

async function client() {
  const ws = new WebSocket(`ws://${base}/ws`, { headers: { 'Accept-Language': 'en' } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let nextId = 1;
  const waiting = new Map();
  const waiters = [];
  const pushed = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
      return;
    }
    const i = waiters.findIndex((w) => w.type === msg.type);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else pushed.push(msg);
  });
  return {
    request(type, data = {}) {
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ws.send(JSON.stringify({ ...data, type, id }));
      });
    },
    next(type) {
      const i = pushed.findIndex((m) => m.type === type);
      if (i >= 0) return Promise.resolve(pushed.splice(i, 1)[0]);
      return new Promise((resolve) => waiters.push({ type, resolve }));
    },
    close() { ws.close(); },
  };
}

test('new conversation page: totals block present and hidden', async () => {
  const page = await (await fetch(`http://${base}/`)).text();
  assert.match(page, /<div id="conversation-totals" class="conversation-totals" hidden>/);
  // Inside the prompt options, after the system prompt line.
  const options = page.slice(page.indexOf('<div id="prompt-options"'));
  assert.ok(options.indexOf('id="system-prompt-link"') > 0);
  assert.ok(options.indexOf('id="conversation-totals"') > options.indexOf('id="system-prompt-link"'));
});

test('totals after each answer (ws request) and on reload (page) agree with stored usage', async () => {
  const c = await client();
  const first = await c.request('send', { conversationId: null, text: 'hello there' });
  const id = first.conversationId;
  await c.next('answer');
  const reply1 = await c.request('totals', { conversationId: id });
  assert.equal(reply1.type, 'totals');
  assert.equal(reply1.empty, false);
  assert.match(reply1.summary, /^1 answer, \$[\d.]+, context [\d.]+%$/);
  assert.match(reply1.html, /<ul class="totals-list">/);
  assert.match(reply1.html, /mock\/free-model-a:free, Mock \(1 answer\)/);

  await c.request('send', { conversationId: id, text: 'again' });
  await c.next('answer');
  const reply2 = await c.request('totals', { conversationId: id });
  assert.match(reply2.summary, /^2 answers, /);
  assert.match(reply2.html, /mock\/free-model-a:free, Mock \(2 answers\)/);

  // Expected values from the stored messages (what the mock returned).
  const conversation = await storage.getConversation(id);
  const answers = conversation.messages.filter((m) => m.role === 'assistant');
  const sum = (f) => answers.reduce((s, m) => s + f(m.usage), 0);
  const expected = conversationTotals(conversation.messages, { contextLength: 10000 });
  assert.equal(expected.promptTokens, sum((u) => u.prompt_tokens));
  assert.equal(expected.completionTokens, sum((u) => u.completion_tokens));
  const lastUsage = answers.at(-1).usage;
  assert.equal(expected.context.tokens, lastUsage.prompt_tokens + lastUsage.completion_tokens);
  assert.equal(expected.context.limit, 10000);
  assert.equal(reply2.summary, totalsSummary(en, expected));
  assert.ok(reply2.html.includes(`Tokens: ${new Intl.NumberFormat('en').format(expected.promptTokens)} in`));

  // Reload: the page shows the same totals, computed from storage.
  const page = await (await fetch(`http://${base}/c/${id}`, { headers: { 'Accept-Language': 'en' } })).text();
  assert.match(page, /<div id="conversation-totals" class="conversation-totals">/);
  assert.ok(page.includes(`<span id="totals-summary">${reply2.summary}</span>`));
  assert.ok(page.includes(reply2.html));

  // Errors of the request.
  assert.equal((await c.request('totals', {})).error, 'invalid_request');
  assert.equal((await c.request('totals', { conversationId: randomUUID() })).error, 'not_found');
  c.close();
});

test('totals request: conversation without answer is empty', async () => {
  const id = randomUUID();
  await storage.saveConversation({ id, title: 'T', createdAt: date, updatedAt: date, settings: {}, systemPrompt: null, messages: [] });
  const c = await client();
  const reply = await c.request('totals', { conversationId: id });
  assert.deepEqual({ empty: reply.empty, summary: reply.summary, html: reply.html }, { empty: true, summary: '', html: '' });
  c.close();
});

test('answer without usage.cost (Groq): cost computed from the model prices', async () => {
  const id = randomUUID();
  await storage.saveConversation({ id, title: 'T', createdAt: date, updatedAt: date, settings: { model: 'paid/model' }, systemPrompt: null, messages: [] });
  const c = await client();
  await c.request('hello', { conversationId: id });
  await c.request('send', { conversationId: id, text: 'price please #nocost' });
  await c.next('answer');
  const answer = (await storage.getConversation(id)).messages.at(-1);
  assert.equal(answer.usage.cost, undefined, 'no cost from the provider');
  const expected = answer.usage.prompt_tokens * 2e-6 + answer.usage.completion_tokens * 10e-6;
  assert.ok(Math.abs(answer.cost - expected) < 1e-12, `computed cost ${answer.cost}`);
  c.close();
});
