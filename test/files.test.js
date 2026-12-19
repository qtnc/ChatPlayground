// Workspace page (step 26): /files list, upload, open, download, rename,
// delete, attachments saved to the workspace, `workspace` pushes.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { DEFAULT_WORKSPACE as WS } from '../server/workspace.js';
import { encodeFileName } from '../server/routes.js';
import { tempStorage, testConfig } from './helpers.js';

let server;
let wsApi;
let chat;
let base;
const MAX_FILE = 3000;

before(async () => {
  const { storage } = await tempStorage();
  const config = testConfig({
    baseUrl: 'http://127.0.0.1:9/v1/', defaultModel: 'mock/model', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 5, messagesPerPage: 20, conversationsPerPage: 25, titleWords: 3,
    maxAttachmentSize: 5000, maxWorkspaceFileSize: MAX_FILE, maxWorkspaceFiles: 60,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 1000 });
  chat = createChat({ config, storage, jobs, llm, notify: (...args) => wsApi?.publish(...args), notifyAll: (m) => wsApi?.broadcast(m) });
  server = http.createServer(createApp({ config, storage, jobs, chat }));
  wsApi = setupWebSocket(server, { config, storage, jobs, chat });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  wsApi.close();
  server.close();
});

const headers = { 'Accept-Language': 'en' };
const json = { ...headers, Accept: 'application/json' };
const href = (name, action = '') => `${base}/files/${encodeURIComponent(name)}${action ? `/${action}` : ''}`;

async function uploadFile(name, data, type = 'application/octet-stream') {
  const res = await fetch(`${base}/files`, { method: 'POST', headers: { ...json, 'Content-Type': type, 'X-File-Name': encodeURIComponent(name) }, body: data });
  return { status: res.status, data: await res.json() };
}

async function post(url, fields, accept = json) {
  return fetch(url, { method: 'POST', headers: accept, body: new URLSearchParams(fields), redirect: 'manual' });
}

const names = async () => (await chat.workspace.list(WS)).map((f) => f.name);

test('encodeFileName escapes the RFC 5987 delimiters', () => {
  assert.equal(encodeFileName("l'été (1).md"), 'l%27%C3%A9t%C3%A9%20%281%29.md');
});

test('attached files are saved to the workspace, same name replaced', async () => {
  const upload = (name, text) => fetch(`${base}/attachments`, {
    method: 'POST', headers: { ...json, 'Content-Type': 'text/plain', 'X-File-Name': encodeURIComponent(name) }, body: Buffer.from(text),
  }).then((r) => r.json());
  const first = await upload('C:\\docs\\note: 1.txt', 'one');
  assert.equal(first.name, 'note: 1.txt', 'attachment keeps its name');
  assert.deepEqual(first.workspace, { name: 'note_ 1.txt', replaced: false });
  const second = await upload('NOTE_ 1.txt', 'two');
  assert.deepEqual(second.workspace, { name: 'note_ 1.txt', replaced: true }, 'case-insensitive, stored name kept');
  assert.equal((await chat.workspace.readText(WS, 'note_ 1.txt')).text, 'two');
  const big = await upload('big.txt', 'x'.repeat(MAX_FILE + 1));
  assert.ok(big.id, 'the attachment works anyway');
  assert.equal(big.workspace.error, 'too_large');
  assert.match(big.workspace.text, /too large/);
  await chat.workspace.remove(WS, 'note_ 1.txt');
});

test('upload on the files page: created, replaced, limits, cleaned names, push', async () => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers });
  await new Promise((resolve) => ws.once('open', resolve));
  const pushes = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.type === 'workspace') pushes.push(m); });

  const created = await uploadFile('report.bin', Buffer.from([0, 1, 2]));
  assert.equal(created.status, 201);
  assert.deepEqual(created.data, { ok: true, name: 'report.bin', replaced: false, focusId: 'file-report.bin' });
  const replaced = await uploadFile('Report.bin', Buffer.from([3]));
  assert.equal(replaced.status, 200);
  assert.equal(replaced.data.replaced, true);
  const tooLarge = await uploadFile('x.bin', Buffer.alloc(MAX_FILE + 1));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.data.error, 'too_large');
  assert.match(tooLarge.data.text, /too large/);
  const empty = await uploadFile('x.bin', Buffer.alloc(0));
  assert.equal(empty.status, 400);
  assert.equal(empty.data.error, 'empty');
  assert.equal((await uploadFile('../.hidden', Buffer.from('h'))).data.name, 'hidden');

  for (let i = 0; i < 20 && pushes.length < 3; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(pushes.slice(0, 3).map((p) => [p.action, p.name]), [['write', 'report.bin'], ['write', 'report.bin'], ['write', 'hidden']]);
  ws.close();
  await chat.workspace.remove(WS, 'report.bin');
  await chat.workspace.remove(WS, 'hidden');
});

test('a workspace file attached to the next message: a pending copy', async () => {
  await chat.workspace.write(WS, 'report.md', '# Report');
  const res = await post(`${base}/attachments/workspace`, { name: 'REPORT.md' });
  assert.equal(res.status, 201);
  const a = await res.json();
  assert.equal(a.name, 'report.md');
  assert.equal(a.kind, 'text');
  assert.equal(a.size, 8);
  assert.ok(!('workspace' in a));
  // The copy is a pending attachment: sent with a message like an upload.
  await chat.workspace.write(WS, 'report.md', '# Changed later');
  const { conversation } = await chat.send({ conversationId: null, text: 'Summarise', attachments: [a.id] });
  assert.equal(conversation.messages[0].attachments[0].name, 'report.md');

  assert.equal((await post(`${base}/attachments/workspace`, { name: 'missing.md' })).status, 404);
  assert.equal((await post(`${base}/attachments/workspace`, {})).status, 400);
  await chat.workspace.write(WS, 'empty.txt', '');
  assert.deepEqual(await (await post(`${base}/attachments/workspace`, { name: 'empty.txt' })).json(), { error: 'empty' });
  for (const name of await names()) await chat.workspace.remove(WS, name);
});

test('files page: list, usage, options, dialogs, header link, pagination', async () => {
  const empty = await (await fetch(`${base}/files`, { headers })).text();
  assert.match(empty, /<h1 id="files-title">Files<\/h1>/);
  assert.match(empty, /No files yet\./);
  assert.match(empty, /<a class="files-link" href="\/files" aria-current="page">Files<\/a>/);
  assert.equal((empty.match(/aria-current="page"/g) ?? []).length, 1, 'only the Files link is current (not "New conversation")');
  assert.match(empty, /<main id="main" tabindex="-1" data-files-page>/);
  assert.match(empty, /id="file-rename-dialog"/);
  assert.match(empty, /<div id="files-upload" class="files-upload" hidden/);

  await chat.workspace.write(WS, 'notes & ideas.md', '# Notes');
  const page = await (await fetch(`${base}/files`, { headers })).text();
  assert.match(page, /Files: 1 of 60\. Space used: 7 bytes of 100 MB\./);
  assert.match(page, /<a class="file-link" id="file-notes%20%26%20ideas.md" href="\/files\/notes%20%26%20ideas.md">notes &amp; ideas.md<\/a>/);
  assert.match(page, /text, 7 bytes, today/);
  assert.match(page, /<summary>Options for “notes &amp; ideas.md”<\/summary>/);
  assert.match(page, /href="\/files\/notes%20%26%20ideas.md\/download" download="notes &amp; ideas.md">Download</);
  assert.match(page, /href="\/files\/notes%20%26%20ideas.md\/rename\?return=%2Ffiles">Rename</);
  const fr = await (await fetch(`${base}/files`, { headers: { 'Accept-Language': 'fr' } })).text();
  assert.match(fr, /<h1 id="files-title">Fichiers<\/h1>/);
  assert.match(page, /<li><a class="file-attach-link" href="\/\?attach=notes\+%26\+ideas.md">New conversation with this file<\/a><\/li>/);
  const home = await (await fetch(`${base}/`, { headers })).text();
  assert.match(home, /<a class="files-link" href="\/files">Files<\/a>/);
  assert.match(home, /<a class="new-conversation" href="\/" aria-current="page">/);
  assert.ok(!home.includes('data-workspace-file'));
  const attach = await (await fetch(`${base}/?attach=${encodeURIComponent('notes & ideas.md')}`, { headers })).text();
  assert.match(attach, /<div id="attachments" [^>]*data-workspace-file="notes &amp; ideas.md">/);

  for (let i = 0; i < 51; i++) await chat.workspace.write(WS, `f${String(i).padStart(2, '0')}.txt`, 'x');
  const p2 = await (await fetch(`${base}/files?page=2`, { headers })).text();
  assert.match(p2, /Page 2 of 2/);
  assert.match(p2, /Files \(52\)/);
  assert.ok(!p2.includes('f00.txt') && p2.includes('notes &amp; ideas.md'), 'sorted by name, 50 per page');
  for (const name of await names()) await chat.workspace.remove(WS, name);
});

test('open: shown by the browser, safely; download: always a download', async () => {
  const w = chat.workspace;
  await w.write(WS, 'a.md', '# Title <script>');
  await w.write(WS, 'page.html', '<script>alert(1)</script>');
  await w.write(WS, 'main.rs', 'fn main() {}');
  await w.write(WS, 'latin.csv', Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  await w.write(WS, 'p.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await w.write(WS, 'd.pdf', Buffer.from('%PDF-1.4'));
  await w.write(WS, 'blob.bin', Buffer.from([0, 255]));

  const md = await fetch(href('a.md'));
  assert.equal(md.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(md.headers.get('content-disposition'), "inline; filename*=UTF-8''a.md");
  assert.equal(md.headers.get('x-content-type-options'), 'nosniff');
  assert.match(md.headers.get('content-security-policy'), /sandbox/);
  assert.equal(await md.text(), '# Title <script>');
  assert.equal((await fetch(href('page.html'))).headers.get('content-type'), 'text/plain; charset=utf-8', 'HTML shown as its source');
  assert.equal((await fetch(href('main.rs'))).headers.get('content-type'), 'text/plain; charset=utf-8', 'other text');
  assert.equal(await (await fetch(href('latin.csv'))).text(), `caf${String.fromCharCode(0xe9)}`, 'Windows-1252 decoded');
  const png = await fetch(href('p.png'));
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.match(png.headers.get('content-disposition'), /^inline/);
  assert.match(png.headers.get('content-security-policy'), /sandbox/);
  const pdf = await fetch(href('d.pdf'));
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /^inline/);
  assert.equal(pdf.headers.get('content-security-policy'), null, 'the PDF viewer does not work in a sandbox');
  const bin = await fetch(href('blob.bin'));
  assert.equal(bin.headers.get('content-type'), 'application/octet-stream');
  assert.match(bin.headers.get('content-disposition'), /^attachment/);

  const dl = await fetch(href('a.md', 'download'));
  assert.match(dl.headers.get('content-disposition'), /^attachment/);
  assert.match(dl.headers.get('content-security-policy'), /sandbox/);
  assert.equal(await dl.text(), '# Title <script>');
  const pdfDl = await fetch(href('d.pdf', 'download'));
  assert.match(pdfDl.headers.get('content-disposition'), /^attachment/);
  assert.match(pdfDl.headers.get('content-security-policy'), /sandbox/);

  const missing = await fetch(href('nothing.md'), { headers });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /File not found/);
  assert.equal((await fetch(`${base}/files/a%3Ab.md`, { headers })).status, 404, 'invalid name');
  for (const name of await names()) await w.remove(WS, name);
});

test('rename: JSON, errors, pages without JavaScript', async () => {
  const w = chat.workspace;
  await w.write(WS, 'a.md', 'A');
  await w.write(WS, 'b.md', 'B');

  let res = await post(href('a.md', 'rename'), { name: ' c.txt ' });
  assert.deepEqual(await res.json(), { ok: true, name: 'a.md', newName: 'c.txt', focusId: 'file-c.txt' });
  res = await post(href('c.txt', 'rename'), { name: 'B.md' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'exists', text: 'A file named “b.md” already exists.' });
  res = await post(href('c.txt', 'rename'), { name: 'a|b' });
  assert.equal((await res.json()).error, 'invalid_name');
  res = await post(href('c.txt', 'rename'), { name: '' });
  assert.equal((await res.json()).text, 'The name is empty.');
  res = await post(href('nothing.md', 'rename'), { name: 'x.md' });
  assert.equal(res.status, 404);

  const page = await (await fetch(`${href('c.txt', 'rename')}?return=%2Ffiles%3Fpage%3D1`, { headers })).text();
  assert.match(page, /<h1>Rename “c.txt”<\/h1>/);
  assert.match(page, /<input type="hidden" name="return" value="\/files\?page=1">/);
  assert.match(page, /value="c.txt" required/);
  res = await post(href('c.txt', 'rename'), { name: 'b.md', return: '/files?page=1' }, headers);
  assert.equal(res.status, 400);
  const errorPage = await res.text();
  assert.match(errorPage, /aria-invalid="true" aria-describedby="file-rename-error"/);
  assert.match(errorPage, /<p id="file-rename-error" class="field-error">A file named “b.md” already exists.<\/p>/);
  res = await post(href('c.txt', 'rename'), { name: 'd.txt', return: '/files?page=1' }, headers);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/files?page=1');
  res = await post(href('d.txt', 'rename'), { name: 'e.txt', return: '//evil.example' }, headers);
  assert.equal(res.headers.get('location'), '/', 'only local return URLs');
  assert.deepEqual(await names(), ['b.md', 'e.txt']);
  for (const name of await names()) await w.remove(WS, name);
});

test('delete: JSON, confirmation page, redirect, missing file', async () => {
  const w = chat.workspace;
  await w.write(WS, 'a.md', 'A');
  await w.write(WS, 'b.md', 'B');
  let res = await post(href('A.md', 'delete'), {});
  assert.deepEqual(await res.json(), { ok: true, name: 'a.md' });
  res = await post(href('a.md', 'delete'), {});
  assert.equal(res.status, 404);
  const page = await (await fetch(href('b.md', 'delete'), { headers })).text();
  assert.match(page, /<h1>Delete file<\/h1>/);
  assert.match(page, /Delete “b.md”\? This cannot be undone\./);
  assert.match(page, /<input type="hidden" name="return" value="\/files">/);
  res = await post(href('b.md', 'delete'), { return: '/files' }, headers);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/files');
  assert.deepEqual(await names(), []);
  assert.equal((await fetch(href('b.md', 'delete'), { headers })).status, 404);
});

test('open: SVG shown as a sandboxed image', async () => {
  await chat.workspace.write(WS, 'logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const res = await fetch(href('logo.svg'));
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.match(res.headers.get('content-disposition'), /^inline/);
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  await chat.workspace.remove(WS, 'logo.svg');
});
