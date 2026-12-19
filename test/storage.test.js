import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createStorage, StorageError, isValidId } from '../server/storage/index.js';
import { paginate } from '../server/pagination.js';

async function tempStorage() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpg-store-'));
  const storage = createStorage({ dataDir });
  await storage.init();
  return { storage, dataDir };
}

function conversation(updatedAt, title = `Conv ${updatedAt}`) {
  return {
    id: randomUUID(), title, createdAt: updatedAt, updatedAt, settings: {}, systemPrompt: null,
    messages: [{ role: 'user', content: 'Hello é ✓', date: updatedAt }],
  };
}

test('paginate', () => {
  assert.deepEqual(paginate(0, undefined, 20), { page: 1, pageCount: 1, perPage: 20, total: 0, start: 0, end: 0 });
  assert.equal(paginate(45, undefined, 20, 'last').page, 3);
  assert.equal(paginate(45, undefined, 20).page, 1);
  assert.deepEqual(paginate(45, '3', 20), { page: 3, pageCount: 3, perPage: 20, total: 45, start: 40, end: 45 });
  assert.equal(paginate(45, 99, 20).page, 3, 'clamped high');
  assert.equal(paginate(45, -2, 20).page, 1, 'clamped low');
  assert.equal(paginate(45, 'abc', 20, 'last').page, 3, 'invalid -> default');
  assert.equal(paginate(45, '2abc', 20).page, 1, 'partially numeric is invalid');
  assert.equal(paginate(40, undefined, 20, 'last').pageCount, 2, 'exact multiple');
});

test('conversation create, read, update, delete', async () => {
  const { storage, dataDir } = await tempStorage();
  const c = conversation('2026-11-27T10:00:00.000Z');
  await storage.saveConversation(c);
  assert.deepEqual(await storage.getConversation(c.id), c, 'round trip keeps UTF-8 text');
  assert.ok(fs.existsSync(path.join(dataDir, 'conversations', `${c.id}.json`)));

  c.title = 'Renamed';
  c.messages.push({ role: 'assistant', raw: { role: 'assistant', content: 'Hi' }, date: c.updatedAt });
  await storage.saveConversation(c);
  assert.equal((await storage.getConversation(c.id)).messages.length, 2);
  assert.equal((await storage.listConversations({ page: 1, perPage: 10 })).items[0].title, 'Renamed');

  assert.equal(await storage.deleteConversation(c.id), true);
  assert.equal(await storage.deleteConversation(c.id), false);
  assert.equal(await storage.getConversation(c.id), null);
  assert.equal((await storage.listConversations({ page: 1, perPage: 10 })).total, 0);
});

test('invalid ids cannot reach the file system', async () => {
  const { storage } = await tempStorage();
  assert.equal(await storage.getConversation('../../config'), null);
  assert.equal(await storage.deleteConversation('..\\x'), false);
  await assert.rejects(storage.saveConversation({ ...conversation('2026-01-01'), id: '../evil' }), StorageError);
  await assert.rejects(storage.saveConversation({ id: randomUUID(), title: 1, messages: [] }), StorageError);
  assert.equal(isValidId(randomUUID()), true);
  assert.equal(isValidId('abc'), false);
});

test('sorted pagination by last message date, newest first', async () => {
  const { storage } = await tempStorage();
  const dates = ['2026-01-03', '2026-01-01', '2026-01-05', '2026-01-02', '2026-01-04'].map((d) => `${d}T00:00:00.000Z`);
  for (const d of dates) await storage.saveConversation(conversation(d));
  const p1 = await storage.listConversations({ page: 1, perPage: 2 });
  assert.equal(p1.pageCount, 3);
  assert.deepEqual(p1.items.map((i) => i.updatedAt.slice(0, 10)), ['2026-01-05', '2026-01-04']);
  const p3 = await storage.listConversations({ page: 3, perPage: 2 });
  assert.deepEqual(p3.items.map((i) => i.updatedAt.slice(0, 10)), ['2026-01-01']);
  assert.deepEqual(Object.keys(p3.items[0]).sort(), ['createdAt', 'id', 'title', 'updatedAt'], 'summaries only');
});

test('index is rebuilt after a restart; unreadable files are skipped', async () => {
  const { storage, dataDir } = await tempStorage();
  const a = conversation('2026-02-01T00:00:00.000Z', 'A');
  const b = conversation('2026-02-02T00:00:00.000Z', 'B');
  await storage.saveConversation(a);
  await storage.saveConversation(b);
  fs.writeFileSync(path.join(dataDir, 'conversations', `${randomUUID()}.json`), '{broken');
  fs.writeFileSync(path.join(dataDir, 'conversations', 'not-a-uuid.json'), '{}');

  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(m);
  try {
    const restarted = createStorage({ dataDir });
    await restarted.init();
    const list = await restarted.listConversations({ page: 1, perPage: 10 });
    assert.deepEqual(list.items.map((i) => i.title), ['B', 'A']);
    assert.equal(warnings.length, 1, 'broken file reported once');
  } finally {
    console.warn = warn;
  }
});

test('concurrent saves of the same conversation do not corrupt the file', async () => {
  const { storage } = await tempStorage();
  const c = conversation('2026-03-01T00:00:00.000Z');
  await Promise.all(Array.from({ length: 20 }, (_, i) => storage.saveConversation({ ...c, title: `T${i}` })));
  const stored = await storage.getConversation(c.id);
  assert.equal(stored.title, 'T19', 'last write wins');
  const tmpLeft = fs.readdirSync(storage.conversationsDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(tmpLeft, []);
});

test('system prompts CRUD', async () => {
  const { storage } = await tempStorage();
  assert.deepEqual(await storage.listSystemPrompts(), []);
  const b = await storage.saveSystemPrompt({ name: ' Translator ', content: 'Translate.' });
  const a = await storage.saveSystemPrompt({ name: 'assistant', content: 'Be concise.' });
  assert.equal(b.name, 'Translator', 'trimmed');
  assert.ok(isValidId(b.id));
  assert.deepEqual((await storage.listSystemPrompts()).map((p) => p.name), ['assistant', 'Translator'], 'sorted by name, case-insensitive');

  await new Promise((r) => setTimeout(r, 5));
  const updated = await storage.saveSystemPrompt({ id: b.id, name: 'Translator', content: 'Translate to French.' });
  assert.equal(updated.createdAt, b.createdAt);
  assert.ok(updated.updatedAt > b.updatedAt, 'updatedAt changes on edit');
  assert.equal((await storage.getSystemPrompt(b.id)).content, 'Translate to French.');

  await assert.rejects(storage.saveSystemPrompt({ name: '  ', content: 'x' }), StorageError);
  await assert.rejects(storage.saveSystemPrompt({ id: randomUUID(), name: 'x', content: 'x' }), /Unknown/);

  assert.equal(await storage.deleteSystemPrompt(a.id), true);
  assert.equal(await storage.deleteSystemPrompt(a.id), false);
  assert.deepEqual((await storage.listSystemPrompts()).map((p) => p.name), ['Translator']);
});

test('concurrent system prompt creations are all kept', async () => {
  const { storage } = await tempStorage();
  await Promise.all(Array.from({ length: 10 }, (_, i) => storage.saveSystemPrompt({ name: `P${i}`, content: '' })));
  assert.equal((await storage.listSystemPrompts()).length, 10);
});

test('last settings and models cache', async () => {
  const { storage, dataDir } = await tempStorage();
  assert.equal(await storage.getLastSettings(), null);
  await storage.saveLastSettings({ model: 'm', temperature: 0.5 });
  assert.deepEqual(await storage.getLastSettings(), { model: 'm', temperature: 0.5 });

  assert.equal(await storage.getModelsCache('Provider 1'), null);
  await storage.saveModelsCache('Provider 1', { fetchedAt: '2026-11-27T00:00:00.000Z', raw: { data: [] } });
  const restarted = createStorage({ dataDir });
  await restarted.init();
  assert.equal((await restarted.getModelsCache('Provider 1')).fetchedAt, '2026-11-27T00:00:00.000Z', 'survives restart');
  assert.equal(await restarted.getModelsCache('Provider-1'), null, 'one cache per provider, even with similar names');
});
