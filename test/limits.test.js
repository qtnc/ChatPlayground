// Configurable limits: system prompt, user message and title lengths, total
// size of the attached files; form body size of the system prompt forms.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { setupWebSocket, maxPayloadBytes } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { DEFAULTS } from '../server/config.js';
import { tempStorage, testConfig } from './helpers.js';

const E_ACUTE = String.fromCharCode(233);
const CRLF = String.fromCharCode(13, 10);

let server;
let wsApi;
let storage;
let base;

const config = testConfig({
  baseUrl: 'http://127.0.0.1:9/v1/', // never reached: every send is refused
  defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
  requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
  titleWords: 8, focusOnAnswer: 'auto',
  maxSystemPromptLength: 60_000, maxMessageLength: 50, maxTitleLength: 20,
  maxAttachmentSize: 4000, maxAttachments: 3, maxAttachmentsTotalSize: 6000,
});

before(async () => {
  ({ storage } = await tempStorage());
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 2000 });
  const chat = createChat({ config, storage, jobs, llm, notify: (...args) => wsApi?.publish(...args) });
  server = http.createServer(createApp({ config, storage, jobs, chat }));
  wsApi = setupWebSocket(server, { config, storage, jobs, chat });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `127.0.0.1:${server.address().port}`;
});

after(() => {
  wsApi.close();
  server.close();
});

async function post(urlPath, body, { json = true } = {}) {
  const headers = { 'Accept-Language': 'en', 'Content-Type': 'application/x-www-form-urlencoded' };
  if (json) headers.Accept = 'application/json';
  const res = await fetch(`http://${base}${urlPath}`, { method: 'POST', headers, body: new URLSearchParams(body).toString(), redirect: 'manual' });
  const text = await res.text();
  return { status: res.status, body: text, data: text.startsWith('{') ? JSON.parse(text) : null };
}

async function page(urlPath) {
  return (await fetch(`http://${base}${urlPath}`, { headers: { 'Accept-Language': 'en' } })).text();
}

async function sendOverWs(data) {
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const reply = new Promise((resolve) => ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id === 1) resolve(msg);
  }));
  ws.send(JSON.stringify({ ...data, type: 'send', id: 1 }));
  const msg = await reply;
  ws.close();
  return msg;
}

test('defaults of the limits', () => {
  assert.equal(DEFAULTS.maxSystemPromptLength, 100_000);
  assert.equal(DEFAULTS.maxMessageLength, 200_000);
  assert.equal(DEFAULTS.maxTitleLength, 200);
  assert.equal(DEFAULTS.maxAttachmentsTotalSize, 20 * 1024 * 1024);
  assert.equal(maxPayloadBytes({}), 200_000 * 6 + 64 * 1024);
  assert.equal(maxPayloadBytes({ maxMessageLength: 10 }), 1024 * 1024, 'at least 1 MB');
});

test('system prompt: a 45 KB prompt with accents and line ends is saved (form body above 16 kB)', async () => {
  const line = `${E_ACUTE.repeat(40)}${CRLF}`;
  const content = line.repeat(Math.ceil(45_000 / line.length));
  const res = await post('/system-prompts/new', { name: 'Long', content });
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal((await storage.getSystemPrompt(res.data.id)).content, content.replaceAll(CRLF, '\n'));
});

test('system prompt: content over the configured length', async () => {
  const over = await post('/system-prompts/new', { name: 'Too long', content: 'x'.repeat(60_001) });
  assert.equal(over.status, 400);
  assert.deepEqual(over.data.fields, ['content']);
  assert.ok(over.data.html.includes('The content is too long (60,000 characters at most).'));
  // Far beyond: the body is refused before parsing, the form comes back
  // with the same error.
  const huge = await post('/system-prompts/new', { name: 'Huge', content: 'x'.repeat(60_000 * 9 + 20_000) });
  assert.equal(huge.status, 413);
  assert.equal(huge.data.error, 'invalid');
  assert.ok(huge.data.html.includes('The content is too long (60,000 characters at most).'));
  const hugePage = await post('/system-prompts/new', { name: 'Huge', content: 'x'.repeat(60_000 * 9 + 20_000) }, { json: false });
  assert.equal(hugePage.status, 413);
  assert.ok(hugePage.body.includes('The content is too long (60,000 characters at most).'));
});

test('user message: configured length, given to app.js', async () => {
  const home = await page('/');
  assert.ok(home.includes('data-max-length="50" data-max-length-text="50"'));
  assert.equal((await sendOverWs({ conversationId: null, text: 'x'.repeat(51) })).error, 'too_long');
});

test('title: configured length for rename (dialog, page and server)', async () => {
  const id = randomUUID();
  await storage.saveConversation({
    id, title: 'Short', createdAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-29T10:00:00.000Z',
    settings: { model: 'openrouter/free' }, systemPrompt: null, messages: [],
  });
  assert.ok((await page(`/c/${id}`)).includes('id="rename-dialog-title" name="title" maxlength="20"'));
  assert.ok((await page(`/c/${id}/rename`)).includes('required maxlength="20"'));
  assert.equal((await post(`/c/${id}/rename`, { title: 'x'.repeat(21) })).data.error, 'too_long');
  const refused = await post(`/c/${id}/rename`, { title: 'x'.repeat(21) }, { json: false });
  assert.equal(refused.status, 400);
  assert.ok(refused.body.includes('The title is too long (20 characters at most).'));
  assert.equal((await post(`/c/${id}/rename`, { title: 'x'.repeat(20) })).data.ok, true);
});

test('attachments: total size of a message', async () => {
  const home = await page('/');
  assert.ok(home.includes('data-max-total-size="6000" data-max-total-size-text="5.9 kB"'));
  assert.ok(home.includes('Up to 3 files, 3.9 kB at most each, 5.9 kB in all.'));
  const ids = [];
  for (const name of ['a.txt', 'b.txt']) {
    const res = await fetch(`http://${base}/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-File-Name': name, Accept: 'application/json' },
      body: Buffer.alloc(3500, 97),
    });
    assert.equal(res.status, 201);
    ids.push((await res.json()).id);
  }
  assert.equal((await sendOverWs({ conversationId: null, text: 'x', attachments: ids })).error, 'attachments_too_large');
  assert.ok(await storage.getAttachment(null, ids[0]), 'the files stay pending');
});
