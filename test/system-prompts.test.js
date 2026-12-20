// System prompts (step 14): validation, snapshot and "modified" detection,
// seeding, suggested reply buttons, pages / fragments / CRUD routes, choice
// per conversation and for new conversations, and what is sent upstream
// (checked in the mock's log).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import {
  parseSystemPromptForm, isModified, snapshotOf, EXAMPLE_SYSTEM_PROMPTS, MAX_NAME_LENGTH,
} from '../server/system-prompts.js';
import { renderMarkdown, parseSuggestedReplies } from '../server/markdown.js';
import { renderMessage } from '../server/views/messages.js';
import { systemPromptArea } from '../server/views/system-prompts.js';
import { createI18n } from '../server/i18n.js';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { createModels } from '../server/models.js';
import { tempStorage, testConfig } from './helpers.js';

const i18n = createI18n();
const ctxFor = (locale) => ({ locale, formatLocale: locale, t: (key, params) => i18n.t(locale, key, params) });
const en = ctxFor('en');
const fr = ctxFor('fr');
const CRLF = String.fromCharCode(13, 10);

// ---- Validation, snapshot, modified

test('form validation: required, lengths, unique names, CRLF normalised', () => {
  const existing = [{ id: 'a', name: 'Translator' }];
  assert.deepEqual(parseSystemPromptForm({ name: '  My   prompt ', content: `Line 1${CRLF}Line 2` }, existing),
    { value: { name: 'My prompt', content: 'Line 1\nLine 2' }, errors: {}, values: { name: '  My   prompt ', content: 'Line 1\nLine 2' } });
  assert.deepEqual(parseSystemPromptForm({ name: '', content: ' ' }).errors, { name: 'name_empty', content: 'content_empty' });
  assert.deepEqual(parseSystemPromptForm({ name: 'x'.repeat(MAX_NAME_LENGTH + 1), content: 'c' }).errors, { name: 'name_too_long' });
  assert.deepEqual(parseSystemPromptForm({ name: 'translator', content: 'c' }, existing).errors, { name: 'name_taken' }, 'case-insensitive');
  assert.deepEqual(parseSystemPromptForm({ name: 'Translator', content: 'c' }, existing, 'a').errors, {}, 'its own name');
  assert.deepEqual(parseSystemPromptForm(undefined).errors, { name: 'name_empty', content: 'content_empty' });
});

test('snapshot and modified detection', () => {
  const original = { id: 'a', name: 'P', content: 'old', createdAt: '2026-01-01', updatedAt: '2026-01-01T00:00:00.000Z' };
  const snap = snapshotOf(original);
  assert.deepEqual(snap, { id: 'a', name: 'P', content: 'old', updatedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(isModified(snap, original), false);
  assert.equal(isModified(snap, { ...original, content: 'new', updatedAt: '2026-02-01T00:00:00.000Z' }), true);
  assert.equal(isModified(snap, { ...original, name: 'Q', updatedAt: '2026-02-01T00:00:00.000Z' }), true);
  assert.equal(isModified(snap, { ...original, updatedAt: '2026-02-01T00:00:00.000Z' }), false, 'saved without change');
  assert.equal(isModified(snap, null), false, 'deleted original: the copy is kept');
  assert.equal(isModified(null, original), false);
});

test('storage: example prompts seeded only once', async () => {
  const { storage } = await tempStorage();
  assert.equal(await storage.seedSystemPrompts(EXAMPLE_SYSTEM_PROMPTS), true);
  const list = await storage.listSystemPrompts();
  assert.equal(list.length, 1);
  assert.ok(list[0].content.includes('```buttons'));
  await storage.deleteSystemPrompt(list[0].id);
  assert.equal(await storage.seedSystemPrompts(EXAMPLE_SYSTEM_PROMPTS), false, 'not again once the file exists');
  assert.deepEqual(await storage.listSystemPrompts(), []);
});

// ---- Suggested replies

const REPLIES = { idPrefix: 'message-3-replies', groupLabel: 'Suggested replies', sendsText: (t) => ` – sends “${t}”` };

test('suggested replies: parsing', () => {
  assert.deepEqual(parseSuggestedReplies('Yes\n\n  No  \nMore | Tell me more\nLabel only |\n| text only\n'), [
    { label: 'Yes', text: 'Yes' }, { label: 'No', text: 'No' }, { label: 'More', text: 'Tell me more' },
    { label: 'Label only', text: 'Label only' }, { label: 'text only', text: 'text only' },
  ]);
  assert.equal(parseSuggestedReplies(Array.from({ length: 30 }, (_, i) => `R${i}`).join('\n')).length, 20);
});

test('suggested replies: buttons only when asked (assistant), escaped, code kept for no-JS', () => {
  const md = 'Choose:\n\n```buttons\nYes\nMore | Say <more> "please"\n```\n';
  const out = renderMarkdown(md, { replies: REPLIES });
  assert.ok(out.includes('<p id="message-3-replies-1" class="suggested-replies-label">Suggested replies</p>\n<div class="suggested-replies" role="group" aria-labelledby="message-3-replies-1">'));
  assert.ok(out.includes('<button type="button" class="suggested-reply" data-send="Yes">Yes</button>'));
  assert.ok(out.includes('<button type="button" class="suggested-reply" data-send="Say &lt;more&gt; &quot;please&quot;">More<span class="suggested-reply-text"> – sends “Say &lt;more&gt; &quot;please&quot;”</span></button>'),
    'the sent text is part of the accessible name');
  assert.ok(out.includes('<div class="suggested-replies-source"><pre><code class="language-buttons">'), 'code block for pages without JavaScript');
  const two = renderMarkdown(`${md}\n${md}`, { replies: REPLIES });
  assert.ok(two.includes('id="message-3-replies-2"'), 'unique ids per block');

  assert.ok(!renderMarkdown(md).includes('<button'), 'not asked: plain code block');
  assert.ok(!renderMarkdown('```buttons\n\n```\n', { replies: REPLIES }).includes('<button'), 'empty block stays code');
  assert.ok(!renderMarkdown('```js\nYes\n```\n', { replies: REPLIES }).includes('<button'), 'other languages unchanged');

  const assistant = String(renderMessage(fr, { role: 'assistant', raw: { content: md }, date: null }, 4));
  assert.ok(assistant.includes('id="message-4-replies-1" class="suggested-replies-label">Réponses suggérées</p>'));
  assert.ok(assistant.includes(' – envoie « Say &lt;more&gt; &quot;please&quot; »'));
  const user = String(renderMessage(en, { role: 'user', content: md, date: null }, 5));
  assert.ok(!user.includes('<button type="button" class="suggested-reply"'), 'user messages: plain code block');
});

test('area: line naming the prompt, notice with a real form', () => {
  const none = String(systemPromptArea(en, { name: null, href: '/system-prompt?return=%2F' }));
  assert.equal(none, '<div id="system-prompt-area">\n<p class="system-prompt-line"><a id="system-prompt-link" role="button" href="/system-prompt?return=%2F">System prompt: <span id="current-system-prompt">none</span></a></p>\n</div>');
  const modified = String(systemPromptArea(fr, { name: 'Trad', href: '/x', modified: true, applyAction: '/c/1/system-prompt/apply', returnUrl: '/c/1' }));
  assert.ok(modified.includes('<form id="system-prompt-notice" class="system-prompt-notice" method="post" action="/c/1/system-prompt/apply">'));
  assert.ok(modified.includes('<p class="notice">Le prompt système « Trad » a été modifié depuis sa copie dans cette conversation.</p>'));
  assert.ok(modified.includes('<button type="submit">Appliquer la nouvelle version</button>'));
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

/** Last request body received by the mock (verbose log). */
function lastUpstreamBody() {
  for (let i = logged.length - 1; i >= 0; i--) if (logged[i].startsWith('{')) return JSON.parse(logged[i]);
  return null;
}

async function connect(conversationId) {
  const ws = new WebSocket(`ws://${base}/ws`);
  await new Promise((resolve) => ws.once('open', resolve));
  const messages = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    messages.push(m);
    for (const w of [...waiters]) if (w.match(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const next = (match) => {
    const found = messages.find(match);
    if (found) { messages.splice(messages.indexOf(found), 1); return Promise.resolve(found); }
    return new Promise((resolve) => waiters.push({ match: (m) => { if (!match(m)) return false; messages.splice(messages.indexOf(m), 1); return true; }, resolve }));
  };
  ws.send(JSON.stringify({ type: 'hello', id: 1, conversationId }));
  await next((m) => m.id === 1);
  return { ws, next };
}

async function sendAndWait(conversationId, text) {
  const { ws, next } = await connect(conversationId);
  ws.send(JSON.stringify({ type: 'send', id: 2, conversationId, text }));
  const accepted = await next((m) => m.id === 2);
  const end = await next((m) => m.type === 'answer' || m.type === 'error');
  ws.close();
  return { accepted, end };
}

async function createPrompt(name, content) {
  const r = await request('POST', '/system-prompts/new', { body: { name, content }, json: true });
  assert.equal(r.status, 200, r.body);
  return r.data.id;
}

test('create / edit / delete: JSON for the dialog, pages and redirects without JavaScript', async () => {
  // Page and fragment of the form.
  const page = await request('GET', '/system-prompts/new?return=%2Fsystem-prompt');
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>System prompts – ChatPlayground<\/title>/);
  assert.ok(page.body.includes('<h1 id="system-prompt-form-heading">New system prompt</h1>'));
  assert.ok(page.body.includes('<a href="/system-prompt">Cancel</a>'));
  const fragment = await request('GET', '/system-prompts/new?fragment=1');
  assert.ok(fragment.body.startsWith('<h2 id="system-prompt-form-heading" tabindex="-1">New system prompt</h2>'));
  assert.ok(fragment.body.includes('<button type="button" class="dialog-back">Cancel</button>'));
  // File field (JavaScript only: hidden by CSS without the "js" class), never submitted (no name).
  assert.match(fragment.body, /<div class="field sp-file">\s*<label for="sp-file">Load the content from a text file<\/label>\s*<input type="file" id="sp-file" aria-describedby="sp-file-help sp-file-error" data-max-length="\d+" data-max-text="[^"]+">/);
  assert.match(fragment.body, /<p id="sp-file-error" class="field-error" role="alert" hidden><\/p>/);

  const id = await createPrompt('Pirate', 'Talk like a pirate.');
  const bad = await request('POST', '/system-prompts/new', { body: { name: 'pirate', content: '' }, json: true });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.data.fields, ['name', 'content']);
  assert.ok(bad.data.html.includes('aria-describedby="sp-name-error" aria-invalid="true"'));
  assert.ok(bad.data.html.includes('<p id="sp-name-error" class="field-error">Another system prompt already has this name.</p>'));
  assert.ok(bad.data.html.includes('aria-describedby="sp-content-error sp-content-help" aria-invalid="true"'));

  const edit = await request('GET', `/system-prompts/${id}/edit?fragment=1`, { lang: 'fr' });
  assert.ok(edit.body.includes('Modifier « Pirate »'));
  assert.ok(edit.body.includes('>\nTalk like a pirate.</textarea>'));
  const saved = await request('POST', `/system-prompts/${id}/edit`, { body: { name: 'Pirate', content: 'Arr!', return: '/system-prompt' } });
  assert.equal(saved.status, 303);
  assert.equal(saved.location, '/system-prompt');
  assert.equal((await storage.getSystemPrompt(id)).content, 'Arr!');
  const invalidPage = await request('POST', `/system-prompts/${id}/edit`, { body: { name: '', content: 'x' } });
  assert.equal(invalidPage.status, 400);
  assert.ok(invalidPage.body.includes('error-summary'));

  const confirm = await request('GET', `/system-prompts/${id}/delete?fragment=1`);
  assert.ok(confirm.body.includes('Delete the system prompt “Pirate”? Conversations using it keep their copy.'));
  assert.ok(confirm.body.includes('<button type="button" class="dialog-back">Cancel</button>'));
  const deleted = await request('POST', `/system-prompts/${id}/delete`, { json: true });
  assert.deepEqual(deleted.data, { ok: true, id, name: 'Pirate' });
  assert.equal(await storage.getSystemPrompt(id), null);
  assert.equal((await request('GET', `/system-prompts/${id}/edit`)).status, 404);
  assert.equal((await request('POST', `/system-prompts/${id}/delete`, { json: true })).status, 404);
  assert.equal((await request('GET', '/system-prompts/not-an-id/delete')).status, 404);
});

test('new conversation: chosen prompt copied in and sent upstream; list and line', async () => {
  const id = await createPrompt('Haiku poet', 'Answer in haiku.');
  const home = await request('GET', '/');
  assert.ok(home.body.includes('<a id="system-prompt-link" role="button" href="/system-prompt?return=%2F">System prompt: <span id="current-system-prompt">'));
  assert.match(home.body, /<dialog id="system-prompt-dialog" class="model-dialog system-prompt-dialog" aria-labelledby="system-prompt-dialog-heading">\s*<h1 id="system-prompt-dialog-heading">System prompts<\/h1>\s*<p id="system-prompt-status" role="status"><\/p>/);

  const chosen = await request('POST', '/system-prompt', { body: { systemPrompt: id }, json: true });
  assert.deepEqual(chosen.data, { ok: true, id, name: 'Haiku poet' });
  assert.equal((await storage.getLastSettings()).systemPromptId, id);
  const line = await request('GET', '/system-prompt?fragment=line&return=%2F');
  assert.ok(line.body.includes('<span id="current-system-prompt">Haiku poet</span>'));
  const list = await request('GET', '/system-prompt?fragment=1&return=%2F');
  assert.ok(list.body.includes(`<h2><button type="submit" name="systemPrompt" value="${id}" class="choice-select">Haiku poet</button> <span class="item-current">(current)</span></h2>`));
  assert.ok(list.body.includes('<h2><button type="submit" name="systemPrompt" value="none" class="choice-select">No system prompt</button></h2>'));
  assert.ok(list.body.includes(`<a class="system-prompt-edit" href="/system-prompts/${id}/edit?return=${encodeURIComponent('/system-prompt?return=%2F')}">Edit<span class="visually-hidden"> “Haiku poet”</span></a>`));
  assert.ok(list.body.includes('<summary>Content of “Haiku poet”</summary>\n<div class="system-prompt-text">Answer in haiku.</div>'));

  const { accepted, end } = await sendAndWait(null, 'Hello');
  assert.equal(end.type, 'answer');
  const sent = lastUpstreamBody();
  assert.deepEqual(sent.messages[0], { role: 'system', content: 'Answer in haiku.' });
  const created = await storage.getConversation(accepted.conversationId);
  assert.equal(created.systemPrompt.id, id);
  assert.equal(created.systemPrompt.content, 'Answer in haiku.');
  assert.equal(created.settings.systemPromptId, undefined, 'only the copy is stored in the conversation');
  assert.equal(created.messages[1].systemPromptName, 'Haiku poet');
  assert.ok(end.html.includes('System prompt: Haiku poet'));

  // Without JavaScript: the choice page, then a redirect.
  const pageNone = await request('POST', '/system-prompt', { body: { systemPrompt: 'none', return: '/' } });
  assert.equal(pageNone.status, 303);
  assert.equal((await storage.getLastSettings()).systemPromptId, null);
  const unknown = await request('POST', '/system-prompt', { body: { systemPrompt: randomUUID() }, json: true });
  assert.deepEqual([unknown.status, unknown.data.error], [400, 'unknown_prompt']);
  const choicePage = await request('GET', `/c/${created.id}/system-prompt?return=${encodeURIComponent(`/c/${created.id}`)}`);
  assert.ok(choicePage.body.includes('<h1>System prompts</h1>\n<p>System prompt: <strong>Haiku poet</strong></p>'));
  assert.ok(choicePage.body.includes(`<form id="system-prompt-list-form" class="choice-list" method="post" action="/c/${created.id}/system-prompt">`));
});

test('conversation: edited original shows the notice, apply updates the copy, choice from the next turn', async () => {
  const id = await createPrompt('Formal', 'Be formal.');
  await request('POST', '/system-prompt', { body: { systemPrompt: id }, json: true });
  const { accepted } = await sendAndWait(null, 'First');
  const cid = accepted.conversationId;
  let page = await request('GET', `/c/${cid}`);
  assert.ok(page.body.includes('<span id="current-system-prompt">Formal</span>'));
  assert.ok(!page.body.includes('system-prompt-notice'));

  await new Promise((resolve) => setTimeout(resolve, 5)); // a later updatedAt
  await request('POST', `/system-prompts/${id}/edit`, { body: { name: 'Formal', content: 'Be very formal.' }, json: true });
  page = await request('GET', `/c/${cid}`);
  assert.ok(page.body.includes(`<form id="system-prompt-notice" class="system-prompt-notice" method="post" action="/c/${cid}/system-prompt/apply">`));
  assert.ok(page.body.includes('The system prompt “Formal” has been modified since it was copied into this conversation.'));
  // The copy is still sent until the new version is applied.
  await sendAndWait(cid, 'Second');
  assert.equal(lastUpstreamBody().messages[0].content, 'Be formal.');

  const { ws, next } = await connect(cid);
  const applied = await request('POST', `/c/${cid}/system-prompt/apply`, { json: true });
  assert.deepEqual(applied.data, { ok: true, id, name: 'Formal' });
  assert.deepEqual(await next((m) => m.type === 'systemPrompt'), { type: 'systemPrompt', conversationId: cid }, 'other tabs notified');
  assert.equal((await storage.getConversation(cid)).systemPrompt.content, 'Be very formal.');
  const line = await request('GET', `/c/${cid}/system-prompt?fragment=line&return=${encodeURIComponent(`/c/${cid}`)}`);
  assert.ok(!line.body.includes('system-prompt-notice'), 'notice gone');
  await sendAndWait(cid, 'Third');
  assert.equal(lastUpstreamBody().messages[0].content, 'Be very formal.');

  // None from the next turn; previous answers keep the name in effect then.
  const none = await request('POST', `/c/${cid}/system-prompt`, { body: { systemPrompt: 'none' }, json: true });
  assert.deepEqual(none.data, { ok: true, id: null, name: null });
  await next((m) => m.type === 'systemPrompt');
  ws.close();
  await sendAndWait(cid, 'Fourth');
  assert.equal(lastUpstreamBody().messages.some((m) => m.role === 'system'), false);
  const stored = await storage.getConversation(cid);
  assert.equal(stored.systemPrompt, null);
  assert.equal(stored.messages.at(-3).systemPromptName, 'Formal');
  assert.equal(stored.messages.at(-1).systemPromptName, null);

  // A deleted original: the conversation keeps its copy, no notice.
  await request('POST', `/c/${cid}/system-prompt`, { body: { systemPrompt: id }, json: true });
  await request('POST', `/system-prompts/${id}/delete`, { json: true });
  page = await request('GET', `/c/${cid}`);
  assert.ok(page.body.includes('<span id="current-system-prompt">Formal</span>'));
  assert.ok(!page.body.includes('system-prompt-notice'));
  const gone = await request('POST', `/c/${cid}/system-prompt/apply`, { json: true });
  assert.deepEqual([gone.status, gone.data.error], [400, 'unknown_prompt']);
  assert.equal((await request('POST', `/c/${randomUUID()}/system-prompt`, { body: { systemPrompt: 'none' }, json: true })).status, 404);
  assert.equal((await request('GET', `/c/${randomUUID()}/system-prompt`)).status, 404);
});

test('mock #buttons: the answer renders suggested replies', async () => {
  const { end } = await sendAndWait(null, 'Options please #buttons');
  assert.equal(end.type, 'answer');
  assert.ok(end.html.includes('role="group" aria-labelledby="message-1-replies-1"'));
  assert.ok(end.html.includes('<button type="button" class="suggested-reply" data-send="Please explain this in more detail.">More details<span class="suggested-reply-text"> – sends “Please explain this in more detail.”</span></button>'));
});
