// Several providers (step 31): each request goes to the provider of the
// chosen model with its own URL, key and options; model list and filter.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.js';
import { createChat } from '../server/chat.js';
import { PROVIDER_DEFAULTS } from '../server/config.js';
import { createI18n } from '../server/i18n.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createModels } from '../server/models.js';
import { modelKey, parseModelKey, modelRef, findProvider } from '../server/providers.js';
import { tempStorage } from './helpers.js';

const servers = [];
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function listen(server) {
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

/** Minimal endpoint recording its requests; every answer has extra fields. */
async function endpoint(label, models) {
  const requests = [];
  const port = await listen(http.createServer((req, res) => {
    let text = '';
    req.on('data', (d) => { text += d; });
    req.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      requests.push({ url: req.url, headers: req.headers, body });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body
        ? { id: 'x', model: body.model, choices: [{ message: { role: 'assistant', content: `From ${label}`, reasoning_details: [{ type: 'reasoning.text', text: label }] }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }
        : { data: models }));
    });
  }));
  return { baseUrl: `http://127.0.0.1:${port}/v1/`, requests, chats: () => requests.filter((r) => r.body) };
}

const model = (id, name, extra = {}) => ({ id, name, supported_parameters: ['tools', 'temperature'], ...extra });

async function startApp({ down = false } = {}) {
  const a = await endpoint('A', [model('shared/model', 'Shared'), model('a/only', 'Only A')]);
  const b = await endpoint('B', [model('shared/model', 'Shared'), model('b/only', 'Only B')]);
  const provider = (options) => ({ ...PROVIDER_DEFAULTS, ...options });
  const config = {
    providers: [
      provider({ name: 'Alpha', baseUrl: a.baseUrl, extraHeaders: { 'X-From': 'alpha' }, extraBody: { only_a: 1 }, serverTools: true }),
      provider({ name: 'Beta & Co', baseUrl: b.baseUrl, sessionIdField: null, extraBody: { only_b: 2 }, serverTools: false }),
      ...(down ? [provider({ name: 'Down', baseUrl: 'http://127.0.0.1:9/v1/' })] : []),
    ],
    fallbackProvider: 'Alpha',
    defaultModel: { provider: 'Alpha', model: 'shared/model' },
    titleModel: { provider: 'Beta & Co', model: 'b/only' },
    stream: false, titleWords: 3,
  };
  const getApiKey = (name) => ({ Alpha: 'key-a', 'Beta & Co': 'key-b' })[name] ?? null;
  const { storage } = await tempStorage();
  const jobs = new JobManager();
  const models = createModels({ config, storage, getApiKey });
  await models.load();
  const i18n = createI18n();
  const ctx = { t: (key, params) => i18n.t('en', key, params), locale: 'en', formatLocale: 'en' };
  const waiting = [];
  const chat = createChat({
    config, storage, jobs, models, llm: createLlmClient({ config, getApiKey }),
    notify: (id, build) => {
      const message = build(ctx);
      for (const w of [...waiting]) if (w.types.includes(message.type)) { waiting.splice(waiting.indexOf(w), 1); w.resolve(message); }
    },
  });
  const until = (...types) => new Promise((resolve) => waiting.push({ types, resolve }));
  const port = await listen(http.createServer(createApp({ config, storage, jobs, chat, models })));
  const request = async (path, body = null) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'Accept-Language': 'en', ...(body ? { Accept: 'application/json' } : {}) }, body: body ? new URLSearchParams(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text, data: body ? JSON.parse(text) : null };
  };
  const ask = async (conversationId, text) => {
    const end = until('answer', 'error');
    const sent = await chat.send({ conversationId, text });
    return { id: sent.conversation.id, end: await end };
  };
  return { a, b, config, storage, models, chat, until, request, ask };
}

test('model keys and references', () => {
  for (const ref of [{ provider: 'Beta & Co/2', model: 'x/y:free' }, { provider: 'é', model: 'C:\\models\\a.gguf' }]) {
    assert.deepEqual(parseModelKey(modelKey(ref)), ref);
  }
  for (const bad of [undefined, '', 'nothing', '/x', 'P/', '%E0/x']) assert.equal(parseModelKey(bad), null);
  const config = { fallbackProvider: 'Old', providers: [{ name: 'New' }], defaultModel: { provider: 'New', model: 'd' } };
  assert.deepEqual(modelRef(config, { model: 'm' }), { provider: 'Old', model: 'm' }, 'stored before several providers');
  assert.deepEqual(modelRef(config, null), { provider: 'New', model: 'd' });
  assert.equal(findProvider(config, undefined), null, 'first provider ignored: not replaced by another one');
  assert.equal(findProvider(config, 'New').name, 'New');
});

test('requests go to the provider of the model, with its own key, headers and options', async () => {
  const app = await startApp();
  const renamed = app.until('renamed');
  const { id } = await app.ask(null, 'First');
  const [first] = app.a.chats();
  assert.equal(first.headers.authorization, 'Bearer key-a');
  assert.equal(first.headers['x-from'], 'alpha');
  assert.equal(first.body.only_a, 1);
  assert.equal(first.body.session_id, id);

  // Title model at the other provider.
  await renamed;
  const [title] = app.b.chats();
  assert.equal(title.body.model, 'b/only');
  assert.equal(title.headers.authorization, 'Bearer key-b');
  assert.equal(title.body.only_b, 2);

  // Same model id, other provider.
  const chosen = await app.request(`/c/${id}/model`, { model: modelKey({ provider: 'Beta & Co', model: 'shared/model' }) });
  assert.equal(chosen.data.provider, 'Beta & Co');
  assert.equal(chosen.data.modelName, 'Shared (Beta & Co)');
  const { end } = await app.ask(id, 'Second');
  assert.match(end.html, /From B/);
  assert.match(end.html, /Model: shared\/model \(provider: Beta &amp; Co\)/);
  assert.equal(app.a.chats().length, 1, 'nothing more sent to the first provider');
  const second = app.b.chats().at(-1);
  assert.equal(second.headers.authorization, 'Bearer key-b');
  assert.equal(second.headers['x-from'], undefined);
  assert.ok(!('session_id' in second.body) && !('only_a' in second.body));
  assert.deepEqual(second.body.messages[1], { role: 'assistant', content: 'From A' }, 'answer of the other provider: standard fields');
  await app.ask(id, 'Third');
  const third = app.b.chats().at(-1).body.messages;
  assert.equal(third[1].reasoning_details, undefined);
  assert.equal(third[3].reasoning_details[0].text, 'B', 'own answer re-sent unchanged');

  const stored = await app.storage.getConversation(id);
  assert.deepEqual(stored.messages.filter((m) => m.role === 'assistant').map((m) => m.providerName), ['Alpha', 'Beta & Co', 'Beta & Co']);
  const page = await app.request(`/c/${id}`);
  assert.ok(page.body.includes('<span id="current-model-name">Shared (Beta &amp; Co)</span>'));
  assert.ok(page.body.includes('shared/model, Alpha (1 answer)') && page.body.includes('shared/model, Beta &amp; Co (2 answers)'));
  assert.equal((await app.storage.getLastSettings()).provider, 'Beta & Co', 'inherited by the next conversation');
});

test('web access is offered according to the provider of the model', async () => {
  const app = await startApp();
  assert.match((await app.request('/parameters')).body, /name="webAccess"/);
  await app.request('/model', { model: modelKey({ provider: 'Beta & Co', model: 'shared/model' }) });
  const other = (await app.request('/parameters')).body;
  assert.ok(!other.includes('name="webAccess"') && other.includes('name="conversationsAccess"'));
});

test('conversations stored before several providers, and of a removed provider', async () => {
  const app = await startApp();
  const date = '2026-11-27T10:00:00.000Z';
  const base = { title: 'T', titleSource: 'user', createdAt: date, updatedAt: date, systemPrompt: null };
  const old = {
    ...base, id: '11111111-1111-4111-8111-111111111111', settings: { model: 'shared/model' },
    messages: [{ role: 'user', content: 'q', date }, { role: 'assistant', date, model: 'm', raw: { role: 'assistant', content: 'r', reasoning: 'kept' } }],
  };
  await app.storage.saveConversation(old);
  await app.ask(old.id, 'Next');
  assert.equal(app.a.chats().at(-1).body.messages[1].reasoning, 'kept', 'first provider, its answers unchanged');

  const gone = { ...base, id: '22222222-2222-4222-8222-222222222222', settings: { provider: 'Gone', model: 'shared/model' }, messages: [] };
  await app.storage.saveConversation(gone);
  await assert.rejects(app.chat.send({ conversationId: gone.id, text: 'Hi' }), { code: 'provider_unavailable' });
  assert.equal((await app.storage.getConversation(gone.id)).messages.length, 0, 'nothing stored');
  const page = await app.request(`/c/${gone.id}`);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('shared/model (Gone)'));
  assert.equal((await app.request(`/c/${gone.id}/model`, { model: 'Gone/shared/model' })).status, 400);
  await app.request(`/c/${gone.id}/model`, { model: 'Alpha/a/only' });
  assert.equal((await app.ask(gone.id, 'Hi')).end.type, 'answer');
});

test('model list: every provider, filter, unavailable list', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const app = await startApp({ down: true });
    const values = (body) => [...body.matchAll(/name="model" value="([^"]+)"/g)].map((m) => m[1]);
    const all = (await app.request('/model?return=%2F')).body;
    assert.deepEqual(values(all), ['Alpha/a/only', 'Beta%20%26%20Co/b/only', 'Alpha/shared/model', 'Beta%20%26%20Co/shared/model']);
    assert.ok(all.includes('<p class="model-notice">Model list unavailable: Down</p>'));
    assert.ok(all.includes('<li>Provider: Beta &amp; Co</li>'));
    assert.equal((all.match(/\(current model\)/g) ?? []).length, 1, 'same id at two providers: one is current');
    assert.ok(all.includes('<input type="checkbox" id="models-page-provider-2" name="provider" value="Beta &amp; Co"> <label for="models-page-provider-2">Beta &amp; Co</label>'));
    const one = (await app.request('/model?provider=Beta+%26+Co')).body;
    assert.deepEqual(values(one), ['Beta%20%26%20Co/b/only', 'Beta%20%26%20Co/shared/model']);
    assert.match(one, /<summary>Filters and sort: 1 filter, by name<\/summary>/);
    assert.equal(values((await app.request('/model?provider=Beta+%26+Co&provider=Alpha')).body).length, 4, 'any checked provider');
    assert.equal(values((await app.request('/model?provider=Unknown')).body).length, 4, 'unknown names ignored');
    assert.ok((await app.request('/')).body.includes('id="model-dialog-provider-1"'));
    // The cache of another URL under the same name is not used.
    const moved = { ...app.config, providers: [{ ...app.config.providers[0], baseUrl: app.b.baseUrl }] };
    assert.deepEqual((await createModels({ config: moved, storage: app.storage }).list()).map((m) => m.id), ['b/only', 'shared/model']);
  } finally {
    console.warn = warn;
  }
});
