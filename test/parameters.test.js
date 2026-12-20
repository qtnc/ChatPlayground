// Generation parameters (step 13): parameters offered per model, form
// parsing, summary, page / dialog fragment / saving, persistence per
// conversation and what is sent upstream (checked in the mock's log).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { ROOT_DIR } from '../server/config.js';
import { normalizeModels, createModels } from '../server/models.js';
import {
  availableParameters, effectiveSettings, parseParametersForm, parseDecimal, parseWholeNumber, MAX_TOKENS_LIMIT,
} from '../server/parameters.js';
import { parametersSummary, parametersForm } from '../server/views/parameters.js';
import { createI18n } from '../server/i18n.js';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { tempStorage, testConfig } from './helpers.js';

const fixture = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'mock', 'fixtures', 'models.json'), 'utf8'));
const byId = new Map(normalizeModels(fixture).map((m) => [m.id, m]));
const model = (id) => byId.get(id);
const i18n = createI18n();
const ctxFor = (locale) => ({ locale, formatLocale: locale, t: (key, params) => i18n.t(locale, key, params) });
const NNBSP = String.fromCharCode(0x202f);
const en = ctxFor('en');
const fr = ctxFor('fr');

// ---- Parameters offered per model

test('availableParameters: according to supported_parameters and reasoning info', () => {
  const astra = availableParameters(model('openai/gpt-6.2-astra-pro'));
  assert.equal(astra.temperature, false, 'no temperature in supported_parameters');
  assert.equal(astra.maxTokens, true);
  assert.deepEqual(astra.reasoning, { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' }, 'sorted, mandatory');
  assert.equal(astra.maxOutput, 128000);

  const pixtral = availableParameters(model('mistralai/pixtral-large-2502'));
  assert.equal(pixtral.temperature, true);
  assert.equal(pixtral.reasoning, null, 'no reasoning parameter');

  const banana = availableParameters(model('google/gemini-nano-banana-2.1'));
  assert.deepEqual(banana.reasoning.efforts, ['none', 'minimal', 'high'], 'not mandatory: none kept');

  const ling = availableParameters(model('inclusionai/ling-3.2-flash:free'));
  assert.deepEqual(ling.reasoning.efforts, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'], 'no list: default efforts');
  assert.equal(ling.reasoning.defaultEffort, null);

  assert.equal(availableParameters(model('xiaomi/mimo-v2.6-flash-mopd')).defaultTemperature, 1);
  assert.equal(availableParameters(model('openrouter/free')).defaultTemperature, null, 'null default ignored');

  const unknown = availableParameters(null);
  assert.deepEqual(unknown, { temperature: true, tools: false, web: false, maxTokens: true, reasoning: null, defaultTemperature: null, maxOutput: null });
});

test('effectiveSettings: parameters the model does not accept are not sent', () => {
  const settings = { model: 'x', temperature: 0.5, maxTokens: 100, reasoningEffort: 'high' };
  assert.deepEqual(effectiveSettings(settings, model('openai/gpt-6.2-astra-pro')), { ...settings, temperature: null, workspaceAccess: 'none', webAccess: false, conversationsAccess: false });
  assert.deepEqual(effectiveSettings(settings, model('mistralai/pixtral-large-2502')), { ...settings, reasoningEffort: null, workspaceAccess: 'none', webAccess: false, conversationsAccess: false });
  assert.equal(effectiveSettings({ ...settings, reasoningEffort: 'low' }, model('google/gemini-nano-banana-2.1')).reasoningEffort, null, 'effort not offered');
  assert.deepEqual(effectiveSettings(settings, null), { ...settings, reasoningEffort: null, workspaceAccess: 'none', webAccess: false, conversationsAccess: false }, 'unknown model: no reasoning');
  // Workspace access: only with a model supporting tools.
  assert.equal(effectiveSettings({ ...settings, workspaceAccess: 'read' }, model('openai/gpt-6.2-astra-pro')).workspaceAccess, 'read');
  assert.equal(effectiveSettings({ ...settings, workspaceAccess: 'write' }, model('mistralai/pixtral-large-2502')).workspaceAccess, 'none', 'no tools: no access');
  assert.equal(effectiveSettings({ ...settings, workspaceAccess: 'bogus' }, model('openai/gpt-6.2-astra-pro')).workspaceAccess, 'none');
});

test('number parsing: comma or dot, digit group separators', () => {
  assert.equal(parseDecimal('0,7'), 0.7);
  assert.equal(parseDecimal(' 1.25 '), 1.25);
  assert.equal(parseDecimal('.5'), 0.5);
  assert.ok(Number.isNaN(parseDecimal('-1')));
  assert.ok(Number.isNaN(parseDecimal('1e3')));
  assert.ok(Number.isNaN(parseDecimal('abc')));
  assert.equal(parseWholeNumber('4 096'), 4096);
  assert.equal(parseWholeNumber("4'096"), 4096);
  assert.equal(parseWholeNumber(`4${NNBSP}096`), 4096);
  assert.ok(Number.isNaN(parseWholeNumber('4.5')));
  assert.ok(Number.isNaN(parseWholeNumber('')));
});

test('parseParametersForm: values, empty = default, errors, parameters not offered left out', () => {
  const astra = model('openai/gpt-6.2-astra-pro');
  assert.deepEqual(parseParametersForm({ temperature: '1', maxTokens: '2 000', reasoningEffort: 'high' }, astra).patch,
    { maxTokens: 2000, reasoningEffort: 'high', workspaceAccess: 'none', conversationsAccess: false }, 'temperature not offered: not changed');
  assert.deepEqual(parseParametersForm({ maxTokens: '', reasoningEffort: '', workspaceAccess: 'write' }, astra).patch, { maxTokens: null, reasoningEffort: null, workspaceAccess: 'write', conversationsAccess: false });
  assert.deepEqual(parseParametersForm({ workspaceAccess: 'admin' }, astra).errors.workspaceAccess, 'invalid_access');
  assert.equal(parseParametersForm({ workspaceAccess: 'write' }, model('mistralai/pixtral-large-2502')).patch.workspaceAccess, undefined, 'no tools: not changed');
  const bad = parseParametersForm({ maxTokens: '200000', reasoningEffort: 'none' }, astra);
  assert.deepEqual(bad.errors, { maxTokens: 'max_tokens_range', reasoningEffort: 'invalid_effort' }, 'above the model maximum; none not offered (mandatory)');
  assert.deepEqual(bad.values, { maxTokens: '200000', reasoningEffort: 'none', workspaceAccess: '', conversationsAccess: '' });

  const unknown = parseParametersForm({ temperature: '2,5', maxTokens: String(MAX_TOKENS_LIMIT), reasoningEffort: 'high' }, null);
  assert.deepEqual(unknown.errors, { temperature: 'temperature_range' });
  assert.deepEqual(unknown.patch, { maxTokens: MAX_TOKENS_LIMIT });
  assert.deepEqual(parseParametersForm({ temperature: '0' }, null).patch, { temperature: 0, maxTokens: null });
});

test('summary: parameters in effect, localised', () => {
  const settings = { temperature: 0.7, maxTokens: 2000, reasoningEffort: 'xhigh' };
  assert.equal(parametersSummary(en, {}, null), 'provider defaults');
  assert.equal(parametersSummary(en, settings, model('openai/gpt-6.2-astra-pro')), 'max tokens 2,000, reasoning very high', 'temperature not accepted');
  assert.equal(parametersSummary(fr, settings, model('~deepseek/deepseek-pro-latest')), `température 0,7, tokens max 2${NNBSP}000`);
  assert.equal(parametersSummary(en, { reasoningEffort: 'high' }, model('~deepseek/deepseek-pro-latest')), 'reasoning high');
});

test('form: fields per model, help with model defaults or suggestions', () => {
  const astra = String(parametersForm(en, {
    settings: { temperature: 0.4, maxTokens: 1000, reasoningEffort: 'max' }, model: model('openai/gpt-6.2-astra-pro'), modelName: 'Astra', action: '/a', returnUrl: '/', dialog: true,
  }));
  assert.ok(!astra.includes('name="temperature"'), 'temperature hidden');
  assert.ok(astra.includes('<input type="text" inputmode="numeric" id="param-maxTokens" name="maxTokens" value="1000" autocomplete="off" aria-describedby="param-maxTokens-help">'));
  assert.ok(astra.includes('<p id="param-maxTokens-help" class="help">Empty: provider default. Whole number, at most 128,000 for this model.</p>'));
  assert.match(astra, /<fieldset class="field effort-field">\s*<legend>Reasoning effort<\/legend>/);
  assert.ok(astra.includes('<input type="radio" id="param-effort-0" name="reasoningEffort" value=""> <label for="param-effort-0">Provider default (medium)</label>'));
  assert.ok(astra.includes('value="max" checked>'));
  assert.ok(!astra.includes('name="reasoningEffort" value="none"'), 'mandatory reasoning: no "none"');
  assert.ok(astra.includes('Not accepted by this model (not sent): Temperature.'));
  assert.ok(astra.includes('<button type="button" class="dialog-cancel">Cancel</button>'));

  const mimo = String(parametersForm(fr, { settings: {}, model: model('xiaomi/mimo-v2.6-flash-mopd'), modelName: 'Mimo', action: '/a', returnUrl: '/' }));
  assert.ok(mimo.includes('(défaut du modèle : 1)'), 'model default temperature');
  assert.ok(mimo.includes('value="" checked>'), 'default effort checked when nothing stored');
  assert.ok(mimo.includes('<a href="/">Retour</a>'), 'page: link back');
  const plain = String(parametersForm(en, { settings: {}, model: null, modelName: 'x', action: '/a', returnUrl: '/' }));
  assert.ok(plain.includes('for example 0.7'), 'temperature suggestion');
  assert.ok(plain.includes('for example 4,096'), 'max tokens suggestion');
  assert.ok(!plain.includes('reasoningEffort'), 'unknown model: no reasoning effort');
  assert.ok(!plain.includes('Not accepted'), 'unknown model: nothing said to be unsupported');

  const errors = String(parametersForm(en, {
    settings: {}, model: null, modelName: 'x', action: '/a', returnUrl: '/', values: { temperature: '3', maxTokens: '' }, errors: { temperature: 'temperature_range' },
  }));
  assert.ok(errors.includes('value="3" autocomplete="off" aria-describedby="param-temperature-error param-temperature-help" aria-invalid="true">'));
  assert.ok(errors.includes('<p id="param-temperature-error" class="field-error">Enter a number from 0 to 2, or leave the field empty.</p>'));
  assert.ok(errors.includes('error-summary'), 'page: error summary');
});

// ---- Routes against the mock

let mock;
let server;
let wsApi;
let storage;
let base;
const logged = [];

before(async () => {
  mock = createMockServer({ delay: 5, verbose: true, log: (line) => logged.push(line) });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  ({ storage } = await tempStorage());
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto', modelsRefreshHours: 24,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 5000 });
  const models = createModels({ config, storage });
  await models.list();
  const chat = createChat({ config, storage, jobs, llm, models, notify: (...args) => wsApi?.publish(...args) });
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

async function makeConversation(settings) {
  const date = '2026-11-27T10:00:00.000Z';
  const conversation = {
    id: randomUUID(), title: 'Parameters test', createdAt: date, updatedAt: date,
    settings: { model: 'openrouter/free', temperature: null, maxTokens: null, reasoningEffort: null, ...settings }, systemPrompt: null, messages: [],
  };
  await storage.saveConversation(conversation);
  return conversation;
}

/** Last request body received by the mock (verbose log). */
function lastUpstreamBody() {
  for (let i = logged.length - 1; i >= 0; i--) if (logged[i].startsWith('{')) return JSON.parse(logged[i]);
  return null;
}

async function sendAndWait(conversationId, text) {
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve) => ws.once('open', resolve));
  const answered = new Promise((resolve) => ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'answer' || m.type === 'error') resolve(m);
  }));
  ws.send(JSON.stringify({ type: 'hello', id: 1, conversationId }));
  ws.send(JSON.stringify({ type: 'send', id: 2, conversationId, text }));
  const m = await answered;
  ws.close();
  return m;
}

test('conversation page: parameters link and dialog shell', async () => {
  const c = await makeConversation({ model: 'mistralai/pixtral-large-2502', temperature: 0.3 });
  const { body } = await request('GET', `/c/${c.id}`);
  assert.ok(body.includes(`<p class="parameters-line"><a id="parameters-link" role="button" href="/c/${c.id}/parameters?return=${encodeURIComponent(`/c/${c.id}`)}">Parameters: <span id="current-parameters">temperature 0.3</span></a></p>`));
  assert.match(body, /<dialog id="parameters-dialog" class="parameters-dialog" aria-labelledby="parameters-dialog-heading">\s*<h1 id="parameters-dialog-heading">Generation parameters<\/h1>\s*<p id="parameters-status" role="alert"><\/p>/);
  const home = await request('GET', '/');
  assert.ok(home.body.includes('<a id="parameters-link" role="button" href="/parameters?return=%2F">Parameters: <span id="current-parameters">'));
});

test('parameters page and dialog fragment follow the model', async () => {
  const c = await makeConversation({ model: 'openai/gpt-6.2-astra-pro' });
  const page = await request('GET', `/c/${c.id}/parameters?return=%2F`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>Generation parameters – ChatPlayground<\/title>/);
  assert.ok(page.body.includes(`<form id="parameters-form" class="parameters-form" method="post" action="/c/${c.id}/parameters" novalidate>`));
  assert.ok(page.body.includes('For the model: OpenAI: GPT-6.2 Astra Pro'));
  assert.ok(!page.body.includes('name="temperature"'));
  assert.ok(page.body.includes('name="reasoningEffort"'));
  const fragment = await request('GET', `/c/${c.id}/parameters?fragment=1&return=%2F`);
  assert.ok(fragment.body.startsWith('<form id="parameters-form"'));
  assert.ok(fragment.body.includes('class="dialog-cancel"'));
  const other = await makeConversation({ model: 'mistralai/pixtral-large-2502' });
  const pix = await request('GET', `/c/${other.id}/parameters?fragment=1`);
  assert.ok(pix.body.includes('name="temperature"'));
  assert.ok(!pix.body.includes('name="reasoningEffort"'));
  assert.equal((await request('GET', `/c/${randomUUID()}/parameters`)).status, 404);
});

test('saving: stored per conversation and as last settings, pushed, errors returned as the form', async () => {
  const c = await makeConversation({ model: '~deepseek/deepseek-pro-latest' });
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve) => ws.once('open', resolve));
  const pushed = new Promise((resolve) => ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'settings') resolve(m); }));
  ws.send(JSON.stringify({ type: 'hello', id: 1, conversationId: c.id }));
  await new Promise((resolve) => ws.once('message', resolve));

  const r = await request('POST', `/c/${c.id}/parameters`, { body: { temperature: '0,4', maxTokens: '512', reasoningEffort: 'low' }, json: true, lang: 'fr' });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.summary, 'température 0,4, tokens max 512, raisonnement faible');
  const stored = (await storage.getConversation(c.id)).settings;
  assert.deepEqual(stored, { provider: 'Mock', model: '~deepseek/deepseek-pro-latest', temperature: 0.4, maxTokens: 512, reasoningEffort: 'low', workspaceAccess: 'none', webAccess: false, conversationsAccess: false });
  assert.deepEqual(await storage.getLastSettings(), { ...stored, systemPromptId: null }, 'with the system prompt in effect');
  const msg = await pushed;
  assert.equal(msg.parametersSummary, 'temperature 0.4, max tokens 512, reasoning low', 'pushed in the socket language');
  ws.close();

  const bad = await request('POST', `/c/${c.id}/parameters`, { body: { temperature: '9', maxTokens: '1', reasoningEffort: 'low' }, json: true });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'invalid');
  assert.deepEqual(bad.data.fields, ['temperature']);
  assert.ok(bad.data.html.includes('value="9"') && bad.data.html.includes('aria-invalid="true"'));
  assert.equal((await storage.getConversation(c.id)).settings.temperature, 0.4, 'nothing saved');

  // Without JavaScript: redirect back, or the page again with the errors.
  const plain = await request('POST', `/c/${c.id}/parameters`, { body: { temperature: '', maxTokens: '', reasoningEffort: '', return: `/c/${c.id}` } });
  assert.equal(plain.status, 303);
  assert.equal(plain.location, `/c/${c.id}`);
  assert.deepEqual((await storage.getConversation(c.id)).settings, { provider: 'Mock', model: '~deepseek/deepseek-pro-latest', temperature: null, maxTokens: null, reasoningEffort: null, workspaceAccess: 'none', webAccess: false, conversationsAccess: false });
  const page = await request('POST', `/c/${c.id}/parameters`, { body: { temperature: 'x', return: '/' } });
  assert.equal(page.status, 400);
  assert.ok(page.body.includes('error-summary'));
  assert.equal((await request('POST', `/c/${randomUUID()}/parameters`, { body: { temperature: '1' }, json: true })).status, 404);
});

test('sent upstream only when the model accepts them; new conversations inherit them', async () => {
  const c = await makeConversation({ model: 'mistralai/pixtral-large-2502' });
  await request('POST', `/c/${c.id}/parameters`, { body: { temperature: '0.2', maxTokens: '300' }, json: true });
  assert.equal((await sendAndWait(c.id, 'Hello')).type, 'answer');
  let sent = lastUpstreamBody();
  assert.equal(sent.temperature, 0.2);
  assert.equal(sent.max_tokens, 300);
  assert.equal(sent.reasoning, undefined);

  // Switching to a model without temperature: kept in storage, not sent.
  const switched = await request('POST', `/c/${c.id}/model`, { body: { model: 'Mock/openai/gpt-6.2-astra-pro' }, json: true });
  assert.equal(switched.data.parametersSummary, 'max tokens 300');
  await request('POST', `/c/${c.id}/parameters`, { body: { maxTokens: '300', reasoningEffort: 'high' }, json: true });
  assert.equal((await sendAndWait(c.id, 'Again')).type, 'answer');
  sent = lastUpstreamBody();
  assert.equal(sent.temperature, undefined, 'not accepted by the model');
  assert.deepEqual(sent.reasoning, { effort: 'high' });
  assert.equal((await storage.getConversation(c.id)).settings.temperature, 0.2, 'kept for later');

  // New conversation page: shows and uses the last settings.
  const home = await request('GET', '/');
  assert.ok(home.body.includes('<span id="current-parameters">max tokens 300, reasoning high</span>'));
  const saved = await request('POST', '/parameters', { body: { maxTokens: '700', reasoningEffort: 'medium' }, json: true });
  assert.equal(saved.data.ok, true);
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve) => ws.once('open', resolve));
  const accepted = new Promise((resolve) => ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'accepted') resolve(m); }));
  ws.send(JSON.stringify({ type: 'send', id: 1, conversationId: null, text: 'New one' }));
  const { conversationId } = await accepted;
  ws.close();
  const created = await storage.getConversation(conversationId);
  assert.equal(created.settings.maxTokens, 700);
  assert.equal(created.settings.reasoningEffort, 'medium');
  assert.equal(created.settings.model, 'openai/gpt-6.2-astra-pro');
});
