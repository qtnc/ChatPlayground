// Page layout and routes (step 6).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { tempStorage } from './helpers.js';

let server;
let base;
let existing;
let hostile;

before(async () => {
  const { storage } = await tempStorage();
  existing = {
    id: randomUUID(), title: 'Recipe ideas', createdAt: '2026-11-27T10:00:00.000Z',
    updatedAt: '2026-11-27T10:00:00.000Z', settings: {}, systemPrompt: null, messages: [],
  };
  hostile = { ...existing, id: randomUUID(), title: '<script>alert(1)</script>', updatedAt: '2026-11-27T09:00:00.000Z' };
  await storage.saveConversation(existing);
  await storage.saveConversation(hostile);
  server = createApp({ config: { conversationsPerPage: 25 }, storage }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function get(path, lang = 'en') {
  const res = await fetch(base + path, { headers: { 'Accept-Language': lang } });
  return { status: res.status, body: await res.text() };
}

const count = (text, re) => (text.match(re) ?? []).length;

function checkLandmarks(body) {
  assert.equal(count(body, /<header[\s>]/g), 1, 'one banner');
  assert.equal(count(body, /<main[\s>]/g), 1, 'one main');
  assert.equal(count(body, /<footer[\s>]/g), 0, 'no contentinfo (language menu is in the banner)');
  assert.equal(count(body, /<details class="language-menu">/g), 1, 'language menu');
  assert.ok(body.indexOf('class="language-menu"') < body.indexOf('</header>'), 'language menu in the banner');
  assert.ok(!/<nav[^>]*class="sidebar"[^>]*>[\s\S]*<\/nav>\s*<dialog/.test(body), 'nothing between the sidebar and main');
  // Modal dialogs have their own H1 (the page behind them is inert).
  const withoutDialogs = body.replace(/<dialog[\s\S]*?<\/dialog>/g, '');
  assert.equal(count(withoutDialogs, /<h1[\s>]/g), 1, 'exactly one H1 outside dialogs');
  for (const d of body.match(/<dialog[\s\S]*?<\/dialog>/g) ?? []) {
    assert.equal(count(d, /<h1[\s>]/g), 1, 'one H1 per dialog');
    assert.equal(count(d, /<h2[\s>]/g), 0, 'dialog title is not an H2');
  }
  // One live region for the page; dialogs have their own (the page's is
  // inert while a modal dialog is open).
  assert.equal(count(withoutDialogs, /role="status"/g), 1, 'one live region');
  assert.match(body, /<div id="live-status" class="live-status" role="status"><\/div>/, 'live region empty on load');
  assert.match(body, /<link rel="stylesheet" href="\/styles.css">/);
  assert.match(body, /<script src="\/app.js" defer><\/script>/);
}

test('new conversation page (English)', async () => {
  const { status, body } = await get('/');
  assert.equal(status, 200);
  checkLandmarks(body);
  assert.match(body, /<html lang="en">/);
  assert.match(body, /<title>New conversation – ChatPlayground<\/title>/);
  assert.match(body, /<h1 id="conversation-title">New conversation<\/h1>/);
  assert.match(body, /<a class="skip-link" href="#prompt">Skip to the message box<\/a>/);
  assert.match(body, /<label for="prompt">Your message<\/label>\s*<textarea id="prompt"/);
  assert.match(body, /<nav id="sidebar" class="sidebar" aria-labelledby="sidebar-heading" data-page="1" data-per-page="25">\s*<h2 id="sidebar-heading">Conversations<\/h2>/);
  assert.match(body, /<a class="new-conversation" href="\/" aria-current="page">New conversation<\/a>/);
  assert.match(body, /<button type="button" id="sidebar-toggle" class="sidebar-toggle" aria-controls="sidebar" aria-expanded="true" hidden>Conversation list<\/button>/);
  // Newest first, titles escaped.
  const recipe = body.indexOf('Recipe ideas');
  const esc = body.indexOf('&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.ok(recipe > 0 && esc > recipe, 'list sorted by updatedAt desc');
  assert.ok(!body.includes('<script>alert(1)'), 'title escaped');
});

test('new conversation page (French)', async () => {
  const { body } = await get('/', 'fr');
  checkLandmarks(body);
  assert.match(body, /<html lang="fr">/);
  assert.match(body, /<title>Nouvelle conversation – ChatPlayground<\/title>/);
  assert.match(body, /Aller à la zone de message/);
  assert.match(body, /<label for="prompt">Votre message<\/label>/);
  assert.match(body, />Liste des conversations<\/button>/);
});

test('existing conversation page', async () => {
  const { status, body } = await get(`/c/${existing.id}`);
  assert.equal(status, 200);
  checkLandmarks(body);
  assert.match(body, /<title>Recipe ideas – ChatPlayground<\/title>/);
  assert.match(body, /<h1 id="conversation-title">Recipe ideas<\/h1>/);
  assert.ok(body.includes(`<a class="conversation-link" href="/c/${existing.id}" aria-current="page"><span class="conversation-title">Recipe ideas</span><span class="visually-hidden">, </span><time class="conversation-date" datetime="2026-11-27T10:00:00.000Z">`));
  assert.match(body, /<a class="new-conversation" href="\/">New conversation<\/a>/,'"New conversation" not current');
  assert.ok(body.includes(`<main id="main" tabindex="-1" data-conversation-id="${existing.id}">`));
  assert.ok((await get('/')).body.includes('<main id="main" tabindex="-1" data-conversation-id="">'));
  assert.ok((await get('/nope')).body.includes('<main id="main" tabindex="-1">'), 'no WebSocket on other pages');

  const h = await get(`/c/${hostile.id}`);
  assert.match(h.body, /<title>&lt;script&gt;alert\(1\)&lt;\/script&gt; – ChatPlayground<\/title>/);
});

test('unknown conversation and unknown page give a 404 page', async () => {
  for (const path of [`/c/${randomUUID()}`, '/c/not-a-uuid', '/c/..%2F..%2Fconfig']) {
    const { status, body } = await get(path);
    assert.equal(status, 404, path);
    checkLandmarks(body);
    assert.match(body, /<h1>Conversation not found<\/h1>/, path);
    assert.match(body, /<a class="skip-link" href="#main">Skip to content<\/a>/);
    assert.ok(!body.includes('id="prompt"'));
  }
  const { status, body } = await get('/nothing/here', 'fr');
  assert.equal(status, 404);
  assert.match(body, /<h1>Page introuvable<\/h1>/);
  assert.match(body, /<title>Page introuvable – ChatPlayground<\/title>/);
});

test('static files are served', async () => {
  for (const [path, type] of [['/app.js', /javascript/], ['/styles.css', /text\/css/]]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), type);
  }
});

test('static files are revalidated on every load (no stale app.js)', async () => {
  for (const file of ['/app.js', '/styles.css']) {
    const res = await fetch(base + file);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.ok(res.headers.get('etag'));
  }
});
