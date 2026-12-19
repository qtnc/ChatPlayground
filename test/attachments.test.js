// File attachments (step 20): kind detection, request parts, storage,
// upload / download routes, sending end to end against the mock stub.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient, buildRequestBody } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import {
  detectKind, cleanFileName, attachmentPart, textFilePart, unsupportedKinds, formatSize, decodeText,
} from '../server/attachments.js';
import { renderMessage } from '../server/views/messages.js';
import { createI18n } from '../server/i18n.js';
import { tempStorage, testConfig } from './helpers.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mock', 'fixtures');
const sample = (name) => fs.readFileSync(path.join(FIXTURES, name));
const NL = String.fromCharCode(10);
const i18n = createI18n();
const ctx = (locale = 'en') => ({ locale, formatLocale: locale, t: (key, params) => i18n.t(locale, key, params) });

// ---- kinds and parts

test('detectKind: by type, by extension, by content', () => {
  const png = sample('sample.png');
  assert.deepEqual(detectKind({ name: 'a.png', type: 'image/png', data: png }), { kind: 'image', type: 'image/png' });
  assert.deepEqual(detectKind({ name: 'a.png', type: '', data: png }), { kind: 'image', type: 'image/png' });
  assert.deepEqual(detectKind({ name: 'a.pdf', type: 'application/octet-stream', data: sample('sample.pdf') }), { kind: 'file', type: 'application/pdf' });
  assert.deepEqual(detectKind({ name: 'a.wav', type: 'audio/wav', data: sample('sample.wav') }), { kind: 'audio', type: 'audio/wav' });
  assert.deepEqual(detectKind({ name: 'a.mp4', type: '', data: Buffer.from([0, 1, 2]) }), { kind: 'video', type: 'video/mp4' });
  assert.equal(detectKind({ name: 'a.docx', type: '', data: Buffer.from('PK') }).kind, 'file');
  // Source code with no known type: valid UTF-8 without NUL bytes.
  assert.deepEqual(detectKind({ name: 'script.py', type: '', data: Buffer.from('print("é")') }), { kind: 'text', type: 'text/plain' });
  assert.equal(detectKind({ name: 'data.json', type: 'application/json; charset=utf-8', data: Buffer.from('{}') }).kind, 'text');
  assert.equal(detectKind({ name: 'a.svg', type: 'image/svg+xml', data: Buffer.from('<svg/>') }).kind, 'text');
  // Declared text in Windows-1252: still text, decoded with that encoding.
  const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
  assert.equal(detectKind({ name: 'a.csv', type: 'text/csv', data: latin }).kind, 'text');
  assert.equal(decodeText(latin), 'café');
  assert.equal(detectKind({ name: 'blob', type: '', data: Buffer.from([0xff, 0x00, 0xfe]) }).kind, 'file');
});

test('cleanFileName: no path, no control characters, limited length', () => {
  assert.equal(cleanFileName('C:\\Users\\me\\report.pdf'), 'report.pdf');
  assert.equal(cleanFileName('../../etc/passwd'), 'passwd');
  assert.equal(cleanFileName(`a${String.fromCharCode(0)}b${String.fromCharCode(10)}.txt`), 'ab.txt');
  assert.equal(cleanFileName(''), 'file');
  const long = cleanFileName(`${'x'.repeat(300)}.txt`);
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('.txt'));
});

test('content parts per kind', () => {
  const data = Buffer.from('abc');
  assert.deepEqual(attachmentPart({ name: 'i.png', type: 'image/png', kind: 'image' }, data),
    { type: 'image_url', image_url: { url: 'data:image/png;base64,YWJj' } });
  assert.deepEqual(attachmentPart({ name: 'd.pdf', type: 'application/pdf', kind: 'file' }, data),
    { type: 'file', file: { filename: 'd.pdf', file_data: 'data:application/pdf;base64,YWJj' } });
  assert.deepEqual(attachmentPart({ name: 's.mp3', type: 'audio/mpeg', kind: 'audio' }, data),
    { type: 'input_audio', input_audio: { data: 'YWJj', format: 'mp3' } });
  assert.deepEqual(attachmentPart({ name: 's.wav', type: 'audio/x-wav', kind: 'audio' }, data).input_audio.format, 'wav');
  assert.deepEqual(attachmentPart({ name: 'v.mp4', type: 'video/mp4', kind: 'video' }, data),
    { type: 'video_url', video_url: { url: 'data:video/mp4;base64,YWJj' } });
  assert.deepEqual(attachmentPart({ name: 'n.txt', type: 'text/plain', kind: 'text' }, data),
    { type: 'text', text: `File: n.txt${NL}${NL}\`\`\`${NL}abc${NL}\`\`\`` });
  assert.deepEqual(attachmentPart({ name: 'gone.png', kind: 'image' }, null), { type: 'text', text: '[Attachment unavailable: gone.png]' });
  // The fence is longer than any backtick run of the file.
  const part = textFilePart('code.md', `a${NL}\`\`\`\`js${NL}x${NL}\`\`\`\`${NL}`);
  assert.ok(part.text.includes(`${NL}\`\`\`\`\`${NL}a`));
  assert.ok(part.text.endsWith(`${NL}\`\`\`\`\``));
});

test('request body: user messages with attachments become content arrays', () => {
  const messages = [
    { role: 'user', content: 'Describe', date: 'x', attachments: [{ id: 'a1', name: 'i.png', type: 'image/png', kind: 'image', size: 3 }, { id: 'a2', name: 'n.txt', type: 'text/plain', kind: 'text', size: 2 }] },
    { role: 'assistant', raw: { role: 'assistant', content: 'An image.' } },
    { role: 'user', content: 'Thanks', date: 'y' },
    { role: 'user', content: '', date: 'z', attachments: [{ id: 'a3', name: 'd.pdf', type: 'application/pdf', kind: 'file', size: 1 }] },
  ];
  const files = new Map([['a1', Buffer.from('abc')], ['a2', Buffer.from('hi')], ['a3', Buffer.from('%')]]);
  const body = buildRequestBody({ model: 'm', messages, systemPrompt: null, files });
  assert.deepEqual(body.messages[0], {
    role: 'user',
    content: [
      { type: 'text', text: 'Describe' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YWJj' } },
      { type: 'text', text: `File: n.txt${NL}${NL}\`\`\`${NL}hi${NL}\`\`\`` },
    ],
  });
  assert.deepEqual(body.messages[1], { role: 'assistant', content: 'An image.' });
  assert.deepEqual(body.messages[2], { role: 'user', content: 'Thanks' });
  // No text: only the file part.
  assert.deepEqual(body.messages[3].content, [{ type: 'file', file: { filename: 'd.pdf', file_data: 'data:application/pdf;base64,JQ==' } }]);
});

test('unsupportedKinds: from the input modalities, unknown = all accepted', () => {
  const list = [{ kind: 'text' }, { kind: 'image' }, { kind: 'audio' }, { kind: 'image' }];
  assert.deepEqual(unsupportedKinds(list, ['text']), ['image', 'audio']);
  assert.deepEqual(unsupportedKinds(list, ['text', 'image']), ['audio']);
  assert.deepEqual(unsupportedKinds(list, []), []);
  assert.deepEqual(unsupportedKinds(list, undefined), []);
  assert.deepEqual(unsupportedKinds([{ kind: 'text' }], ['image']), []);
});

test('formatSize in English and French', () => {
  assert.equal(formatSize(ctx('en'), 1), '1 byte');
  assert.equal(formatSize(ctx('en'), 512), '512 bytes');
  assert.equal(formatSize(ctx('en'), 1536), '1.5 kB');
  assert.equal(formatSize(ctx('en'), 5 * 1024 * 1024), '5 MB');
  assert.match(formatSize(ctx('fr'), 1536), /^1,5.ko$/);
  assert.equal(formatSize(ctx('fr'), 10), '10 octets');
});

test('display: attached files listed with links, images shown small', () => {
  const message = {
    role: 'user', content: 'Look', date: '2026-11-27T10:00:00.000Z',
    attachments: [
      { id: '11111111-1111-4111-8111-111111111111', name: 'photo <1>.png', type: 'image/png', size: 2048, kind: 'image' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'notes.pdf', type: 'application/pdf', size: 10, kind: 'file' },
    ],
  };
  const cid = '33333333-3333-4333-8333-333333333333';
  const out = String(renderMessage(ctx('en'), message, 0, { conversationId: cid }));
  assert.ok(out.includes('<p id="message-0-attachments" class="attachments-title">Attached files (2)</p>'));
  assert.ok(out.includes('<ul aria-labelledby="message-0-attachments">'));
  assert.ok(out.includes(`<a href="/attachments/${cid}/11111111-1111-4111-8111-111111111111">photo &lt;1&gt;.png</a> (image, 2 kB)`));
  assert.ok(out.includes(`<img class="attachment-image" src="/attachments/${cid}/11111111-1111-4111-8111-111111111111" alt="photo &lt;1&gt;.png" loading="lazy">`));
  assert.ok(out.includes('notes.pdf</a> (document, 10 bytes)'));
  assert.equal((out.match(/<img /g) ?? []).length, 1);
  // Restored on stop from data-attachments (escaped JSON).
  const json = /data-attachments="([^"]*)"/.exec(out)[1].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  assert.deepEqual(JSON.parse(json).map((a) => [a.name, a.sizeText, a.kindText]), [['photo <1>.png', '2 kB', 'image'], ['notes.pdf', '10 bytes', 'document']]);
  // The copy source stays the text only.
  assert.ok(out.includes('data-source="Look"'));
  assert.ok(!String(renderMessage(ctx('en'), { role: 'user', content: 'x' }, 1, {})).includes('message-attachments'));
});

// ---- storage

test('storage: pending, claim, release, copy, delete, clean-up', async () => {
  const { storage, dataDir } = await tempStorage();
  const a = await storage.saveAttachment({ name: 'a.txt', type: 'text/plain', kind: 'text', data: Buffer.from('hello') });
  assert.equal(a.size, 5);
  assert.deepEqual(await storage.getAttachment(null, a.id), a);
  assert.equal((await storage.getAttachmentData(null, a.id)).toString(), 'hello');
  assert.equal(await storage.getAttachment(null, 'not-an-id'), null);

  const c1 = randomUUID();
  await storage.saveConversation({ id: c1, title: 't', messages: [] });
  assert.deepEqual((await storage.claimAttachments(c1, [a.id])).map((m) => m.id), [a.id]);
  assert.equal(await storage.getAttachment(null, a.id), null);
  assert.equal((await storage.getAttachmentData(c1, a.id)).toString(), 'hello');
  await assert.rejects(storage.claimAttachments(c1, [randomUUID()]), /Unknown attachment/);

  await storage.releaseAttachments(c1, [a.id]);
  assert.ok(await storage.getAttachment(null, a.id));
  await storage.claimAttachments(c1, [a.id]);

  const c2 = randomUUID();
  await storage.copyAttachments(c1, c2, [a.id, randomUUID()]); // missing one skipped
  assert.equal((await storage.getAttachmentData(c2, a.id)).toString(), 'hello');
  await storage.deleteAttachments(c2);
  assert.equal(await storage.getAttachmentData(c2, a.id), null);
  assert.ok(await storage.getAttachmentData(c1, a.id), 'the original keeps its files');

  const b = await storage.saveAttachment({ name: 'b.bin', type: '', kind: 'file', data: Buffer.from([1]) });
  assert.equal(await storage.deletePendingAttachment(b.id), true);
  assert.equal(await storage.deletePendingAttachment(b.id), false);

  // Clean-up: old pending uploads, files of unknown conversations.
  const old = await storage.saveAttachment({ name: 'old.txt', type: 'text/plain', kind: 'text', data: Buffer.from('o') });
  const fresh = await storage.saveAttachment({ name: 'new.txt', type: 'text/plain', kind: 'text', data: Buffer.from('n') });
  const past = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  for (const ext of ['json', 'data']) fs.utimesSync(path.join(dataDir, 'attachments', 'pending', `${old.id}.${ext}`), past, past);
  const orphan = randomUUID();
  await storage.copyAttachments(c1, orphan, [a.id]);
  assert.equal(await storage.cleanAttachments(), 2);
  assert.equal(await storage.getAttachment(null, old.id), null);
  assert.ok(await storage.getAttachment(null, fresh.id));
  assert.equal(await storage.getAttachment(orphan, a.id), null);
  assert.ok(await storage.getAttachment(c1, a.id), 'files of a stored conversation are kept');
});

// ---- end to end (mock stub)

let mock;
let server;
let wsApi;
let storage;
let base;
let jobs;
const logged = [];
const MAX_SIZE = 4000;

// Models in memory: one text-only model, others unknown (all accepted).
const models = {
  peek: ({ model: id }) => (id === 'mock/text-only' ? { id, name: 'Text only', inputModalities: ['text'] } : null),
  labelOf: ({ model }) => model,
  list: async () => [],
  get: async () => null,
};

before(async () => {
  mock = createMockServer({ delay: 5, slow: 3000, verbose: true, log: (line) => logged.push(line) });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  ({ storage } = await tempStorage());
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto', maxAttachmentSize: MAX_SIZE, maxAttachments: 3,
  });
  jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 2000 });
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

function lastMockBody() {
  for (let i = logged.length - 1; i >= 0; i--) if (logged[i].startsWith('{')) return JSON.parse(logged[i]);
  return null;
}

async function upload(name, type, data) {
  const res = await fetch(`http://${base}/attachments`, {
    method: 'POST',
    headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(name), Accept: 'application/json', 'Accept-Language': 'en' },
    body: data,
  });
  return { status: res.status, data: await res.json() };
}

/** WebSocket client: request() by id, next(type) waits for a pushed message. */
async function client() {
  const ws = new WebSocket(`ws://${base}/ws`, { headers: { 'Accept-Language': 'en' } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let nextId = 1;
  const waiting = new Map();
  const pushed = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
      return;
    }
    const w = waiters.findIndex((x) => x.type === msg.type);
    if (w >= 0) waiters.splice(w, 1)[0].resolve(msg);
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
    close: () => ws.close(),
  };
}

test('upload: kinds, size limit, empty file, removal', async () => {
  const png = await upload('sample.png', 'image/png', sample('sample.png'));
  assert.equal(png.status, 201);
  assert.equal(png.data.kind, 'image');
  assert.equal(png.data.kindText, 'image');
  assert.equal(png.data.sizeText, '201 bytes');
  assert.equal(png.data.name, 'sample.png');

  const big = await upload('big.bin', 'application/octet-stream', Buffer.alloc(MAX_SIZE + 1, 1));
  assert.equal(big.status, 413);
  assert.deepEqual(big.data, { error: 'too_large', maxSize: '3.9 kB' });
  const empty = await upload('empty.txt', 'text/plain', Buffer.alloc(0));
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.data, { error: 'empty' });

  const res = await fetch(`http://${base}/attachments/${png.data.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal(await storage.getAttachment(null, png.data.id), null);
  assert.equal((await fetch(`http://${base}/attachments/${png.data.id}`, { method: 'DELETE' })).status, 404);
});

test('send with attachments: request parts, stored message, display, download', async () => {
  const txt = (await upload('sample.txt', 'text/plain', sample('sample.txt'))).data;
  const png = (await upload('sample.png', 'image/png', sample('sample.png'))).data;
  const pdf = (await upload('sample.pdf', 'application/pdf', sample('sample.pdf'))).data;
  const c = await client();
  const accepted = await c.request('send', { conversationId: null, text: 'What is this? #attachments', attachments: [txt.id, png.id, pdf.id] });
  assert.equal(accepted.type, 'accepted');
  assert.ok(accepted.html.includes('Attached files (3)'));
  const answer = await c.next('answer');
  assert.ok(answer.html.includes('Received 4 content parts'));
  assert.ok(answer.html.includes('image_url: image/png, 201 bytes'));
  assert.ok(answer.html.includes('file: sample.pdf, application/pdf, 595 bytes'));

  const body = lastMockBody();
  const parts = body.messages.at(-1).content;
  assert.deepEqual(parts.map((p) => p.type), ['text', 'text', 'image_url', 'file']);
  assert.ok(parts[1].text.startsWith(`File: sample.txt${NL}${NL}\`\`\`\`${NL}Sample text attachment.`));

  const id = accepted.conversationId;
  const stored = await storage.getConversation(id);
  assert.deepEqual(stored.messages[0].attachments.map((a) => [a.name, a.kind]), [['sample.txt', 'text'], ['sample.png', 'image'], ['sample.pdf', 'file']]);
  assert.deepEqual(Object.keys(stored.messages[0].attachments[0]).sort(), ['id', 'kind', 'name', 'size', 'type']);
  assert.equal(await storage.getAttachment(null, png.id), null, 'no longer pending');

  // Second turn: the files are sent again.
  await c.request('send', { conversationId: id, text: 'And now?' });
  await c.next('answer');
  assert.deepEqual(lastMockBody().messages[0].content.map((p) => p.type), ['text', 'text', 'image_url', 'file']);
  assert.equal(lastMockBody().messages[2].content, 'And now?');

  const page = await (await fetch(`http://${base}/c/${id}`, { headers: { 'Accept-Language': 'en' } })).text();
  assert.ok(page.includes(`<a href="/attachments/${id}/${pdf.id}">sample.pdf</a> (document, 595 bytes)`));
  assert.ok(page.includes(`alt="sample.png"`));
  assert.ok(page.includes('id="attachment-input"'));
  assert.ok(page.includes('data-max-count="3"'));

  const image = await fetch(`http://${base}/attachments/${id}/${png.id}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.match(image.headers.get('content-disposition'), /^inline; filename\*=UTF-8''sample\.png$/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), sample('sample.png'));
  const doc = await fetch(`http://${base}/attachments/${id}/${pdf.id}`);
  assert.match(doc.headers.get('content-disposition'), /^attachment;/);
  assert.equal(doc.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(`http://${base}/attachments/${id}/${randomUUID()}`)).status, 404);
  assert.equal((await fetch(`http://${base}/attachments/${randomUUID()}/${png.id}`)).status, 404);

  // Branch: the copy has its own files; deleting the original keeps them.
  const branch = await fetch(`http://${base}/c/${id}/branch`, {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'index=1',
  }).then((r) => r.json());
  const branchId = branch.url.split('/').pop();
  await fetch(`http://${base}/c/${id}/delete`, { method: 'POST', headers: { Accept: 'application/json' } });
  assert.equal(await storage.getAttachmentData(id, png.id), null, 'deleted with the conversation');
  assert.deepEqual(await storage.getAttachmentData(branchId, png.id), sample('sample.png'));
  c.close();
});

test('send refusals: unknown file, too many, kind not accepted by the model', async () => {
  const c = await client();
  assert.equal((await c.request('send', { conversationId: null, text: 'x', attachments: [randomUUID()] })).error, 'attachment_not_found');
  assert.equal((await c.request('send', { conversationId: null, text: 'x', attachments: ['bad'] })).error, 'invalid_request');
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  assert.equal((await c.request('send', { conversationId: null, text: 'x', attachments: ids })).error, 'too_many_attachments');
  assert.equal((await c.request('send', { conversationId: null, text: '  ' })).error, 'invalid_request');

  // A conversation on a text-only model refuses an image (text files pass).
  const id = randomUUID();
  await storage.saveConversation({
    id, title: 'Text only', createdAt: '2026-11-27T10:00:00.000Z', updatedAt: '2026-11-27T10:00:00.000Z',
    settings: { model: 'mock/text-only' }, systemPrompt: null, messages: [],
  });
  const png = (await upload('sample.png', 'image/png', sample('sample.png'))).data;
  assert.equal((await c.request('send', { conversationId: id, text: 'x', attachments: [png.id] })).error, 'unsupported_attachment');
  assert.ok(await storage.getAttachment(null, png.id), 'still pending');
  const page = await (await fetch(`http://${base}/c/${id}`)).text();
  assert.ok(page.includes('data-modalities="text"'));

  // Only files, no text: accepted; the title comes from the file names.
  const txt = (await upload('notes.txt', 'text/plain', Buffer.from('hello'))).data;
  const ok = await c.request('send', { conversationId: null, text: '', attachments: [txt.id] });
  assert.equal(ok.type, 'accepted');
  assert.equal(ok.title, 'notes.txt');
  await c.next('answer');
  c.close();
});

test('stop: the files go back to pending and are pushed with the text', async () => {
  const wav = (await upload('sample.wav', 'audio/wav', sample('sample.wav'))).data;
  assert.equal(wav.kind, 'audio');
  const c = await client();
  const accepted = await c.request('send', { conversationId: null, text: 'Listen #slow', attachments: [wav.id] });
  await c.request('stop', { conversationId: accepted.conversationId });
  const stopped = await c.next('stopped');
  assert.equal(stopped.text, 'Listen #slow');
  assert.deepEqual(stopped.attachments.map((a) => [a.id, a.name, a.kindText]), [[wav.id, 'sample.wav', 'audio']]);
  assert.ok(await storage.getAttachment(null, wav.id), 'back in pending');
  assert.equal((await storage.getConversation(accepted.conversationId)).messages.length, 0);

  // Sent again from the list: works (the audio part carries the format).
  await c.request('send', { conversationId: accepted.conversationId, text: 'Listen #attachments', attachments: [wav.id] });
  const answer = await c.next('answer');
  assert.ok(answer.html.includes('input_audio: format wav, 2044 bytes'));
  c.close();
});

test('interrupted request: the page lists the files again', async () => {
  const txt = (await upload('draft.txt', 'text/plain', Buffer.from('draft'))).data;
  const id = randomUUID();
  await storage.claimAttachments(id, [txt.id]);
  await storage.saveConversation({
    id, title: 'Crash', createdAt: '2026-11-27T10:00:00.000Z', updatedAt: '2026-11-27T10:00:00.000Z', settings: {}, systemPrompt: null,
    messages: [{ role: 'user', content: 'lost', date: '2026-11-27T10:00:00.000Z', attachments: [{ id: txt.id, name: 'draft.txt', type: 'text/plain', size: 5, kind: 'text' }] }],
  });
  const page = await (await fetch(`http://${base}/c/${id}`, { headers: { 'Accept-Language': 'en' } })).text();
  const initial = /data-initial="([^"]*)"/.exec(page)[1].replaceAll('&quot;', '"');
  assert.deepEqual(JSON.parse(initial).map((a) => [a.id, a.name, a.sizeText]), [[txt.id, 'draft.txt', '5 bytes']]);
  assert.ok(await storage.getAttachment(null, txt.id));
});
