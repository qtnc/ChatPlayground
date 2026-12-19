// Flat JSON file storage (see storage/index.js for the interface).
//
// <dataDir>/conversations/<uuid>.json   one file per conversation
// <dataDir>/system-prompts.json         array of system prompts
// <dataDir>/last-settings.json          settings inherited by new conversations
// <dataDir>/models-cache.json           raw /models response + fetch date
// <dataDir>/attachments/pending/<id>.{json,data}   uploaded, not sent yet
// <dataDir>/attachments/<conversation>/<id>.{json,data}  sent with a message
//   (.json: {id, name, type, size, kind, createdAt}; .data: the file bytes)
// <dataDir>/workspace/<workspace id>/<name>   workspace files (step 25)
//
// Writes are atomic (temporary file + rename) and serialised per file.
// An in-memory index of conversations (id, title, dates) is rebuilt from the
// files by init() and kept up to date by save/delete.

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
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

const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * Last line of defence for workspace file names (the full rules are in
 * workspace.js): one path segment, no leading dot, no control characters.
 */
export const isSafeFileName = (name) => typeof name === 'string' && name.length > 0 && name.length <= 255
  && !/[\\/:*?"<>|]/.test(name) && !/\p{Cc}/u.test(name) && !name.startsWith('.') && name !== '..';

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
    this.attachmentsDir = path.join(dataDir, 'attachments');
    this.index = new Map(); // id -> summary
    this.queues = new Map(); // file -> promise chain (serialised writes)
  }

  async init() {
    await fs.mkdir(this.conversationsDir, { recursive: true });
    await fs.mkdir(path.join(this.attachmentsDir, 'pending'), { recursive: true });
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

  // ---- attachments ----

  /** Directory of a conversation's attachments, or of pending ones (null). */
  attachmentDir(conversationId) {
    if (conversationId === null) return path.join(this.attachmentsDir, 'pending');
    if (!isValidId(conversationId)) throw new StorageError(`Invalid conversation id: ${conversationId}`);
    return path.join(this.attachmentsDir, conversationId);
  }

  attachmentFiles(conversationId, id) {
    if (!isValidId(id)) throw new StorageError(`Invalid attachment id: ${id}`);
    const base = path.join(this.attachmentDir(conversationId), id);
    return { meta: `${base}.json`, data: `${base}.data` };
  }

  async saveAttachment({ name, type, kind, data }) {
    if (typeof name !== 'string' || !name) throw new StorageError('Attachment name is required');
    if (!Buffer.isBuffer(data)) throw new StorageError('Attachment data must be a Buffer');
    const meta = { id: randomUUID(), name, type: String(type ?? ''), size: data.length, kind: String(kind ?? ''), createdAt: new Date().toISOString() };
    const files = this.attachmentFiles(null, meta.id);
    await fs.writeFile(files.data, data);
    await this.writeJson(files.meta, meta);
    return { ...meta };
  }

  async getAttachment(conversationId, id) {
    if (!isValidId(id) || (conversationId !== null && !isValidId(conversationId))) return null;
    return (await readJson(this.attachmentFiles(conversationId, id).meta)) ?? null;
  }

  async getAttachmentData(conversationId, id) {
    if (!isValidId(id) || (conversationId !== null && !isValidId(conversationId))) return null;
    try {
      return await fs.readFile(this.attachmentFiles(conversationId, id).data);
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Move attachments (both files) from one directory to another. */
  async moveAttachments(from, to, ids, { touch = false } = {}) {
    const metas = [];
    for (const id of ids) {
      const meta = await this.getAttachment(from, id);
      if (!meta) throw new StorageError(`Unknown attachment: ${id}`);
      metas.push(meta);
    }
    await fs.mkdir(this.attachmentDir(to), { recursive: true });
    for (const meta of metas) {
      const src = this.attachmentFiles(from, meta.id);
      const dst = this.attachmentFiles(to, meta.id);
      await fs.rename(src.data, dst.data);
      await fs.rename(src.meta, dst.meta);
      if (touch) {
        const now = new Date();
        await fs.utimes(dst.data, now, now).catch(() => {});
      }
    }
    return metas;
  }

  async claimAttachments(conversationId, ids) {
    if (!isValidId(conversationId)) throw new StorageError(`Invalid conversation id: ${conversationId}`);
    return this.moveAttachments(null, conversationId, ids);
  }

  async releaseAttachments(conversationId, ids) {
    if (!isValidId(conversationId)) throw new StorageError(`Invalid conversation id: ${conversationId}`);
    // Touched: the orphan clean-up counts from the release.
    return this.moveAttachments(conversationId, null, ids, { touch: true });
  }

  async deletePendingAttachment(id) {
    if (!isValidId(id)) return false;
    const files = this.attachmentFiles(null, id);
    await fs.rm(files.data, { force: true });
    return this.removeFile(files.meta);
  }

  async copyAttachments(fromId, toId, ids) {
    if (!isValidId(fromId) || !isValidId(toId)) throw new StorageError('Invalid conversation id');
    if (!ids.length) return;
    await fs.mkdir(this.attachmentDir(toId), { recursive: true });
    for (const id of ids) {
      const src = this.attachmentFiles(fromId, id);
      const dst = this.attachmentFiles(toId, id);
      try {
        await fs.copyFile(src.data, dst.data);
        await fs.copyFile(src.meta, dst.meta);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err; // a missing file stays missing
      }
    }
  }

  async deleteAttachments(conversationId) {
    if (!isValidId(conversationId)) return;
    await fs.rm(this.attachmentDir(conversationId), { recursive: true, force: true });
  }

  async cleanAttachments({ pendingMaxAgeMs = 24 * 3600 * 1000, now = Date.now() } = {}) {
    let removed = 0;
    const pending = this.attachmentDir(null);
    for (const file of await fs.readdir(pending).catch(() => [])) {
      const full = path.join(pending, file);
      const stat = await fs.stat(full).catch(() => null);
      if (stat && now - stat.mtimeMs > pendingMaxAgeMs) {
        await fs.rm(full, { force: true });
        if (file.endsWith('.data')) removed++;
      }
    }
    for (const entry of await fs.readdir(this.attachmentsDir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !isValidId(entry.name) || this.index.has(entry.name)) continue;
      await fs.rm(path.join(this.attachmentsDir, entry.name), { recursive: true, force: true });
      removed++;
    }
    return removed;
  }

  // ---- workspace files (step 25) ----

  /** Directory of a workspace. */
  workspaceDir(workspaceId) {
    if (typeof workspaceId !== 'string' || !WORKSPACE_ID_RE.test(workspaceId)) throw new StorageError(`Invalid workspace id: ${workspaceId}`);
    return path.join(this.dataDir, 'workspace', workspaceId);
  }

  /** Path of a workspace file; names are checked again here (confinement). */
  workspaceFile(workspaceId, name) {
    if (!isSafeFileName(name)) throw new StorageError(`Invalid workspace file name: ${name}`);
    return path.join(this.workspaceDir(workspaceId), name);
  }

  async listWorkspaceFiles(workspaceId) {
    const dir = this.workspaceDir(workspaceId);
    const out = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile() || !isSafeFileName(entry.name)) continue; // temporary files start with a dot
      const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
      if (stat) out.push({ name: entry.name, size: stat.size, updatedAt: stat.mtime.toISOString() });
    }
    return out;
  }

  async getWorkspaceFile(workspaceId, name) {
    const file = this.workspaceFile(workspaceId, name);
    try {
      const [data, stat] = await Promise.all([fs.readFile(file), fs.stat(file)]);
      return { name, size: data.length, updatedAt: stat.mtime.toISOString(), data };
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async writeWorkspaceFile(workspaceId, name, data) {
    if (!Buffer.isBuffer(data)) throw new StorageError('Workspace file data must be a Buffer');
    const file = this.workspaceFile(workspaceId, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await this.serialise(file, async () => {
      const tmp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
      await fs.writeFile(tmp, data);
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

  async appendWorkspaceFile(workspaceId, name, data) {
    if (!Buffer.isBuffer(data)) throw new StorageError('Workspace file data must be a Buffer');
    const file = this.workspaceFile(workspaceId, name);
    await this.serialise(file, () => fs.appendFile(file, data));
  }

  async renameWorkspaceFile(workspaceId, name, newName) {
    const from = this.workspaceFile(workspaceId, name);
    const to = this.workspaceFile(workspaceId, newName);
    await this.serialise(from, async () => {
      // Case-only change on a case-insensitive file system: through a temporary name.
      const tmp = path.join(path.dirname(from), `.${randomUUID()}.tmp`);
      await fs.rename(from, tmp);
      try {
        await fs.rename(tmp, to);
      } catch (err) {
        await fs.rename(tmp, from).catch(() => {});
        throw err;
      }
    });
  }

  async deleteWorkspaceFile(workspaceId, name) {
    return this.removeFile(this.workspaceFile(workspaceId, name));
  }

  // ---- misc ----

  async getLastSettings() {
    return (await readJson(path.join(this.dataDir, 'last-settings.json'))) ?? null;
  }

  async saveLastSettings(settings) {
    await this.writeJson(path.join(this.dataDir, 'last-settings.json'), settings);
  }

  /** One file per provider: readable part of the name + hash (unique). */
  modelsCacheFile(provider) {
    const slug = String(provider).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
    const hash = createHash('sha256').update(String(provider)).digest('hex').slice(0, 8);
    return path.join(this.dataDir, `models-cache-${slug}-${hash}.json`);
  }

  async getModelsCache(provider) {
    return (await readJson(this.modelsCacheFile(provider))) ?? null;
  }

  async saveModelsCache(provider, data) {
    await this.writeJson(this.modelsCacheFile(provider), data);
  }
}
