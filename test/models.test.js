// Models list (step 12): normalisation, cache and refresh, model choice
// page / dialog fragment / selection.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { ROOT_DIR } from '../server/config.js';
import {
  pricePerMillion, normalizeModel, normalizeModels, createModels, tokenPricing, parseModelFilters, filterModels, sortModels, modelPrice,
} from '../server/models.js';
import { modelDetails } from '../server/views/models.js';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient, computeCost } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { tempStorage, testConfig } from './helpers.js';

const FIXTURES = path.join(ROOT_DIR, 'mock', 'fixtures');
const mockFixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'models.json'), 'utf8'));
const fullFixturePath = path.join(FIXTURES, 'models-full.local.json');

// ---- Normalisation

test('pricePerMillion: USD per token strings to USD per million tokens', () => {
  assert.equal(pricePerMillion('0.000003'), 3);
  assert.equal(pricePerMillion('0.00000015'), 0.15);
  assert.equal(pricePerMillion('0'), 0);
  assert.equal(pricePerMillion('-1'), null, 'router price');
  assert.equal(pricePerMillion(''), null);
  assert.equal(pricePerMillion(undefined), null);
  assert.equal(pricePerMillion('abc'), null);
});

test('normalizeModel: fields, defaults and invalid entries', () => {
  assert.equal(normalizeModel(null), null);
  assert.equal(normalizeModel({ name: 'no id' }), null);
  const bare = normalizeModel({ id: 'x/y' });
  assert.equal(bare.name, 'x/y', 'name falls back to the id');
  assert.deepEqual(bare.outputModalities, ['text'], 'no architecture: text assumed');
  assert.equal(bare.tools, false);
  assert.deepEqual(bare.pricing, { input: null, output: null, cacheRead: null, cacheWrite: null });
  assert.equal(bare.contextLength, null);
  assert.equal(bare.pageUrl, null);
  assert.equal(bare.huggingFaceUrl, null);
  const linked = normalizeModel({ id: 'a/b', links: { details: '/api/v1/models/a/b/endpoints' }, hugging_face_id: 'Org/Model 1' }, { baseUrl: 'https://openrouter.ai/api/v1/' });
  assert.equal(linked.pageUrl, 'https://openrouter.ai/a/b');
  assert.equal(linked.huggingFaceUrl, 'https://huggingface.co/Org/Model%201');
  assert.equal(normalizeModel({ id: 'a/b' }, { baseUrl: 'https://api.groq.com/openai/v1/' }).pageUrl, null, 'other host: no page link');
  assert.equal(normalizeModel({ id: 'a/b:free' }, { baseUrl: 'https://openrouter.ai/api/v1/' }).pageUrl, 'https://openrouter.ai/a/b%3Afree');
  assert.equal(normalizeModel({ id: '~a/b-latest' }, { baseUrl: 'https://openrouter.ai/api/v1/' }).pageUrl, 'https://openrouter.ai/~a/b-latest');
  const router = normalizeModel({ id: 'openrouter/auto', name: 'Auto', pricing: { prompt: '-1', completion: '-1' } });
  assert.equal(router.variablePricing, true);
  assert.equal(router.pricing.input, null);
});

test('normalizeModels on the mock fixture: every model with a text, image or audio output, sorted by name', () => {
  const models = normalizeModels(mockFixture);
  assert.deepEqual(models.find((m) => m.id === 'mock/image-only').outputModalities, ['image'], 'model without text output listed');
  assert.equal(models.length, mockFixture.data.length);
  const names = models.map((m) => m.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  const free = models.find((m) => m.id === 'openrouter/free');
  assert.equal(free.name, 'Free Models Router');
  assert.deepEqual(free.inputModalities, ['text', 'image']);
  assert.equal(free.tools, true);
  assert.equal(free.contextLength, 200000);
  assert.equal(free.maxCompletionTokens, null);
  assert.deepEqual(free.pricing, { input: 0, output: 0, cacheRead: null, cacheWrite: null });
  assert.ok(free.supportedParameters.includes('reasoning'));
  const gpt = models.find((m) => m.id === 'openai/gpt-6.2-astra-pro');
  assert.deepEqual(gpt.pricing, { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 });
  assert.equal(gpt.maxCompletionTokens, 128000);
});

test('normalizeModels on the real full list (when captured locally)', { skip: !fs.existsSync(fullFixturePath) && 'models-full.local.json not present' }, () => {
  const raw = JSON.parse(fs.readFileSync(fullFixturePath, 'utf8'));
  const models = normalizeModels(raw);
  assert.ok(models.length > 100);
  for (const m of models) {
    assert.ok(m.id && m.name, 'id and name');
    assert.ok(m.outputModalities.includes('text'), m.id);
    for (const v of Object.values(m.pricing)) assert.ok(v === null || (Number.isFinite(v) && v >= 0), `${m.id} price ${v}`);
  }
  assert.equal(new Set(models.map((m) => m.id)).size, models.length, 'ids unique');
  const auto = models.find((m) => m.id === 'openrouter/auto');
  if (auto) assert.equal(auto.variablePricing, true);
});

test('normalizeModels on the real Groq list: other field names, non-text models left out', () => {
  const groq = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/groq-models.real.json', import.meta.url), 'utf8'));
  const models = normalizeModels(groq, { baseUrl: 'https://api.groq.com/openai/v1/' });
  const ids = models.map((m) => m.id);
  assert.ok(!ids.some((id) => id.startsWith('whisper') || id.startsWith('canopylabs/orpheus')), 'transcription and speech models left out');
  const gpt = models.find((m) => m.id === 'openai/gpt-oss-120b');
  assert.equal(gpt.name, 'GPT OSS 120B');
  assert.equal(gpt.contextLength, 131072);
  assert.equal(gpt.maxCompletionTokens, 65536);
  assert.deepEqual(gpt.inputModalities, ['text']);
  assert.equal(gpt.pricing.input, 0.15);
  assert.equal(gpt.pricing.output, 0.6);
  assert.equal(gpt.tools, true);
  assert.ok(gpt.supportedParameters.includes('temperature') && gpt.supportedParameters.includes('max_tokens'));
  assert.ok(!gpt.supportedParameters.includes('reasoning'), 'reasoning effort not offered (efforts and field unknown)');
  assert.deepEqual(models.find((m) => m.id === 'qwen/qwen3.8-27b').inputModalities, ['text', 'image']);

  // Groq returns no usage.cost: cost computed from the model prices.
  const answer = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/groq-chat-success.real.json', import.meta.url), 'utf8')).body;
  const expected = answer.usage.prompt_tokens * 0.15e-6 + answer.usage.completion_tokens * 0.6e-6;
  assert.ok(Math.abs(computeCost(answer.usage, tokenPricing(gpt)) - expected) < 1e-12);
});

test('tokenPricing: per-token prices, null when unknown or variable', () => {
  assert.equal(tokenPricing(null), null);
  assert.equal(tokenPricing(normalizeModel({ id: 'r', pricing: { prompt: '-1', completion: '-1' } })), null, 'router');
  assert.deepEqual(tokenPricing(normalizeModel({ id: 'm', pricing: { prompt: '0.000002', completion: '0.00001' } })), {
    prompt: 0.000002, completion: 0.00001, input_cache_read: undefined, input_cache_write: undefined,
  });
  assert.equal(computeCost({ prompt_tokens: 10, completion_tokens: 0 }, tokenPricing(normalizeModel({ id: 'f', pricing: { prompt: '0', completion: '0' } }))), 0, 'free model costs 0');
});

test('modelDetails: localised detail lines', () => {
  const ctx = (locale) => ({ locale, formatLocale: locale, t: (k, p) => `${k}${p ? JSON.stringify(p) : ''}` });
  const gpt = normalizeModels(mockFixture).find((m) => m.id === 'openai/gpt-6.2-astra-pro');
  const lines = modelDetails(ctx('en'), gpt);
  assert.ok(lines.includes('model.id{"id":"openai/gpt-6.2-astra-pro"}'));
  assert.ok(lines.includes('model.inputCapabilities{"list":"modality.file, modality.image, modality.text"}'), lines.join('\n'));
  assert.ok(lines.includes('model.outputCapabilities{"list":"modality.text, model.toolCalls"}'), lines.join('\n'));
  // A fixed number locale (config.numberLocale) wins over the format locale.
  const de = modelDetails({ ...ctx('fr-FR'), numberLocale: 'en-US' }, gpt);
  assert.ok(de.includes('model.context{"n":"1,050,000"}'), de.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('model.prices') && l.includes('model.price.input{\\"price\\":\\"$8\\"}')), lines.join('\n'));
  assert.ok(lines.includes('model.context{"n":"1,050,000"}'));
  const free = normalizeModels(mockFixture).find((m) => m.id === 'openrouter/free');
  assert.ok(modelDetails(ctx('fr'), free).includes('model.free'));
});

// ---- Cache and refresh

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url: String(url), options });
    const next = responses.shift() ?? responses.at(-1);
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  fn.calls = calls;
  return fn;
}

test('createModels: fetch once, cache in storage, reuse after restart, refresh when stale', async () => {
  const { storage } = await tempStorage();
  let now = Date.parse('2026-11-27T10:00:00Z');
  const config = testConfig({ baseUrl: 'http://upstream.test/api/v1/', extraHeaders: { 'X-Title': 'T' }, modelsRefreshHours: 24 });
  const fetchImpl = fakeFetch([{ body: mockFixture }]);
  const models = createModels({ config, storage, fetchImpl, getApiKey: () => 'k', now: () => now });
  const [a, b] = await Promise.all([models.list(), models.list()]);
  assert.equal(fetchImpl.calls.length, 1, 'concurrent calls share one fetch');
  assert.equal(fetchImpl.calls[0].url, 'http://upstream.test/api/v1/models');
  assert.equal(fetchImpl.calls[0].options.headers.Authorization, 'Bearer k');
  assert.equal(fetchImpl.calls[0].options.headers['X-Title'], 'T');
  assert.equal(a.length, 9);
  assert.deepEqual(a, b);
  assert.equal(models.nameOf({ provider: 'Mock', model: 'openrouter/free' }), 'Free Models Router');
  assert.equal(models.labelOf({ model: 'openrouter/free' }), 'Free Models Router (Mock)', 'no provider: the first one');
  assert.equal(models.nameOf({ model: 'unknown/model' }), 'unknown/model');
  assert.equal((await models.get({ model: 'openrouter/free' })).id, 'openrouter/free');
  const stored = await storage.getModelsCache('Mock');
  assert.equal(stored.fetchedAt, '2026-11-27T10:00:00.000Z');
  assert.equal(stored.data.data.length, mockFixture.data.length, 'raw JSON stored');

  // Restart: the stored cache is used without fetching.
  const restartFetch = fakeFetch([new Error('should not be called')]);
  now += 3600 * 1000;
  const restarted = createModels({ config, storage, fetchImpl: restartFetch, now: () => now });
  assert.equal(restarted.nameOf({ model: 'openrouter/free' }), 'openrouter/free', 'nothing in memory before loading');
  assert.equal((await restarted.list()).length, 9);
  assert.equal(restartFetch.calls.length, 0);

  // Stale: fetched again.
  now += 24 * 3600 * 1000;
  const smaller = { data: mockFixture.data.slice(0, 2) };
  const staleFetch = fakeFetch([{ body: smaller }]);
  const later = createModels({ config, storage, fetchImpl: staleFetch, now: () => now });
  assert.equal((await later.list()).length, 2);
  assert.equal(staleFetch.calls.length, 1);
});

test('createModels: a failed fetch falls back to the cache, or to an empty list', async () => {
  const { storage } = await tempStorage();
  const config = testConfig({ baseUrl: 'http://upstream.test/v1/', extraHeaders: {}, modelsRefreshHours: 1 });
  await storage.saveModelsCache('Mock', { baseUrl: 'http://upstream.test/v1/', fetchedAt: '2020-01-01T00:00:00.000Z', data: mockFixture });
  const failing = fakeFetch([{ status: 500, body: { error: 'down' } }]);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const models = createModels({ config, storage, fetchImpl: failing });
    assert.equal((await models.list()).length, 9, 'stale cache used');
    assert.equal((await models.list()).length, 9);
    assert.equal(failing.calls.length, 1, 'no retry on every call');

    const { storage: empty } = await tempStorage();
    const offline = fakeFetch([new Error('offline')]);
    const none = createModels({ config, storage: empty, fetchImpl: offline });
    assert.deepEqual(await none.list(), []);
    assert.equal(await none.get({ model: 'openrouter/free' }), null);
    assert.deepEqual(await none.load(), { models: [], unavailable: ['Mock'] });
    assert.equal(offline.calls.length, 1, 'not asked again at once');
  } finally {
    console.warn = warn;
  }
});

// ---- Routes (page, fragment, selection) against the mock

let mock;
let server;
let wsApi;
let storage;
let base;
let config;

before(async () => {
  mock = createMockServer({ delay: 5 });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  ({ storage } = await tempStorage());
  config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto', modelsRefreshHours: 24,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 5000 });
  const chat = createChat({ config, storage, jobs, llm, notify: (...args) => wsApi?.publish(...args) });
  const models = createModels({ config, storage });
  await models.list();
  server = http.createServer(createApp({ config, storage, jobs, chat, models }));
  wsApi = setupWebSocket(server, { config, storage, jobs, chat });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `127.0.0.1:${server.address().port}`;
});

after(() => {
  wsApi.close();
  server.close();
  mock.close();
});

async function request(method, urlPath, { body = null, json = false, lang = 'en' } = {}) {
  const headers = { 'Accept-Language': lang };
  if (json) headers.Accept = 'application/json';
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const res = await fetch(`http://${base}${urlPath}`, {
    method, headers, body: body ? new URLSearchParams(body).toString() : undefined, redirect: 'manual',
  });
  const text = await res.text();
  return { status: res.status, location: res.headers.get('location'), body: text, data: json && text.startsWith('{') ? JSON.parse(text) : null };
}

async function makeConversation(model = 'openrouter/free') {
  const date = '2026-11-27T10:00:00.000Z';
  const conversation = {
    id: randomUUID(), title: 'Models test', createdAt: date, updatedAt: date,
    settings: { model, temperature: null, maxTokens: null, reasoningEffort: null }, systemPrompt: null, messages: [],
  };
  await storage.saveConversation(conversation);
  return conversation;
}

test('pages show the current model and a link to change it; the dialog shell is present', async () => {
  const c = await makeConversation('openai/gpt-6.2-astra-pro');
  const { body } = await request('GET', `/c/${c.id}`);
  assert.ok(body.includes(`<p class="model-line"><a id="change-model-link" role="button" href="/c/${c.id}/model?return=${encodeURIComponent(`/c/${c.id}`)}">Model: <span id="current-model-name">OpenAI: GPT-6.2 Astra Pro (Mock)</span></a></p>`), 'one link naming the model');
  assert.match(body, /<dialog id="model-dialog" class="model-dialog" aria-labelledby="model-dialog-heading">\s*<h1 id="model-dialog-heading">Choose a model<\/h1>/);
  assert.match(body, /<label for="model-filter">Filter by name<\/label>\s*<input type="search" id="model-filter" autocomplete="off">\s*<details class="model-filters" id="model-dialog-filters">\s*<summary>Filters and sort: no filter, by name<\/summary>[\s\S]*?<\/details>\s*<p id="model-count" role="status"><\/p>/);
  assert.match(body, /<input type="checkbox" id="model-dialog-in-image" name="in" value="image"> <label for="model-dialog-in-image">Images<\/label>/);
  assert.match(body, /<input type="checkbox" id="model-dialog-out-tools" name="out" value="tools"> <label for="model-dialog-out-tools">Tool calls<\/label>/);
  assert.match(body, /<input type="radio" id="model-dialog-sort-name" name="sort" value="name" checked>/);
  const home = await request('GET', '/', { lang: 'fr' });
  assert.ok(home.body.includes('<a id="change-model-link" role="button" href="/model?return=%2F">Modèle : <span id="current-model-name">Free Models Router (Mock)</span></a>'));
});

test('model page (without JavaScript) and dialog fragment', async () => {
  const c = await makeConversation();
  const page = await request('GET', `/c/${c.id}/model?return=${encodeURIComponent(`/c/${c.id}`)}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>Choose a model – ChatPlayground<\/title>/);
  assert.match(page.body, /<h1>Choose a model<\/h1>/);
  assert.ok(page.body.includes(`<form id="model-list-form" class="model-list" method="post" action="/c/${c.id}/model">`));
  assert.ok(page.body.includes('<h2><button type="submit" name="model" value="Mock/openrouter/free" class="model-select">Free Models Router</button> <span class="model-current">(current model)</span></h2>'));
  assert.ok(page.body.includes('<h2><button type="submit" name="model" value="Mock/mistralai/pixtral-large-2502" class="model-select">Mistral: Pixtral Large 2502</button></h2>'));
  assert.ok(page.body.includes('value="Mock/mock/image-only"'), 'model without text output listed');
  assert.equal((page.body.match(/class="model-item/g) ?? []).length, 9);

  const fragment = await request('GET', `/c/${c.id}/model?fragment=1&return=%2F`);
  assert.ok(fragment.body.startsWith('<div class="model-results" data-page="1" data-page-count="1" data-status="9 models" data-page-status="9 models">'), 'only the list');
  assert.ok(!fragment.body.includes('<nav'), 'no pagination for one page');
  assert.ok(fragment.body.includes('<h2><button type="submit" name="model" value="Mock/openrouter/free"'), 'H2 in the dialog too (its title is the H1)');
  // Description (Markdown) and links when the /models entry has them.
  assert.ok(fragment.body.includes('<div class="model-description markdown"><p>The simplest way to get free inference.'));
  const mockBase = `http://127.0.0.1:${mock.address().port}`;
  assert.ok(!fragment.body.includes(mockBase), 'no model page link: the models do not come from openrouter.ai');
  assert.ok(!fragment.body.includes('/endpoints'), 'no JSON details link');
  assert.ok(!fragment.body.includes('<html'));

  assert.equal((await request('GET', `/c/${randomUUID()}/model`)).status, 404);
  assert.equal((await request('GET', '/model')).status, 200);
});

test('model list pagination: page without JavaScript and dialog fragment', async () => {
  config.modelsPerPage = 4;
  try {
    const idsOf = (body) => [...body.matchAll(/name="model" value="Mock\/([^"]+)"/g)].map((m) => m[1]);
    const pages = [];
    for (const n of [1, 2, 3]) pages.push((await request('GET', `/model?return=%2F&page=${n}`)).body);
    assert.deepEqual(pages.map((b) => idsOf(b).length), [4, 4, 1]);
    assert.deepEqual(pages.flatMap(idsOf), normalizeModels(mockFixture).map((m) => m.id), 'every model once, in order');
    assert.match(pages[1], /<p class="model-count">9 models, page 2 of 3<\/p>/);
    assert.ok(pages[1].includes('aria-label="Model pages, top"') && pages[1].includes('aria-label="Model pages, bottom"'));
    assert.ok(pages[0].includes('<span class="pagination-current">Previous page</span>'), 'plain text without JavaScript');
    assert.equal(idsOf((await request('GET', '/model?page=99')).body).length, 1, 'clamped to the last page');

    // Filters apply to the whole list and are kept by the page links.
    const filtered = (await request('GET', '/model?return=%2F&in=image&in=text&out=tools&sort=price-desc')).body;
    assert.match(filtered, /<p class="model-count">6 models, page 1 of 2<\/p>/);
    assert.ok(filtered.includes('href="/model?return=%2F&amp;in=text&amp;in=image&amp;out=tools&amp;sort=price-desc&amp;page=2"')
      || filtered.includes('href="/model?return=%2F&amp;in=image&amp;in=text&amp;out=tools&amp;sort=price-desc&amp;page=2"'));

    // Dialog: texts to announce; unavailable commands stay focusable links.
    const last = (await request('GET', '/model?fragment=1&return=%2F&page=3', { lang: 'fr' })).body;
    assert.ok(last.startsWith('<div class="model-results" data-page="3" data-page-count="3" data-status="9 modèles, page 3 sur 3" data-page-status="Page 3 sur 3, 9 modèles">'));
    assert.ok(last.includes('<a data-move="next" role="link" aria-disabled="true" tabindex="-1">Page suivante</a>'));
    assert.match(last, /<a data-move="previous" href="[^"]*page=2">Page précédente<\/a>/);
    const none = (await request('GET', '/model?fragment=1&q=zzz')).body;
    assert.ok(none.includes('data-status="No model matches"') && none.includes('<p class="model-list-empty">No model matches</p>'));
  } finally {
    delete config.modelsPerPage;
  }
});

test('model filters and sort: helpers, page form without JavaScript', async () => {
  assert.deepEqual(parseModelFilters({ q: ' Gem ', in: ['image', 'bogus', 'image'], out: 'tools', sort: 'price-desc' }), { text: 'Gem', providers: [], input: ['image'], output: ['tools'], sort: 'price-desc' });
  assert.deepEqual(parseModelFilters({ sort: 'size' }), { text: '', providers: [], input: [], output: [], sort: 'name' });
  const list = normalizeModels(mockFixture);
  const ids = (filters) => filterModels(list, { text: '', input: [], output: [], sort: 'name', ...filters }).map((m) => m.id);
  assert.deepEqual(ids({ input: ['audio'] }), ['google/gemini-4-neon', 'xiaomi/mimo-v2.6-flash-mopd']);
  assert.deepEqual(ids({ input: ['audio', 'file'] }), ['google/gemini-4-neon']);
  assert.deepEqual(ids({ output: ['image'] }), ['google/gemini-nano-banana-2.1', 'mock/image-only']);
  assert.ok(!ids({ output: ['text'] }).includes('mock/image-only'));
  assert.equal(ids({ output: ['text'] }).length, 8);
  assert.ok(!ids({ output: ['tools'] }).includes('mistralai/pixtral-large-2502'));
  assert.deepEqual(ids({ text: 'FREE' }), ['openrouter/free', 'inclusionai/ling-3.2-flash:free']);
  assert.deepEqual(ids({ text: 'neon  GEMINI' }), ['google/gemini-4-neon'], 'words in any order');
  assert.deepEqual(ids({ text: 'gemini pixtral' }), [], 'every word needed');
  const byPrice = ids({ sort: 'price' });
  assert.deepEqual(byPrice.slice(0, 4), ['openrouter/free', 'inclusionai/ling-3.2-flash:free', 'mock/image-only', 'xiaomi/mimo-v2.6-flash-mopd'], 'free first, ties in name order');
  assert.equal(byPrice.at(-1), 'openai/gpt-6.2-astra-pro');
  assert.equal(ids({ sort: 'price-desc' })[0], 'openai/gpt-6.2-astra-pro');
  const unknown = { ...list[0], id: 'x/unknown', pricing: { input: null, output: null }, variablePricing: false };
  assert.equal(modelPrice(unknown), null);
  assert.equal(sortModels([unknown, ...list], 'price').at(-1).id, 'x/unknown', 'unknown price last');
  assert.equal(sortModels([unknown, ...list], 'price-desc').at(-1).id, 'x/unknown');

  // Page: GET form (name, filters, sort), filtered list, count.
  const plain = await request('GET', '/model?return=%2F');
  assert.match(plain.body, /<form class="model-filter-form" method="get" action="\/model">/);
  assert.match(plain.body, /<details class="model-filters" id="models-page-filters">\s*<summary>Filters and sort: no filter, by name<\/summary>/);
  assert.match(plain.body, /<p class="model-count">9 models<\/p>/);
  const page = await request('GET', '/model?return=%2F&in=image&out=tools&sort=price-desc');
  assert.match(page.body, /<details class="model-filters" id="models-page-filters" open>\s*<summary>Filters and sort: 2 filters, by price, highest first<\/summary>/);
  assert.match(page.body, /<input type="checkbox" id="models-page-in-image" name="in" value="image" checked>/);
  assert.match(page.body, /<input type="radio" id="models-page-sort-price-desc" name="sort" value="price-desc" checked>/);
  assert.match(page.body, /<p class="model-count">6 models<\/p>/);
  const order = [...page.body.matchAll(/name="model" value="Mock\/([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['openai/gpt-6.2-astra-pro', 'google/gemini-4-neon', 'google/gemini-nano-banana-2.1', 'xiaomi/mimo-v2.6-flash-mopd', 'openrouter/free', 'inclusionai/ling-3.2-flash:free']);
  const none = await request('GET', '/model?q=zzz', { lang: 'fr' });
  assert.match(none.body, /<p class="model-list-empty">Aucun modèle ne correspond<\/p>/);
  assert.match(none.body, /<input type="search" id="models-page-filter" name="q" value="zzz"/);
});

test('selecting a model: stored per conversation and as last settings, subscribers notified', async () => {
  const c = await makeConversation();
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve) => ws.once('open', resolve));
  const pushed = new Promise((resolve) => ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'settings') resolve(m); }));
  ws.send(JSON.stringify({ type: 'hello', id: 1, conversationId: c.id }));
  await new Promise((resolve) => ws.once('message', resolve));

  const r = await request('POST', `/c/${c.id}/model`, { body: { model: 'Mock/mistralai/pixtral-large-2502' }, json: true });
  assert.deepEqual(r.data, { ok: true, provider: 'Mock', model: 'mistralai/pixtral-large-2502', modelName: 'Mistral: Pixtral Large 2502 (Mock)', parametersSummary: 'provider defaults', inputModalities: ['text', 'image'] });
  assert.equal((await storage.getConversation(c.id)).settings.model, 'mistralai/pixtral-large-2502');
  assert.equal((await storage.getLastSettings()).model, 'mistralai/pixtral-large-2502');
  const msg = await pushed;
  assert.equal(msg.modelName, 'Mistral: Pixtral Large 2502 (Mock)');
  assert.equal(msg.settings.model, 'mistralai/pixtral-large-2502');
  assert.deepEqual(msg.inputModalities, ['text', 'image']);
  ws.close();

  const bad = await request('POST', `/c/${c.id}/model`, { body: { model: 'Mock/mock/not-listed' }, json: true });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.data, { error: 'unknown_model' });
  assert.equal((await request('POST', `/c/${randomUUID()}/model`, { body: { model: 'Mock/openrouter/free' }, json: true })).status, 404);

  // Without JavaScript: redirect back.
  const plain = await request('POST', `/c/${c.id}/model`, { body: { model: 'Mock/openrouter/free', return: `/c/${c.id}` } });
  assert.equal(plain.status, 303);
  assert.equal(plain.location, `/c/${c.id}`);
  assert.equal((await storage.getConversation(c.id)).settings.model, 'openrouter/free');
});

test('model chosen on the new conversation page is used by the next conversation', async () => {
  const r = await request('POST', '/model', { body: { model: 'Mock/google/gemini-4-neon' }, json: true });
  assert.equal(r.data.ok, true);
  const home = await request('GET', '/');
  assert.ok(home.body.includes('<span id="current-model-name">Google: Gemini 4 Neon (Mock)</span>'));
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve) => ws.once('open', resolve));
  const reply = new Promise((resolve) => ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'accepted') resolve(m); }));
  ws.send(JSON.stringify({ type: 'send', id: 1, conversationId: null, text: 'Hi' }));
  const accepted = await reply;
  const conversation = await storage.getConversation(accepted.conversationId);
  assert.equal(conversation.settings.model, 'google/gemini-4-neon');
  ws.close();
});
