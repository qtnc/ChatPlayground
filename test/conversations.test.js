// Conversation list management (step 11): options in the sidebar, rename,
// delete (JSON for app.js, redirects and a confirmation page without JS).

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
import { returnAfterDelete } from '../server/routes.js';
import { tempStorage, testConfig } from './helpers.js';

let mock;
let server;
let wsApi;
let storage;
let chat;
let jobs;
let base;

before(async () => {
  mock = createMockServer({ delay: 5, slow: 3000 });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  ({ storage } = await tempStorage());
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto',
  });
  jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 5000 });
  chat = createChat({ config, storage, jobs, llm, notify: (...args) => wsApi?.publish(...args) });
  server = http.createServer(createApp({ config, storage, jobs, chat }));
  wsApi = setupWebSocket(server, { config, storage, jobs, chat });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `127.0.0.1:${server.address().port}`;
});

after(() => {
  wsApi.close();
  server.close();
  mock.close();
});

async function makeConversation(title, date = '2026-11-27T10:00:00.000Z') {
  const conversation = {
    id: randomUUID(), title, createdAt: date, updatedAt: date, settings: {}, systemPrompt: null,
    messages: [{ role: 'user', content: 'Hello', date }, { role: 'assistant', date, raw: { role: 'assistant', content: 'Hi' } }],
  };
  await storage.saveConversation(conversation);
  return conversation;
}

async function request(method, path, { body = null, json = false, lang = 'en' } = {}) {
  const headers = { 'Accept-Language': lang };
  if (json) headers.Accept = 'application/json';
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const res = await fetch(`http://${base}${path}`, {
    method, headers, body: body ? new URLSearchParams(body).toString() : undefined, redirect: 'manual',
  });
  const text = await res.text();
  return { status: res.status, location: res.headers.get('location'), body: text, data: json && text.startsWith('{') ? JSON.parse(text) : null };
}

/** WebSocket subscribed to a conversation; next(type) waits for a push. */
async function subscriber(conversationId, lang = 'en') {
  const ws = new WebSocket(`ws://${base}/ws`, { headers: { 'Accept-Language': lang } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const pushed = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    const i = waiters.findIndex((w) => w.type === msg.type);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else pushed.push(msg);
  });
  const next = (type) => {
    const i = pushed.findIndex((m) => m.type === type);
    if (i >= 0) return Promise.resolve(pushed.splice(i, 1)[0]);
    return new Promise((resolve) => waiters.push({ type, resolve }));
  };
  ws.send(JSON.stringify({ type: 'hello', id: 1, conversationId }));
  await next('state');
  return { ws, next, pushed };
}

test('sidebar items carry their options (four links) and the page has the dialogs', async () => {
  const a = await makeConversation('First <one>');
  const b = await makeConversation('Second');
  const { body } = await request('GET', `/c/${a.id}`);
  const back = encodeURIComponent(`/c/${a.id}`);
  for (const c of [a, b]) {
    assert.ok(body.includes(`<li class="conversation-item" data-conversation-id="${c.id}"`), 'item');
    assert.ok(body.includes(`<ul class="conversation-actions">
<li><a href="/c/${c.id}">Open</a></li>
<li><a class="rename-link" href="/c/${c.id}/rename?return=${back}">Rename</a></li>
<li><a class="export-link" href="/c/${c.id}/export">Export (Markdown)</a></li>
<li><a class="delete-link" href="/c/${c.id}/delete?return=${back}">Delete</a></li>
</ul>`), 'links return to the current page');
  }
  assert.ok(!body.includes('rename-form'), 'no inline form');
  assert.ok(body.includes('<summary>Options for “First &lt;one&gt;”</summary>'), 'summary names the conversation, escaped');
  assert.match(body, /<dialog id="rename-dialog" class="confirm-dialog" aria-labelledby="rename-dialog-heading">\s*<h1 id="rename-dialog-heading">Rename conversation<\/h1>/);
  assert.match(body, /<label for="rename-dialog-title">New title<\/label>\s*<input type="text" id="rename-dialog-title" name="title" maxlength="200" autocomplete="off" autofocus>/);
  assert.match(body, /<p id="rename-dialog-error" class="field-error" role="alert" hidden><\/p>/);
  assert.match(body, /<dialog id="delete-dialog" class="confirm-dialog" aria-labelledby="delete-dialog-heading" aria-describedby="delete-dialog-text">/);
  assert.match(body, /<button type="submit" value="cancel" autofocus>Cancel<\/button>/);
  const ids = [...body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');

  const fr = await request('GET', '/', { lang: 'fr' });
  assert.ok(fr.body.includes('<summary>Options pour « Second »</summary>'));
});

test('rename with JSON: title changed, list position kept, subscribers notified', async () => {
  const c = await makeConversation('Old title');
  const sub = await subscriber(c.id, 'fr');
  const r = await request('POST', `/c/${c.id}/rename`, { body: { title: '  New   title ', return: '/' }, json: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true, title: 'New title', documentTitle: 'New title – ChatPlayground', optionsLabel: 'Options for “New title”' });
  const stored = await storage.getConversation(c.id);
  assert.equal(stored.title, 'New title');
  assert.equal(stored.updatedAt, c.updatedAt, 'updatedAt unchanged');
  const pushed = await sub.next('renamed');
  assert.deepEqual(pushed, {
    type: 'renamed', conversationId: c.id, title: 'New title',
    documentTitle: 'New title – ChatPlayground', optionsLabel: 'Options pour « New title »',
  });
  sub.ws.close();
  const page = await request('GET', `/c/${c.id}`);
  assert.match(page.body, /<h1 id="conversation-title">New title<\/h1>/);
});

test('rename errors', async () => {
  const c = await makeConversation('Keep me');
  const post = (id, title, json = true) => request('POST', `/c/${id}/rename`, { body: { title, return: '/' }, json });
  assert.deepEqual((await post(c.id, '   ')).data, { error: 'empty_title' });
  assert.equal((await post(c.id, '   ')).status, 400);
  assert.deepEqual((await post(c.id, 'x'.repeat(201))).data, { error: 'too_long' });
  assert.equal((await post(randomUUID(), 'x')).status, 404);
  assert.equal((await post('not-an-id', 'x')).status, 404);
  assert.equal((await storage.getConversation(c.id)).title, 'Keep me');
  // Without JavaScript: the rename page again, with the error.
  const html = await post(c.id, ' ', false);
  assert.equal(html.status, 400);
  assert.match(html.body, /<h1>Rename conversation<\/h1>/);
  assert.ok(html.body.includes('<input type="text" id="rename-title" name="title" value=" " required maxlength="200" aria-invalid="true" aria-describedby="rename-error">'));
  assert.match(html.body, /<p id="rename-error" class="field-error">The title is empty.<\/p>/);
  assert.equal((await post(randomUUID(), 'x', false)).status, 404);
});

test('rename page (without JavaScript)', async () => {
  const c = await makeConversation('Page <title>');
  const r = await request('GET', `/c/${c.id}/rename?return=${encodeURIComponent('/?cpage=2')}`, { lang: 'fr' });
  assert.equal(r.status, 200);
  assert.match(r.body, /<title>Renommer la conversation – ChatPlayground<\/title>/);
  assert.match(r.body, /<h1>Renommer la conversation<\/h1>/);
  assert.ok(r.body.includes(`<form method="post" action="/c/${c.id}/rename">`));
  assert.ok(r.body.includes('<input type="hidden" name="return" value="/?cpage=2">'));
  assert.ok(r.body.includes('<label for="rename-title">Nouveau titre</label>'));
  assert.ok(r.body.includes('<input type="text" id="rename-title" name="title" value="Page &lt;title&gt;" required maxlength="200">'));
  assert.ok(r.body.includes('<a href="/?cpage=2">Annuler</a>'));
  assert.equal((await request('GET', `/c/${randomUUID()}/rename`)).status, 404);
  const evil = await request('GET', `/c/${c.id}/rename?return=${encodeURIComponent('//evil.example')}`);
  assert.ok(evil.body.includes('<input type="hidden" name="return" value="/">'));
});

test('rename without JavaScript redirects to the return page (local only)', async () => {
  const c = await makeConversation('Plain form');
  const r = await request('POST', `/c/${c.id}/rename`, { body: { title: 'Renamed', return: `/c/${c.id}?page=1` } });
  assert.equal(r.status, 303);
  assert.equal(r.location, `/c/${c.id}?page=1`);
  const evil = await request('POST', `/c/${c.id}/rename`, { body: { title: 'Again', return: '//evil.example' } });
  assert.equal(evil.location, '/');
});

test('deletion confirmation page (without JavaScript)', async () => {
  const c = await makeConversation('To delete');
  const r = await request('GET', `/c/${c.id}/delete?return=${encodeURIComponent('/?cpage=2')}`);
  assert.equal(r.status, 200);
  assert.match(r.body, /<title>Delete conversation – ChatPlayground<\/title>/);
  assert.match(r.body, /<h1>Delete conversation<\/h1>\s*<p>Delete “To delete”\? This cannot be undone.<\/p>/);
  assert.ok(r.body.includes(`<form method="post" action="/c/${c.id}/delete" class="dialog-actions">`));
  assert.ok(r.body.includes('<input type="hidden" name="return" value="/?cpage=2">'));
  assert.ok(r.body.includes('<a href="/?cpage=2">Cancel</a>'));
  assert.equal((await request('GET', `/c/${randomUUID()}/delete`)).status, 404);
  assert.ok(await storage.getConversation(c.id), 'GET does not delete');
});

test('delete with JSON: removed, subscribers notified, 404 afterwards', async () => {
  const c = await makeConversation('Gone soon');
  const sub = await subscriber(c.id);
  const r = await request('POST', `/c/${c.id}/delete`, { body: { return: '/' }, json: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true });
  assert.equal(await storage.getConversation(c.id), null);
  assert.deepEqual(await sub.next('deleted'), { type: 'deleted', conversationId: c.id });
  sub.ws.close();
  const again = await request('POST', `/c/${c.id}/delete`, { body: {}, json: true });
  assert.equal(again.status, 404);
  assert.deepEqual(again.data, { error: 'not_found' });
  const list = await request('GET', '/');
  assert.ok(!list.body.includes(c.id), 'not in the list any more');
});

test('delete without JavaScript: redirect, never back to the deleted conversation', async () => {
  const a = await makeConversation('A');
  const r = await request('POST', `/c/${a.id}/delete`, { body: { return: `/c/${a.id}?page=2` } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/');
  const b = await makeConversation('B');
  const other = await makeConversation('Other');
  const r2 = await request('POST', `/c/${b.id}/delete`, { body: { return: `/c/${other.id}` } });
  assert.equal(r2.location, `/c/${other.id}`);
  assert.equal(returnAfterDelete(`/c/${a.id}`, a.id), '/');
  assert.equal(returnAfterDelete(`/c/${a.id}#x`, a.id), '/');
  assert.equal(returnAfterDelete(`/c/${a.id}x`, a.id), `/c/${a.id}x`);
  assert.equal(returnAfterDelete('http://evil.example/', a.id), '/');
});

test('deleting a conversation with a pending request stops it for good', async () => {
  const { conversation } = await chat.send({ conversationId: null, text: 'Wait #slow' });
  assert.ok(jobs.isPending(conversation.id));
  const r = await request('POST', `/c/${conversation.id}/delete`, { body: {}, json: true });
  assert.equal(r.status, 200);
  // Let the stopped job finish its handling.
  for (let i = 0; i < 50 && jobs.isPending(conversation.id); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(jobs.isPending(conversation.id), false);
  assert.equal(await storage.getConversation(conversation.id), null, 'not recreated by the stopped job');
});

// ---- Step 19: branch a conversation.

async function makeLongConversation(title) {
  const date = '2026-11-27T10:00:00.000Z';
  const conversation = {
    id: randomUUID(), title, createdAt: date, updatedAt: date,
    settings: { model: 'openrouter/free', temperature: 0.5, maxTokens: null, reasoningEffort: null },
    systemPrompt: { id: 'p1', name: 'Prompt', content: 'Be brief.', updatedAt: date },
    messages: [
      { role: 'user', content: 'First question', date },
      { role: 'assistant', date, raw: { role: 'assistant', content: 'First answer' }, model: 'm', cost: 0.1 },
      { role: 'user', content: 'Second question', date },
      { role: 'assistant', date, raw: { role: 'assistant', content: 'Second answer' } },
    ],
  };
  await storage.saveConversation(conversation);
  return conversation;
}

test('branch with JSON from an answer: copy of the first messages, original unchanged, listed first', async () => {
  const c = await makeLongConversation('Tree');
  const r = await request('POST', `/c/${c.id}/branch`, { body: { index: '1' }, json: true, lang: 'fr' });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.title, 'Tree (branche)');
  const id = r.data.url.slice('/c/'.length);
  assert.notEqual(id, c.id);
  const copy = await storage.getConversation(id);
  assert.deepEqual(copy.messages, c.messages.slice(0, 2));
  assert.deepEqual(copy.settings, c.settings);
  assert.deepEqual(copy.systemPrompt, c.systemPrompt);
  assert.ok(copy.updatedAt > c.updatedAt);
  assert.deepEqual((await storage.getConversation(c.id)).messages, c.messages, 'original unchanged');
  const list = await storage.listConversations({ page: 1, perPage: 25 });
  assert.equal(list.items[0].id, id);
  const page = await request('GET', r.data.url);
  assert.match(page.body, new RegExp(`<form class="branch-form" method="post" action="/c/${id}/branch"><input type="hidden" name="index" value="1">`));
  assert.doesNotMatch(page.body, /Second question/);
});

test('branch without JavaScript from a user message: redirect, the message goes back to the textarea', async () => {
  const c = await makeLongConversation('Edit me');
  const r = await request('POST', `/c/${c.id}/branch`, { body: { index: '2' } });
  assert.equal(r.status, 303);
  assert.match(r.location, /^\/c\/[0-9a-f-]{36}$/);
  const page = await request('GET', r.location);
  assert.match(page.body, /Second question<\/textarea>/);
  assert.match(page.body, /<h1 id="conversation-title">Edit me \(branch\)<\/h1>/);
  const copy = await storage.getConversation(r.location.slice('/c/'.length));
  assert.equal(copy.messages.length, 2, 'unanswered user message removed on display');
});

test('branch errors', async () => {
  const c = await makeLongConversation('Errors');
  for (const index of ['4', '-1', 'x', '']) {
    const r = await request('POST', `/c/${c.id}/branch`, { body: { index }, json: true });
    assert.equal(r.status, 400, `index ${JSON.stringify(index)}`);
  }
  assert.equal((await request('POST', `/c/${randomUUID()}/branch`, { body: { index: '0' }, json: true })).status, 404);
  assert.equal((await request('POST', '/c/not-an-id/branch', { body: { index: '0' } })).status, 404);
  assert.equal((await request('POST', `/c/${c.id}/branch`, { body: { index: '9' } })).status, 404, 'page without JS');
});

test('branching a conversation with a pending request leaves the request running', async () => {
  const { conversation } = await chat.send({ conversationId: null, text: 'Wait #slow' });
  const r = await request('POST', `/c/${conversation.id}/branch`, { body: { index: '0' }, json: true });
  assert.equal(r.status, 200);
  assert.ok(jobs.isPending(conversation.id));
  chat.stop(conversation.id);
  for (let i = 0; i < 50 && jobs.isPending(conversation.id); i++) await new Promise((resolve) => setTimeout(resolve, 20));
});
