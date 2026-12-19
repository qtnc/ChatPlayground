// Generated titles (step 24): cleaning, automatic title after the first
// answer, user rename wins, option off, "Generate a title" route with and
// without JavaScript, cost in the totals.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { conversationTotals } from '../server/totals.js';
import { totalsLines } from '../server/views/totals.js';
import { createI18n } from '../server/i18n.js';
import {
  cleanTitle, titleSourceText, titleInstruction, addTitleUsage, DEFAULT_TITLE_INSTRUCTION, TITLE_SOURCE_MAX_LENGTH,
} from '../server/titles.js';
import { tempStorage, testConfig } from './helpers.js';

const NL = String.fromCharCode(10);
const LQ = String.fromCharCode(0xAB);
const RQ = String.fromCharCode(0xBB);

// ---- Unit tests

test('cleanTitle: first line, Markdown, quotes, prefix, final punctuation, spaces', () => {
  assert.equal(cleanTitle('Quantum computing basics'), 'Quantum computing basics');
  assert.equal(cleanTitle(`${NL}  **"Quantum   computing".**  ${NL}Second line`), 'Quantum computing');
  assert.equal(cleanTitle('# Title: Rust ownership.'), 'Rust ownership');
  assert.equal(cleanTitle(`Titre : ${LQ} La gravité ${RQ}`), 'La gravité');
  assert.equal(cleanTitle('Why is the sky blue?'), 'Why is the sky blue?', 'a final question mark is kept');
  assert.equal(cleanTitle('- `npm` scripts;'), 'npm scripts');
  assert.equal(cleanTitle(`<think>The user wants${NL}a title</think>${NL}Weather in Geneva`), 'Weather in Geneva');
  assert.equal(cleanTitle('<think>never closed'), '', 'unfinished reasoning only: nothing');
  assert.equal(cleanTitle('  ""  '), '');
  assert.equal(cleanTitle(null), '');
  const long = cleanTitle('word '.repeat(40), 30);
  assert.ok(long.length <= 30 && long.endsWith('…') && !long.includes('wor…'), long);
});

test('titleSourceText: text or file names, truncated, between tags', () => {
  assert.equal(titleSourceText({ content: '  Hello  ' }), `<message>${NL}Hello${NL}</message>`);
  assert.equal(titleSourceText({ content: '', attachments: [{ name: 'a.png' }, { name: 'b.pdf' }] }), `<message>${NL}a.png, b.pdf${NL}</message>`);
  assert.equal(titleSourceText({ content: '   ' }), null);
  const long = titleSourceText({ content: 'x'.repeat(TITLE_SOURCE_MAX_LENGTH + 50) });
  assert.equal(long.length, TITLE_SOURCE_MAX_LENGTH + '<message>\n…\n</message>'.length);
});

test('titleInstruction: built-in (explicit title requests honoured) or configured, {words} replaced', () => {
  const builtIn = titleInstruction({ titleWords: 6 });
  assert.match(builtIn, /at most 6 words/);
  assert.match(builtIn, /explicitly says what the title/);
  assert.ok(DEFAULT_TITLE_INSTRUCTION.includes('{words}'));
  assert.equal(titleInstruction({ titleSystemPrompt: 'Title in {words} words.', titleWords: 4 }), 'Title in 4 words.');
  assert.equal(titleInstruction({ titleSystemPrompt: '  ' }), titleInstruction({}), 'blank = built-in');
});

test('addTitleUsage sums requests, tokens and costs', () => {
  let sum = addTitleUsage(null, { usage: { prompt_tokens: 100, completion_tokens: 5 }, cost: 0.001 });
  sum = addTitleUsage(sum, { usage: null, cost: null });
  assert.deepEqual(sum, { requests: 2, promptTokens: 100, completionTokens: 5, cost: 0.001, costUnknown: 1 });
});

test('totals: title cost added to the cost, with its own line', () => {
  const messages = [{ role: 'user', content: 'q' }, { role: 'assistant', model: 'm', cost: 0.002, usage: { prompt_tokens: 10, completion_tokens: 5 } }];
  const t = conversationTotals(messages, { titleUsage: { requests: 2, cost: 0.0005, costUnknown: 0 } });
  assert.equal(t.cost, 0.0025);
  assert.equal(t.costUnknown, 0);
  assert.deepEqual(t.title, { requests: 2, cost: 0.0005 });
  assert.equal(t.answers, 1, 'not counted as an answer');
  assert.equal(t.promptTokens, 10, 'tokens not added');
  const i18n = createI18n();
  const ctx = { t: (key, params) => i18n.t('en', key, params), locale: 'en', formatLocale: 'en-US' };
  assert.ok(totalsLines(ctx, t).lines.some((l) => /^Title generation: 2 requests, \$0\.0005/.test(l)), totalsLines(ctx, t).lines.join(' / '));
  const unknown = conversationTotals(messages, { titleUsage: { requests: 1, cost: null, costUnknown: 1 } });
  assert.equal(unknown.cost, 0.002);
  assert.equal(unknown.costUnknown, 1);
  assert.equal(conversationTotals(messages).title, null);
});

// ---- With the mock and the app

let mock;
const mockLog = [];
const apps = [];

/** App (HTTP + ws) with its chat; events: notifications (kept in order). */
async function startApp(extra = {}) {
  const { storage } = await tempStorage();
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: { provider: { sort: 'price' } }, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto', stream: false,
    titleModel: 'paid/title-model', titleMaxTokens: 60, titleExtraBody: { reasoning: { enabled: false } },
    ...extra,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 5000 });
  const events = [];
  const waiters = [];
  let wsApi = null;
  const notify = (id, build) => {
    const msg = build({ t: (k, p) => `${k}${p ? JSON.stringify(p) : ''}`, locale: 'en', formatLocale: 'en' });
    events.push(msg);
    for (const w of [...waiters]) {
      if (w.match(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
    wsApi?.publish(id, build);
  };
  const chat = createChat({ config, storage, jobs, llm, notify });
  const server = http.createServer(createApp({ config, storage, jobs, chat }));
  wsApi = setupWebSocket(server, { config, storage, jobs, chat });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const app = {
    config, storage, chat, events, base, server, wsApi,
    /** Next notification matching type (and conversation). */
    waitFor(type, conversationId, timeoutMs = 3000) {
      const match = (m) => m.type === type && m.conversationId === conversationId;
      const found = events.find(match);
      if (found) {
        events.splice(events.indexOf(found), 1);
        return Promise.resolve(found);
      }
      return new Promise((resolve, reject) => {
        const w = { match, resolve: (m) => { events.splice(events.indexOf(m), 1); resolve(m); } };
        waiters.push(w);
        setTimeout(() => {
          if (waiters.includes(w)) {
            waiters.splice(waiters.indexOf(w), 1);
            reject(new Error(`no ${type}`));
          }
        }, timeoutMs).unref();
      });
    },
    async request(method, path, { body = null, json = false } = {}) {
      const headers = { 'Accept-Language': 'en' };
      if (json) headers.Accept = 'application/json';
      if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const res = await fetch(`${base}${path}`, { method, headers, body: body ? new URLSearchParams(body).toString() : undefined, redirect: 'manual' });
      const text = await res.text();
      return { status: res.status, location: res.headers.get('location'), body: text, data: json && text.startsWith('{') ? JSON.parse(text) : null };
    },
  };
  apps.push(app);
  return app;
}

/** Title requests received by the mock since index `from` (log lines). */
const titleLines = (from = 0) => mockLog.slice(from).filter((l) => l.startsWith('[mock] title:'));

/** Last title request body seen by the mock (verbose log). */
function lastTitleBody() {
  for (let i = mockLog.length - 1; i >= 0; i--) {
    if (!mockLog[i].startsWith('{')) continue;
    const body = JSON.parse(mockLog[i]);
    if (body.messages?.[0]?.role === 'system' && /title/i.test(body.messages[0].content)) return body;
  }
  return null;
}

let app;

before(async () => {
  mock = createMockServer({ delay: 5, slow: 400, log: (line) => mockLog.push(line), verbose: true });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  app = await startApp();
});

after(() => {
  for (const a of apps) {
    a.wsApi.close();
    a.server.close();
  }
  mock.close();
});

test('after the first answer, the generated title replaces the first words (renamed push, updatedAt kept)', async () => {
  const { conversation } = await app.chat.send({ conversationId: null, text: 'Explain quantum computing basics please' });
  const id = conversation.id;
  assert.equal(conversation.title, 'Explain quantum computing…');
  assert.equal(conversation.titleSource, 'words');
  await app.waitFor('answer', id);
  const renamed = await app.waitFor('renamed', id);
  assert.equal(renamed.title, 'Mock title: Explain quantum computing');
  assert.equal(renamed.titleGenerated, true);
  assert.match(renamed.documentTitle, /Mock title/);
  const stored = await app.storage.getConversation(id);
  assert.equal(stored.title, 'Mock title: Explain quantum computing');
  assert.equal(stored.titleSource, 'model');
  assert.equal(stored.updatedAt, stored.messages[1].date, 'updatedAt unchanged by the title');
  assert.equal(stored.titleUsage.requests, 1);
  assert.ok(stored.titleUsage.cost > 0);
  // Sidebar and page show it.
  const page = await app.request('GET', `/c/${id}`);
  assert.ok(page.body.includes('<h1 id="conversation-title">Mock title: Explain quantum computing</h1>'));
  assert.ok(page.body.includes('<title>Mock title: Explain quantum computing'));
  // Request body: instruction, message between tags, title options, no session id, not streamed.
  const body = lastTitleBody();
  assert.equal(body.model, 'paid/title-model');
  assert.equal(body.max_tokens, 60);
  assert.deepEqual(body.reasoning, { enabled: false });
  assert.deepEqual(body.provider, { sort: 'price' }, 'extraBody kept');
  assert.equal(body.session_id, undefined);
  assert.equal(body.stream, undefined);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[1].content, `<message>${NL}Explain quantum computing basics please${NL}</message>`);
  // A second answer asks for no new title.
  const from = mockLog.length;
  await app.chat.send({ conversationId: id, text: 'More' });
  await app.waitFor('answer', id);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(titleLines(from).length, 0);
});

test('an explicit title request in the first message is followed', async () => {
  const { conversation } = await app.chat.send({ conversationId: null, text: `Définis ${LQ} Physique ${RQ} comme titre. Explique la gravité.` });
  await app.waitFor('answer', conversation.id);
  assert.equal((await app.waitFor('renamed', conversation.id)).title, 'Physique');
  const second = await app.chat.send({ conversationId: null, text: `Title: My notes${NL}What is Rust?` });
  await app.waitFor('answer', second.conversation.id);
  assert.equal((await app.waitFor('renamed', second.conversation.id)).title, 'My notes');
});

test('Markdown and punctuation from the model are cleaned', async () => {
  const { conversation } = await app.chat.send({ conversationId: null, text: 'Sort a list #titlemd' });
  await app.waitFor('answer', conversation.id);
  assert.equal((await app.waitFor('renamed', conversation.id)).title, 'Mock title: Sort a list');
});

test('a failed or empty title request keeps the first-words title', async () => {
  for (const keyword of ['#titlefail', '#titleempty']) {
    const { conversation } = await app.chat.send({ conversationId: null, text: `Hello there friend ${keyword}` });
    await app.waitFor('answer', conversation.id);
    await new Promise((r) => setTimeout(r, 150));
    const stored = await app.storage.getConversation(conversation.id);
    assert.equal(stored.title, 'Hello there friend…');
    assert.equal(stored.titleSource, 'words');
    assert.ok(!app.events.some((m) => m.type === 'renamed' && m.conversationId === conversation.id));
    // Empty answer: the request cost is still counted; failure: no usage.
    assert.equal(stored.titleUsage?.requests, keyword === '#titleempty' ? 1 : undefined, keyword);
  }
});

test('a rename while the title request runs wins; its cost is still counted', async () => {
  const { conversation } = await app.chat.send({ conversationId: null, text: 'Slow title please #titleslow' });
  const id = conversation.id;
  await app.waitFor('answer', id);
  await app.chat.rename(id, 'My own title');
  await app.waitFor('renamed', id); // the rename's push
  await new Promise((r) => setTimeout(r, 600));
  const stored = await app.storage.getConversation(id);
  assert.equal(stored.title, 'My own title');
  assert.equal(stored.titleSource, 'user');
  assert.equal(stored.titleUsage.requests, 1);
  assert.ok(!app.events.some((m) => m.type === 'renamed' && m.conversationId === id), 'no second renamed push');
});

test('branch keeps the title source; totals include the title cost', async () => {
  const { conversation } = await app.chat.send({ conversationId: null, text: 'Branch me now' });
  await app.waitFor('answer', conversation.id);
  await app.waitFor('renamed', conversation.id);
  const { conversation: branch } = await app.chat.branch(conversation.id, 1, (t) => `${t} (branch)`);
  assert.equal(branch.titleSource, 'model');
  const stored = await app.storage.getConversation(conversation.id);
  const totals = conversationTotals(stored.messages, { titleUsage: stored.titleUsage });
  assert.ok(Math.abs(totals.cost - (stored.messages[1].cost + stored.titleUsage.cost)) < 1e-12);
});

test('"Generate a title": sidebar link, JSON route, page and redirect without JavaScript, errors', async () => {
  const id = randomUUID();
  const date = '2026-11-27T10:00:00.000Z';
  await app.storage.saveConversation({
    id, title: 'Custom', titleSource: 'user', createdAt: date, updatedAt: date, settings: {}, systemPrompt: null,
    messages: [{ role: 'user', content: 'Cooking pasta tonight', date }, { role: 'assistant', date, raw: { role: 'assistant', content: 'Ok' } }],
  });
  const page = await app.request('GET', `/c/${id}`);
  const back = encodeURIComponent(`/c/${id}`);
  assert.ok(page.body.includes(`<li><a class="title-link" href="/c/${id}/title?return=${back}">Generate a title</a></li>`));
  // With JavaScript: always applied, even over a user title.
  const r = await app.request('POST', `/c/${id}/title`, { json: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, {
    ok: true, title: 'Mock title: Cooking pasta tonight', documentTitle: 'Mock title: Cooking pasta tonight – ChatPlayground',
    optionsLabel: 'Options for “Mock title: Cooking pasta tonight”',
  });
  assert.equal((await app.waitFor('renamed', id)).titleGenerated, true);
  assert.equal((await app.storage.getConversation(id)).titleSource, 'model');
  assert.equal((await app.storage.getConversation(id)).updatedAt, date);
  // Without JavaScript: confirmation page, then redirect.
  const confirm = await app.request('GET', `/c/${id}/title?return=${encodeURIComponent('/?cpage=2')}`);
  assert.equal(confirm.status, 200);
  assert.ok(confirm.body.includes('<h1>Generate a title</h1>'));
  assert.ok(confirm.body.includes(`<form method="post" action="/c/${id}/title">`));
  assert.ok(confirm.body.includes('<input type="hidden" name="return" value="/?cpage=2">'));
  assert.ok(confirm.body.includes('paid/title-model'));
  const redirect = await app.request('POST', `/c/${id}/title`, { body: { return: '/?cpage=2' } });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.location, '/?cpage=2');
  // Errors.
  assert.equal((await app.request('POST', `/c/${randomUUID()}/title`, { json: true })).status, 404);
  const failing = randomUUID();
  await app.storage.saveConversation({
    id: failing, title: 'Keep', createdAt: date, updatedAt: date, settings: {}, systemPrompt: null,
    messages: [{ role: 'user', content: 'Oops #titlefail', date }],
  });
  const failed = await app.request('POST', `/c/${failing}/title`, { json: true });
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.data, { error: 'title_failed' });
  const failedPage = await app.request('POST', `/c/${failing}/title`, { body: { return: '/' } });
  assert.equal(failedPage.status, 502);
  assert.ok(failedPage.body.includes('<p class="field-error" role="alert">The title could not be generated. The current title is kept.</p>'));
  assert.equal((await app.storage.getConversation(failing)).title, 'Keep');
  const empty = randomUUID();
  await app.storage.saveConversation({ id: empty, title: 'Empty', createdAt: date, updatedAt: date, settings: {}, systemPrompt: null, messages: [] });
  assert.deepEqual((await app.request('POST', `/c/${empty}/title`, { json: true })).data, { error: 'no_message' });
});

test('titleModel null: no title request, no link, no route', async () => {
  const off = await startApp({ titleModel: null });
  const from = mockLog.length;
  const { conversation } = await off.chat.send({ conversationId: null, text: 'No generated title here' });
  await off.waitFor('answer', conversation.id);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(titleLines(from).length, 0);
  assert.equal((await off.storage.getConversation(conversation.id)).title, 'No generated title…');
  const page = await off.request('GET', `/c/${conversation.id}`);
  assert.ok(!page.body.includes('title-link'));
  assert.equal((await off.request('GET', `/c/${conversation.id}/title`)).status, 404);
  assert.equal((await off.request('POST', `/c/${conversation.id}/title`, { json: true })).status, 404);
  await assert.rejects(off.chat.generateTitle(conversation.id), { code: 'title_disabled' });
});
