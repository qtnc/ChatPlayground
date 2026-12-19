// Sending and receiving messages, end to end against the mock stub (step 8).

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
import { makeTitle, createChat } from '../server/chat.js';
import { tempStorage, testConfig } from './helpers.js';

let mock;
let server;
let wsApi;
let storage;
let base;
let jobs;
const logged = [];

before(async () => {
  mock = createMockServer({ delay: 5, slow: 3000, verbose: true, log: (line) => logged.push(line) });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  ({ storage } = await tempStorage());
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto',
  });
  jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 400 });
  // Same wiring as server/index.js: one chat shared by routes and sockets.
  const chat = createChat({ config, storage, jobs, llm, notify: (...args) => wsApi?.publish(...args) });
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

/** Last request body received by the mock (verbose log). */
function lastMockBody() {
  for (let i = logged.length - 1; i >= 0; i--) if (logged[i].startsWith('{')) return JSON.parse(logged[i]);
  return null;
}

/** WebSocket client: request() by id, next(type) waits for a pushed message. */
async function client(lang = 'en') {
  const ws = new WebSocket(`ws://${base}/ws`, { headers: { 'Accept-Language': lang } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let nextId = 1;
  const waiting = new Map();
  const pushed = [];
  const waiters = [];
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
    pushed,
    request(type, data = {}) {
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ws.send(JSON.stringify({ ...data, type, id }));
      });
    },
    next(type, timeoutMs = 3000) {
      const i = pushed.findIndex((m) => m.type === type);
      if (i >= 0) return Promise.resolve(pushed.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { type, resolve };
        waiters.push(w);
        setTimeout(() => {
          const j = waiters.indexOf(w);
          if (j >= 0) {
            waiters.splice(j, 1);
            reject(new Error(`no ${type} message`));
          }
        }, timeoutMs).unref();
      });
    },
    close() {
      return new Promise((resolve) => { ws.once('close', resolve); ws.close(); });
    },
  };
}

test('makeTitle', () => {
  assert.equal(makeTitle('  Hello   world  ', 8), 'Hello world');
  assert.equal(makeTitle('one two three four', 3), 'one two three…');
  assert.equal(makeTitle('x'.repeat(100), 8, 10), `${'x'.repeat(10)}…`);
});

test('first message creates the conversation, answer is stored and pushed', async () => {
  const c = await client();
  const accepted = await c.request('send', { conversationId: null, text: 'Bonjour <b>tout</b> le monde' });
  assert.equal(accepted.type, 'accepted');
  assert.equal(accepted.created, true);
  assert.equal(accepted.url, `/c/${accepted.conversationId}`);
  assert.equal(accepted.title, 'Bonjour <b>tout</b> le…');
  assert.equal(accepted.documentTitle, 'Bonjour <b>tout</b> le… – ChatPlayground');
  assert.equal(accepted.index, 0);
  assert.match(accepted.html, /<h2 id="message-0-heading" tabindex="-1">1\. Your message, today \d\d:\d\d [AP]M<\/h2>/);
  assert.ok(accepted.sidebarItem.includes(`<a class="conversation-link" href="/c/${accepted.conversationId}" aria-current="page"><span class="conversation-title">Bonjour &lt;b&gt;tout&lt;/b&gt; le…</span>`));
  assert.match(accepted.html, /Bonjour &lt;b&gt;tout&lt;\/b&gt; le monde/);

  const answer = await c.next('answer');
  assert.equal(answer.conversationId, accepted.conversationId);
  assert.equal(answer.index, 1);
  assert.equal(answer.messageCount, 2);
  assert.match(answer.html, /<h2 id="message-1-heading" tabindex="-1">2\. Assistant, /);
  assert.equal(lastMockBody().session_id, accepted.conversationId, 'conversation id used as session id');

  const stored = await storage.getConversation(accepted.conversationId);
  assert.equal(stored.messages.length, 2);
  const a = stored.messages[1];
  assert.equal(a.role, 'assistant');
  assert.equal(a.raw.role, 'assistant');
  assert.ok(a.model && a.usage && a.date && typeof a.durationMs === 'number');
  assert.equal(stored.settings.model, 'openrouter/free');
  assert.equal(stored.updatedAt, a.date);

  // Second turn: the stored assistant message is re-sent unchanged, without our metadata.
  await c.request('send', { conversationId: accepted.conversationId, text: 'Again #reasoning' });
  await c.next('answer');
  const body = lastMockBody();
  assert.deepEqual(body.messages[1], a.raw);
  assert.deepEqual(body.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  await c.close();
});

test('fragments are rendered in the language of each socket', async () => {
  const fr = await client('fr');
  const accepted = await fr.request('send', { conversationId: null, text: 'Salut' });
  assert.match(accepted.html, />1\. Votre message, aujourd&#39;hui \d\d:\d\d</);
  assert.match(accepted.documentTitle, /^Salut – ChatPlayground$/);
  assert.match((await fr.next('answer')).html, />2\. Assistant, /);
  await fr.close();
});

test('stop during a slow request removes the user message; other tabs are notified', async () => {
  const a = await client();
  const first = await a.request('send', { conversationId: null, text: 'Start' });
  await a.next('answer');
  const id = first.conversationId;

  const b = await client();
  await b.request('hello', { conversationId: id });

  const accepted = await a.request('send', { conversationId: id, text: 'Please wait #slow' });
  assert.equal(accepted.index, 2);
  const pushedToB = await b.next('userMessage');
  assert.equal(pushedToB.index, 2);
  assert.equal(a.pushed.find((m) => m.type === 'userMessage'), undefined, 'sender does not get its own userMessage');

  // While pending: busy, page rendered in the waiting state, hello reports it.
  assert.equal((await a.request('send', { conversationId: id, text: 'again' })).error, 'busy');
  const page = await (await fetch(`http://${base}/c/${id}`)).text();
  assert.match(page, /<button type="submit" id="send-button" hidden>/);
  assert.match(page, /<button type="button" id="stop-button">/);
  assert.match(page, /<p id="waiting-notice" class="notice waiting-notice">/);
  assert.match(page, /Please wait #slow/, 'pending user message displayed');
  assert.equal((await b.request('hello', { conversationId: id })).pending, true);

  assert.deepEqual(await b.request('stop', { conversationId: id }), { type: 'stopping', id: 3, stopped: true });
  for (const c of [a, b]) {
    const stopped = await c.next('stopped');
    assert.equal(stopped.removedIndex, 2);
    assert.equal(stopped.text, 'Please wait #slow');
    assert.equal(stopped.messageCount, 2);
  }
  const stored = await storage.getConversation(id);
  assert.equal(stored.messages.length, 2);
  assert.equal(stored.updatedAt, stored.messages[1].date, 'updatedAt back to the last message');
  assert.equal(jobs.isPending(id), false);
  const after = await (await fetch(`http://${base}/c/${id}`)).text();
  assert.match(after, /<button type="button" id="stop-button" hidden>/);
  await a.close();
  await b.close();
});

test('errors: displayed with details, not stored, user message removed', async () => {
  const c = await client();
  const first = await c.request('send', { conversationId: null, text: 'Hello' });
  await c.next('answer');
  const id = first.conversationId;

  await c.request('send', { conversationId: id, text: 'Fail #error429' });
  const error = await c.next('error');
  assert.equal(error.removedIndex, 2);
  assert.equal(error.text, 'Fail #error429');
  assert.match(error.html, /<h2 tabindex="-1">Error<\/h2>/);
  assert.match(error.html, /HTTP 429/);
  assert.match(error.html, /Rate limit exceeded/);
  assert.match(error.html, /<summary>Technical details<\/summary>/);
  assert.equal((await storage.getConversation(id)).messages.length, 2);

  await c.request('send', { conversationId: id, text: 'Wait #timeout' });
  const timeout = await c.next('error');
  assert.match(timeout.html, /No answer within the time limit/);

  await c.request('send', { conversationId: id, text: 'Boom #error500' });
  assert.match((await c.next('error')).html, /HTTP 500/);
  assert.equal((await storage.getConversation(id)).messages.length, 2);
  await c.close();
});

test('invalid sends and catching up with messages', async () => {
  const c = await client();
  assert.equal((await c.request('send', { conversationId: null, text: '   ' })).error, 'invalid_request');
  assert.equal((await c.request('send', { conversationId: randomUUID(), text: 'x' })).error, 'not_found');
  assert.equal((await c.request('send', { conversationId: null, text: 'x'.repeat(200_001) })).error, 'too_long');
  assert.equal((await c.request('stop', {})).error, 'invalid_request');
  assert.equal((await c.request('stop', { conversationId: randomUUID() })).stopped, false);

  const first = await c.request('send', { conversationId: null, text: 'Catch up' });
  await c.next('answer');
  const reply = await c.request('messages', { conversationId: first.conversationId, from: 1 });
  assert.equal(reply.messageCount, 2);
  assert.equal(reply.items.length, 1);
  assert.equal(reply.items[0].index, 1);
  assert.equal(reply.items[0].role, 'assistant');
  assert.match(reply.items[0].html, /id="message-1"/);
  assert.equal((await c.request('messages', { conversationId: randomUUID(), from: 0 })).error, 'not_found');
  await c.close();
});

test('shutdown stops pending requests and removes their user messages', async () => {
  const c = await client();
  const first = await c.request('send', { conversationId: null, text: 'Slow #slow' });
  assert.equal(jobs.isPending(first.conversationId), true);
  await wsApi.chat.shutdown();
  assert.equal(jobs.isPending(first.conversationId), false);
  assert.equal((await storage.getConversation(first.conversationId)).messages.length, 0);
  assert.equal((await c.next('stopped')).removedIndex, 0);
  await c.close();
});

test('a request interrupted by a crash is repaired on display', async () => {
  const date = '2026-11-27T10:00:00.000Z';
  const conversation = {
    id: randomUUID(), title: 'Crash', createdAt: date, updatedAt: date, settings: {}, systemPrompt: null,
    messages: [
      { role: 'user', content: 'Q1', date },
      { role: 'assistant', raw: { role: 'assistant', content: 'A1' }, date },
      { role: 'user', content: 'Lost <question>', date: '2026-11-27T10:01:00.000Z' },
    ],
  };
  await storage.saveConversation(conversation);
  const page = await (await fetch(`http://${base}/c/${conversation.id}`)).text();
  assert.match(page, /aria-describedby="prompt-help">\nLost &lt;question&gt;<\/textarea>/, 'text put back in the prompt');
  assert.ok(!page.includes('id="message-2"'), 'unanswered message removed');
  const stored = await storage.getConversation(conversation.id);
  assert.equal(stored.messages.length, 2);
  assert.equal(stored.updatedAt, date);

  // Same through hello (open page catching up after a restart).
  stored.messages.push({ role: 'user', content: 'Lost again', date: '2026-11-27T10:02:00.000Z' });
  await storage.saveConversation(stored);
  const c = await client();
  assert.equal((await c.request('hello', { conversationId: conversation.id })).messageCount, 2);
  await c.close();
});
