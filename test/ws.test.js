// WebSocket protocol: hello/state, subscriptions per conversation (step 7).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { tempStorage } from './helpers.js';

let server;
let wsApi;
let url;
let jobs;
let conv;
let other;

function conversation(messageCount) {
  const date = '2026-11-27T10:00:00.000Z';
  return {
    id: randomUUID(), title: 'T', createdAt: date, updatedAt: date, settings: {}, systemPrompt: null,
    messages: Array.from({ length: messageCount }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}`, date })),
  };
}

before(async () => {
  const { storage } = await tempStorage();
  conv = conversation(6); // ends with an assistant message (a trailing user
  // message without a pending job would be repaired, see chat.js)
  other = conversation(0);
  await storage.saveConversation(conv);
  await storage.saveConversation(other);
  jobs = new JobManager();
  const config = { messagesPerPage: 2, conversationsPerPage: 25 };
  server = http.createServer(createApp({ config, storage }));
  wsApi = setupWebSocket(server, { config, storage, jobs });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `ws://127.0.0.1:${server.address().port}/ws`;
});

after(() => {
  wsApi.close();
  server.close();
});

/** Open a client with a promise-based request() and a queue of pushed messages. */
async function client() {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let nextId = 1;
  const waiting = new Map();
  const pushed = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    } else {
      pushed.push(msg);
    }
  });
  return {
    ws,
    pushed,
    request(type, data = {}) {
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ws.send(JSON.stringify({ ...data, type, id }));
      });
    },
    close() {
      return new Promise((resolve) => { ws.once('close', resolve); ws.close(); });
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

test('ping and protocol errors', async () => {
  const c = await client();
  assert.deepEqual(await c.request('ping'), { type: 'pong', id: 1 });
  assert.equal((await c.request('nope')).error, 'unknown_type');
  assert.equal((await c.request('toString')).error, 'unknown_type', 'no prototype lookup');
  assert.equal((await c.request('hello', { conversationId: 42 })).error, 'invalid_request');
  c.ws.send('{not json');
  await tick();
  assert.deepEqual(c.pushed.pop(), { type: 'fail', error: 'invalid_json' });
  await c.close();
});

test('hello returns the conversation state', async () => {
  const c = await client();
  assert.deepEqual(await c.request('hello', { conversationId: conv.id }), {
    type: 'state', id: 1, conversationId: conv.id, pending: false, startedAt: null, messageCount: 6, storedCount: 6, lastPage: 3, live: null,
  });
  assert.deepEqual(await c.request('hello', { conversationId: null }), {
    type: 'state', id: 2, conversationId: null, pending: false, startedAt: null, messageCount: 0, storedCount: 0, lastPage: 1, live: null,
  });
  assert.equal((await c.request('hello', { conversationId: randomUUID() })).error, 'not_found');
  assert.equal((await c.request('hello', { conversationId: '../x' })).error, 'not_found');
  await c.close();
});

test('hello reports a pending job', async () => {
  let release;
  const done = jobs.start(other.id, () => new Promise((resolve) => { release = resolve; }));
  const c = await client();
  const state = await c.request('hello', { conversationId: other.id });
  assert.equal(state.pending, true);
  assert.equal(state.startedAt, jobs.startedAt(other.id));
  release('ok');
  await done;
  assert.equal((await c.request('hello', { conversationId: other.id })).pending, false);
  await c.close();
});

test('subscriptions: several tabs, switching, closing', async () => {
  const a = await client();
  const b = await client();
  await a.request('hello', { conversationId: conv.id });
  await b.request('hello', { conversationId: conv.id });
  assert.equal(wsApi.subscriberCount(conv.id), 2, 'both tabs subscribed');

  assert.equal(wsApi.publish(conv.id, { type: 'test', n: 1 }), 2);
  await tick();
  assert.deepEqual(a.pushed, [{ type: 'test', n: 1 }]);
  assert.deepEqual(b.pushed, [{ type: 'test', n: 1 }]);

  await b.request('hello', { conversationId: other.id });
  assert.equal(wsApi.subscriberCount(conv.id), 1, 'b left conv');
  assert.equal(wsApi.subscriberCount(other.id), 1);

  await b.request('hello', { conversationId: randomUUID() });
  assert.equal(wsApi.subscriberCount(other.id), 0, 'failed hello unsubscribes');

  await a.close();
  await tick();
  assert.equal(wsApi.subscriberCount(conv.id), 0, 'closed socket removed');
  assert.equal(wsApi.publish(conv.id, { type: 'test' }), 0);
  await b.close();
});

test('pagination request returns the markup of a message page', async () => {
  const c = await client();
  const reply = await c.request('pagination', { conversationId: conv.id, page: 2, cpage: 3 });
  assert.equal(reply.type, 'pagination');
  assert.equal(reply.pageCount, 3);
  assert.match(reply.top, /<nav class="pagination message-pagination" aria-label="Message pages, top">/);
  assert.match(reply.bottom, /aria-label="Message pages, bottom"/);
  assert.match(reply.top, /Page 2 of 3/);
  assert.ok(reply.top.includes(`<a href="/c/${conv.id}?page=3&amp;cpage=3">Next page</a>`));
  const single = await c.request('pagination', { conversationId: other.id, page: 1 });
  assert.deepEqual([single.pageCount, single.top, single.bottom], [1, '', '']);
  assert.equal((await c.request('pagination', { conversationId: randomUUID() })).error, 'not_found');
  assert.equal((await c.request('pagination', {})).error, 'invalid_request');
  await c.close();
});
