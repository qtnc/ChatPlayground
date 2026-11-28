// Flat JSON file storage (see storage/index.js for the interface).
//
// <dataDir>/conversations/<uuid>.json   one file per conversation
// <dataDir>/system-prompts.json         array of system prompts
// <dataDir>/last-settings.json          settings inherited by new conversations
// <dataDir>/models-cache.json           raw /models response + fetch date
//
// Writes are atomic (temporary file + rename) and serialised per file.
// An in-memory index of conversations (id, title, dates) is rebuilt from the
// files by init() and kept up to date by save/delete.

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paginate } from '../pagination.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class StorageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StorageError';
  }
}

/** Ids are UUIDs: also prevents path traversal through file names. */
export const isValidId = (id) => typeof id === 'string' && UUID_RE.test(id);

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJson(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new StorageError(`Invalid JSON in ${file}: ${err.message}`);
  }
}

function summary(conversation) {
  const { id, title, createdAt, updatedAt } = conversation;
  return { id, title, createdAt, updatedAt };
}

function byUpdatedDesc(a, b) {
  return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.id.localeCompare(b.id);
}

export class JsonFileStorage {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.conversationsDir = path.join(dataDir, 'conversations');
    this.index = new Map(); // id -> summary
    this.queues = new Map(); // file -> promise chain (serialised writes)
  }

  async init() {
    await fs.mkdir(this.conversationsDir, { recursive: true });
    this.index.clear();
    const files = (await fs.readdir(this.conversationsDir)).filter((f) => f.endsWith('.json'));
    for (const file of files) {
      const id = path.basename(file, '.json');
      if (!isValidId(id)) continue;
      try {
        const conversation = await readJson(path.join(this.conversationsDir, file));
        if (conversation?.id === id) this.index.set(id, summary(conversation));
        else console.warn(`Storage: skipping ${file} (id mismatch)`);
      } catch (err) {
        console.warn(`Storage: skipping unreadable ${file}: ${err.message}`);
      }
    }
  }

  // ---- low level ----

  /** Run fn after the previous write to the same file has finished. */
  serialise(file, fn) {
    const previous = this.queues.get(file) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    this.queues.set(file, next);
    next.finally(() => { if (this.queues.get(file) === next) this.queues.delete(file); }).catch(() => {});
    return next;
  }

  writeJson(file, data) {
    return this.serialise(file, async () => {
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
      // On Windows, rename can fail briefly if another process (antivirus,
      // indexer) has the target open: retry a few times.
      for (let attempt = 0; ; attempt++) {
        try {
          await fs.rename(tmp, file);
          return;
        } catch (err) {
          if (!RETRYABLE.has(err.code) || attempt >= 5) {
            await fs.rm(tmp, { force: true });
            throw err;
          }
          await sleep(20 * (attempt + 1));
        }
      }
    });
  }

  removeFile(file) {
    return this.serialise(file, async () => {
      try {
        await fs.unlink(file);
        return true;
      } catch (err) {
        if (err.code === 'ENOENT') return false;
        throw err;
      }
    });
  }

  conversationFile(id) {
    if (!isValidId(id)) throw new StorageError(`Invalid conversation id: ${id}`);
    return path.join(this.conversationsDir, `${id}.json`);
  }

  // ---- conversations ----

  async listConversations({ page, perPage }) {
    const all = [...this.index.values()].sort(byUpdatedDesc);
    const p = paginate(all.length, page, perPage, 'first');
    return { ...p, items: all.slice(p.start, p.end) };
  }

  async getConversation(id) {
    if (!isValidId(id)) return null;
    return (await readJson(this.conversationFile(id))) ?? null;
  }

  async saveConversation(conversation) {
    if (!conversation || typeof conversation !== 'object') throw new StorageError('Conversation must be an object');
    if (typeof conversation.title !== 'string') throw new StorageError('Conversation title must be a string');
    if (!Array.isArray(conversation.messages)) throw new StorageError('Conversation messages must be an array');
    await this.writeJson(this.conversationFile(conversation.id), conversation);
    this.index.set(conversation.id, summary(conversation));
  }

  async deleteConversation(id) {
    if (!isValidId(id)) return false;
    const existed = await this.removeFile(this.conversationFile(id));
    this.index.delete(id);
    return existed;
  }

  // ---- system prompts ----

  get systemPromptsFile() { return path.join(this.dataDir, 'system-prompts.json'); }

  async readSystemPrompts() {
    const list = await readJson(this.systemPromptsFile);
    return Array.isArray(list) ? list : [];
  }

  async listSystemPrompts() {
    const list = await this.readSystemPrompts();
    return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  async getSystemPrompt(id) {
    return (await this.readSystemPrompts()).find((p) => p.id === id) ?? null;
  }

  async saveSystemPrompt({ id, name, content }) {
    if (typeof name !== 'string' || !name.trim()) throw new StorageError('System prompt name is required');
    if (typeof content !== 'string') throw new StorageError('System prompt content must be a string');
    if (id !== undefined && id !== null && !isValidId(id)) throw new StorageError(`Invalid system prompt id: ${id}`);
    // Read-modify-write inside the file queue so concurrent saves cannot lose updates.
    const file = this.systemPromptsFile;
    let saved;
    await this.serialise(`${file}#rmw`, async () => {
      const list = await this.readSystemPrompts();
      const now = new Date().toISOString();
      const existing = id ? list.find((p) => p.id === id) : undefined;
      if (id && !existing) throw new StorageError(`Unknown system prompt: ${id}`);
      if (existing) {
        Object.assign(existing, { name: name.trim(), content, updatedAt: now });
        saved = existing;
      } else {
        saved = { id: randomUUID(), name: name.trim(), content, createdAt: now, updatedAt: now };
        list.push(saved);
      }
      await this.writeJson(file, list);
    });
    return { ...saved };
  }

  async seedSystemPrompts(prompts) {
    const file = this.systemPromptsFile;
    let seeded = false;
    await this.serialise(`${file}#rmw`, async () => {
      if ((await readJson(file)) !== undefined) return;
      const now = new Date().toISOString();
      const list = prompts
        .filter((p) => typeof p?.name === 'string' && p.name.trim() && typeof p.content === 'string')
        .map((p) => ({ id: randomUUID(), name: p.name.trim(), content: p.content, createdAt: now, updatedAt: now }));
      await this.writeJson(file, list);
      seeded = true;
    });
    return seeded;
  }

  async deleteSystemPrompt(id) {
    const file = this.systemPromptsFile;
    let existed = false;
    await this.serialise(`${file}#rmw`, async () => {
      const list = await this.readSystemPrompts();
      const remaining = list.filter((p) => p.id !== id);
      existed = remaining.length !== list.length;
      if (existed) await this.writeJson(file, remaining);
    });
    return existed;
  }

  // ---- misc ----

  async getLastSettings() {
    return (await readJson(path.join(this.dataDir, 'last-settings.json'))) ?? null;
  }

  async saveLastSettings(settings) {
    await this.writeJson(path.join(this.dataDir, 'last-settings.json'), settings);
  }

  async getModelsCache() {
    return (await readJson(path.join(this.dataDir, 'models-cache.json'))) ?? null;
  }

  async saveModelsCache(data) {
    await this.writeJson(path.join(this.dataDir, 'models-cache.json'), data);
  }
}
