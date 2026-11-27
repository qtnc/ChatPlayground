// Pagination component and paginated pages (step 10).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { createI18n } from '../server/i18n.js';
import { renderPagination, buildUrl } from '../server/views/pagination.js';
import { paginate } from '../server/pagination.js';
import { tempStorage } from './helpers.js';

const i18n = createI18n();
const en = { locale: 'en', t: (key, params) => i18n.t('en', key, params) };
const hrefFor = (n) => `/x?page=${n}`;

test('buildUrl omits null parameters and encodes values', () => {
  assert.equal(buildUrl('/c/1', { page: 2, cpage: null }), '/c/1?page=2');
  assert.equal(buildUrl('/', { cpage: undefined }), '/');
  assert.equal(buildUrl('/', { a: 'x y&z' }), '/?a=x+y%26z');
});

test('pagination component: nothing for a single page', () => {
  assert.equal(renderPagination(en, paginate(0, 1, 20), { label: 'L', hrefFor }), '');
  assert.equal(renderPagination(en, paginate(20, 1, 20), { label: 'L', hrefFor }), '');
});

test('pagination component: links, current page as plain text', () => {
  const first = String(renderPagination(en, paginate(50, 1, 20), { label: 'Message pages', hrefFor }));
  assert.match(first, /^<nav class="pagination" aria-label="Message pages">/);
  assert.match(first, /<p class="pagination-status">Page 1 of 3<\/p>/);
  assert.match(first, /<li><span class="pagination-current">First page<\/span><\/li>/);
  assert.match(first, /<li><span class="pagination-current">Previous page<\/span><\/li>/);
  assert.match(first, /<li><a href="\/x\?page=2">Next page<\/a><\/li>/);
  assert.match(first, /<li><a href="\/x\?page=3">Last page<\/a><\/li>/);

  const middle = String(renderPagination(en, paginate(50, 2, 20), { label: 'L', hrefFor, className: 'extra' }));
  assert.match(middle, /<nav class="pagination extra"/);
  assert.match(middle, /Page 2 of 3/);
  assert.equal((middle.match(/<a href/g) ?? []).length, 4);
  assert.match(middle, /<a href="\/x\?page=1">First page<\/a>/);
  assert.match(middle, /<a href="\/x\?page=1">Previous page<\/a>/);

  const last = String(renderPagination(en, paginate(50, 3, 20), { label: 'L', hrefFor }));
  assert.match(last, /<a href="\/x\?page=2">Previous page<\/a>/);
  assert.match(last, /<span class="pagination-current">Next page<\/span>/);
  assert.match(last, /<span class="pagination-current">Last page<\/span>/);
});

// --- Pages with small page sizes: 3 messages per page, 2 conversations per page.

let server;
let base;
let big;
const convs = [];

before(async () => {
  const { storage } = await tempStorage();
  for (let i = 0; i < 5; i++) {
    const date = `2026-11-2${i}T10:00:00.000Z`;
    const c = {
      id: randomUUID(), title: `Conv ${i}`, createdAt: date, updatedAt: date, settings: {}, systemPrompt: null,
      messages: i === 4
        // 8 messages ending with an assistant one: pages of 3 -> 3 pages.
        ? Array.from({ length: 8 }, (_, k) => (k % 2
          ? { role: 'assistant', date, raw: { role: 'assistant', content: `answer ${k}` } }
          : { role: 'user', date, content: `question ${k}` }))
        : [],
    };
    await storage.saveConversation(c);
    convs.push(c);
  }
  big = convs[4]; // newest: first in the list
  server = createApp({ config: { messagesPerPage: 3, conversationsPerPage: 2 }, storage }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function get(path) {
  const res = await fetch(base + path, { headers: { 'Accept-Language': 'en' } });
  return { status: res.status, body: await res.text() };
}

const messageIds = (body) => [...body.matchAll(/<div class="message [^"]*" id="message-(\d+)"/g)].map((m) => Number(m[1]));

test('messages: opens on the last page, ?page=N shows another page', async () => {
  const last = await get(`/c/${big.id}`);
  assert.deepEqual(messageIds(last.body), [6, 7]);
  assert.match(last.body, /<div id="pagination-top"><nav class="pagination message-pagination" aria-label="Message pages, top">/);
  assert.match(last.body, /<div id="pagination-bottom"><nav class="pagination message-pagination" aria-label="Message pages, bottom">/);
  assert.match(last.body, /Page 3 of 3/);
  assert.ok(last.body.includes(`<a href="/c/${big.id}?page=2">Previous page</a>`));
  assert.match(last.body, /data-page="3" data-page-count="3" data-per-page="3" data-message-count="8"/);

  const first = await get(`/c/${big.id}?page=1`);
  assert.deepEqual(messageIds(first.body), [0, 1, 2]);
  assert.match(first.body, /Page 1 of 3/);

  // Invalid page -> last; out of range -> clamped.
  assert.deepEqual(messageIds((await get(`/c/${big.id}?page=abc`)).body), [6, 7]);
  assert.deepEqual(messageIds((await get(`/c/${big.id}?page=99`)).body), [6, 7]);
  assert.deepEqual(messageIds((await get(`/c/${big.id}?page=0`)).body), [0, 1, 2]);
});

test('messages: no pagination with a single page', async () => {
  const { body } = await get(`/c/${convs[0].id}?cpage=3`);
  assert.match(body, /<div id="pagination-top"><\/div>/);
  assert.match(body, /<div id="pagination-bottom"><\/div>/);
  assert.doesNotMatch(body, /message-pagination/);
  assert.doesNotMatch((await get('/')).body, /message-pagination/);
});

test('conversations: sorted newest first, paginated with ?cpage=N', async () => {
  const titles = (body) => [...body.matchAll(/<a class="conversation-link" href="[^"]*"(?: aria-current="page")?><span class="conversation-title">(Conv \d)<\/span>/g)].map((m) => m[1]);
  const p1 = await get('/');
  assert.deepEqual(titles(p1.body), ['Conv 4', 'Conv 3']);
  assert.match(p1.body, /<nav class="pagination conversation-pagination" aria-label="Conversation list pages">/);
  assert.match(p1.body, /Page 1 of 3/);
  assert.match(p1.body, /<a href="\/\?cpage=2">Next page<\/a>/);

  const p2 = await get('/?cpage=2');
  assert.deepEqual(titles(p2.body), ['Conv 2', 'Conv 1']);
  // Links keep the list page; the first list page has no parameter.
  assert.ok(p2.body.includes(`<a class="conversation-link" href="/c/${convs[2].id}?cpage=2"><span class="conversation-title">Conv 2</span>`));
  assert.ok(p2.body.includes('<a class="new-conversation" href="/?cpage=2" aria-current="page">New conversation</a>'));
  assert.match(p2.body, /<a href="\/">Previous page<\/a>/);

  const p3 = await get('/?cpage=3');
  assert.deepEqual(titles(p3.body), ['Conv 0']);

  // On a conversation page: list page links stay on it and keep ?page.
  const c = await get(`/c/${big.id}?page=1&cpage=2`);
  assert.ok(c.body.includes(`<a href="/c/${big.id}?page=1&amp;cpage=3">Next page</a>`), 'list link keeps page');
  assert.ok(c.body.includes(`<a href="/c/${big.id}?page=2&amp;cpage=2">Next page</a>`), 'message link keeps cpage');
});
