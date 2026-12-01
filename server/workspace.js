// Workspace (step 25): a flat list of named files shared between
// conversations, read and written by the model through tools (tools.js)
// and, from step 26, by the user through pages. Every access goes through
// this module: name rules, case-insensitive lookup (Windows), limits,
// content versions (conflict checks) and one lock per workspace that
// serialises the writes. Files are kept through the storage interface.
//
// A workspace id is passed everywhere ("default" until projects exist,
// step 29), so no data migration will be needed.

import { createHash } from 'node:crypto';
import { DEFAULTS } from './config.js';

export const DEFAULT_WORKSPACE = 'default';
export const MAX_NAME_LENGTH = 150;

/** Known text types (UTF-8): readable and editable by the model. SVG is text. */
export const TEXT_TYPES = Object.freeze({
  md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', log: 'text/plain',
  json: 'application/json', csv: 'text/csv', tsv: 'text/tab-separated-values',
  html: 'text/html', htm: 'text/html', xml: 'application/xml', svg: 'image/svg+xml',
  yaml: 'application/yaml', yml: 'application/yaml', toml: 'application/toml', ini: 'text/plain',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain', py: 'text/x-python',
  sql: 'application/sql', sh: 'text/plain', ps1: 'text/plain', bat: 'text/plain', tex: 'text/plain',
});

/** Known binary types (any other extension is "other"). */
export const BINARY_TYPES = Object.freeze({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  pdf: 'application/pdf',
});

const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
// Characters Windows refuses in a file name, and control characters.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/u;
const FORBIDDEN_CHARS_ALL = new RegExp(FORBIDDEN_CHARS.source, 'gu');

export class WorkspaceError extends Error {
  /**
   * code: invalid_name | not_found | exists | binary | too_large |
   * too_many_files | workspace_full | not_unique | text_not_found |
   * empty_old_text | version_conflict
   * params: values for the message (name, count, max…)
   */
  constructor(code, params = {}) {
    super(code);
    this.name = 'WorkspaceError';
    this.code = code;
    this.params = params;
  }
}

/** Lower-case extension of a name ('' when none). */
export function extensionOf(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * Kind of a file from its name: text | image | audio | video | pdf |
 * other (unknown extension: text if its content is UTF-8 text).
 */
export function fileKind(name) {
  const ext = extensionOf(String(name));
  if (Object.hasOwn(TEXT_TYPES, ext)) return 'text';
  const type = Object.hasOwn(BINARY_TYPES, ext) ? BINARY_TYPES[ext] : null;
  if (!type) return 'other';
  if (type === 'application/pdf') return 'pdf';
  return type.split('/')[0];
}

/** Media type of a workspace file (from its extension). */
export function fileType(name) {
  const ext = extensionOf(name);
  return TEXT_TYPES[ext] ?? BINARY_TYPES[ext] ?? 'application/octet-stream';
}

/** Name in normal form (NFC), as stored and compared. */
export const normalizeName = (name) => (typeof name === 'string' ? name.normalize('NFC') : name);

/**
 * Why a file name is refused, or null when it is valid: flat (no folder),
 * no control character nor any of < > : " / \ | ? *, no leading dot, no
 * "..", no trailing dot, no leading or trailing space, not a reserved
 * Windows name. Any extension (or none) is accepted.
 * @returns {null|'empty'|'too_long'|'characters'|'dots'|'spaces'|'reserved'}
 */
export function nameProblem(name) {
  if (typeof name !== 'string' || !name) return 'empty';
  const n = normalizeName(name);
  if (n.length > MAX_NAME_LENGTH) return 'too_long';
  if (FORBIDDEN_CHARS.test(n)) return 'characters';
  if (n.startsWith('.') || n.includes('..') || n.endsWith('.')) return 'dots';
  if (n !== n.trim()) return 'spaces';
  if (RESERVED_NAMES.test(n.split('.')[0].trim())) return 'reserved';
  return null;
}

/**
 * A valid workspace name made from any file name (uploads): path and
 * forbidden characters removed or replaced, dots and spaces trimmed,
 * shortened to MAX_NAME_LENGTH (the extension kept), "_" before a
 * reserved name; "file" when nothing is left.
 */
export function toWorkspaceName(value) {
  let name = normalizeName(typeof value === 'string' ? value : '');
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(FORBIDDEN_CHARS_ALL, '_').replace(/\.{2,}/g, '.').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (name.length > MAX_NAME_LENGTH) {
    const ext = extensionOf(name);
    const keep = ext && ext.length < 20 ? `.${ext}` : '';
    name = name.slice(0, MAX_NAME_LENGTH - keep.length).replace(/[.\s]+$/, '') + keep;
  }
  if (!name) return 'file';
  if (RESERVED_NAMES.test(name.split('.')[0].trim())) name = `_${name}`;
  return nameProblem(name) ? 'file' : name;
}

/** Version of a content: start of its SHA-256 (changes with every edit). */
export function fileVersion(data) {
  return createHash('sha256').update(data).digest('hex').slice(0, 16);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** True when data is UTF-8 text without NUL bytes (an "other" file read as text). */
export function isTextData(data) {
  if (data.includes(0)) return false;
  try {
    utf8.decode(data);
    return true;
  } catch {
    return false;
  }
}

/** Kinds that may hold text: known text types, and unknown ones (checked on content). */
export const mayBeText = (kind) => kind === 'text' || kind === 'other';

/** UTF-8 text of a file (a byte order mark is dropped). */
export function decodeText(data) {
  const text = data.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name);

/**
 * @param {object} deps
 * @param {object} deps.storage storage interface (workspace primitives)
 * @param {object} [deps.config] limits: maxWorkspaceFiles, maxWorkspaceSize,
 *   maxWorkspaceFileSize
 * @param {(change: {workspaceId, action, name, newName?}) => void} [deps.onChange]
 *   called after every change (live `workspace` notification)
 */
export function createWorkspace({ storage, config = {}, onChange = () => {} }) {
  const limits = {
    maxFiles: config.maxWorkspaceFiles ?? DEFAULTS.maxWorkspaceFiles,
    maxSize: config.maxWorkspaceSize ?? DEFAULTS.maxWorkspaceSize,
    maxFileSize: config.maxWorkspaceFileSize ?? DEFAULTS.maxWorkspaceFileSize,
  };
  const locks = new Map(); // workspace id -> tail promise

  /** Run fn() after the previous change of the same workspace. */
  function withLock(workspaceId, fn) {
    const previous = locks.get(workspaceId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => {});
    locks.set(workspaceId, tail);
    tail.then(() => { if (locks.get(workspaceId) === tail) locks.delete(workspaceId); });
    return run;
  }

  function changed(workspaceId, action, name, newName) {
    try {
      onChange({ workspaceId, action, name, ...(newName ? { newName } : {}) });
    } catch (err) {
      console.error('Workspace: change listener failed:', err);
    }
  }

  function checkName(name) {
    const problem = nameProblem(name);
    if (problem) throw new WorkspaceError('invalid_name', { name: String(name ?? ''), problem });
    return normalizeName(name);
  }

  async function rawList(workspaceId) {
    return (await storage.listWorkspaceFiles(workspaceId)).filter((f) => !nameProblem(f.name));
  }

  /** Stored entry matching a name (case-insensitive), or null. */
  async function find(workspaceId, name) {
    const n = normalizeName(name);
    return (await rawList(workspaceId)).find((f) => sameName(normalizeName(f.name), n)) ?? null;
  }

  async function mustFind(workspaceId, name) {
    const clean = checkName(name);
    const entry = await find(workspaceId, clean);
    if (!entry) throw new WorkspaceError('not_found', { name: clean });
    return entry;
  }

  /**
   * Files sorted by name.
   * @returns {Promise<Array<{name, kind, type, size, updatedAt}>>}
   */
  async function list(workspaceId = DEFAULT_WORKSPACE) {
    return (await rawList(workspaceId))
      .map((f) => ({ name: f.name, kind: fileKind(f.name), type: fileType(f.name), size: f.size, updatedAt: f.updatedAt }))
      .sort(byName);
  }

  /** Space used and limits. */
  async function usage(workspaceId = DEFAULT_WORKSPACE) {
    const files = await rawList(workspaceId);
    return { files: files.length, size: files.reduce((s, f) => s + f.size, 0), ...limits };
  }

  /**
   * One file with its content.
   * @returns {Promise<{name, kind, type, size, updatedAt, version, data: Buffer}>}
   */
  async function read(workspaceId, name) {
    const entry = await mustFind(workspaceId, name);
    const file = await storage.getWorkspaceFile(workspaceId, entry.name);
    if (!file) throw new WorkspaceError('not_found', { name: entry.name });
    return { name: file.name, kind: fileKind(file.name), type: fileType(file.name), size: file.size, updatedAt: file.updatedAt, version: fileVersion(file.data), data: file.data };
  }

  /**
   * A text file: read() + text; binary files are refused (a file of
   * unknown type is text when its content is UTF-8 text).
   */
  async function readText(workspaceId, name) {
    const file = await read(workspaceId, name);
    if (file.kind !== 'text' && !(file.kind === 'other' && isTextData(file.data))) throw new WorkspaceError('binary', { name: file.name, kind: file.kind });
    return { ...file, text: decodeText(file.data) };
  }

  /** Limits for a file of `size` bytes replacing `existing` (null: a new file). */
  async function checkLimits(workspaceId, name, size, existing) {
    if (size > limits.maxFileSize) throw new WorkspaceError('too_large', { name, max: limits.maxFileSize });
    const files = await rawList(workspaceId);
    if (!existing && files.length >= limits.maxFiles) throw new WorkspaceError('too_many_files', { max: limits.maxFiles });
    const total = files.reduce((s, f) => s + f.size, 0) - (existing?.size ?? 0) + size;
    if (total > limits.maxSize) throw new WorkspaceError('workspace_full', { max: limits.maxSize });
  }

  const toBuffer = (content) => (Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'));

  /**
   * Create or replace a file. Text content (string) is refused for a
   * known binary type (image, audio, video, PDF). ifVersion: the version the caller read (step 26 pages);
   * a different current version is a conflict.
   * @returns {Promise<{name, size, created: boolean, version}>}
   */
  function write(workspaceId, name, content, { ifVersion = null } = {}) {
    const clean = checkName(name);
    return withLock(workspaceId, async () => {
      if (typeof content === 'string' && !mayBeText(fileKind(clean))) throw new WorkspaceError('binary', { name: clean, kind: fileKind(clean) });
      const existing = await find(workspaceId, clean);
      if (ifVersion !== null) {
        const current = existing ? await storage.getWorkspaceFile(workspaceId, existing.name) : null;
        if (!current || fileVersion(current.data) !== ifVersion) throw new WorkspaceError('version_conflict', { name: clean });
      }
      const data = toBuffer(content);
      await checkLimits(workspaceId, clean, data.length, existing);
      // An existing file keeps the case of its stored name.
      const stored = existing?.name ?? clean;
      await storage.writeWorkspaceFile(workspaceId, stored, data);
      changed(workspaceId, 'write', stored);
      return { name: stored, size: data.length, created: !existing, version: fileVersion(data) };
    });
  }

  /**
   * Add text at the end of a text file (created when missing).
   * @returns {Promise<{name, size, created: boolean}>}
   */
  function append(workspaceId, name, text) {
    const clean = checkName(name);
    return withLock(workspaceId, async () => {
      if (!mayBeText(fileKind(clean))) throw new WorkspaceError('binary', { name: clean, kind: fileKind(clean) });
      const existing = await find(workspaceId, clean);
      if (existing && fileKind(existing.name) === 'other') {
        const current = await storage.getWorkspaceFile(workspaceId, existing.name);
        if (current && !isTextData(current.data)) throw new WorkspaceError('binary', { name: existing.name, kind: 'other' });
      }
      const data = toBuffer(text);
      const size = (existing?.size ?? 0) + data.length;
      await checkLimits(workspaceId, clean, size, existing);
      const stored = existing?.name ?? clean;
      if (existing) await storage.appendWorkspaceFile(workspaceId, stored, data);
      else await storage.writeWorkspaceFile(workspaceId, stored, data);
      changed(workspaceId, 'append', stored);
      return { name: stored, size, created: !existing };
    });
  }

  /**
   * Replace an exact text. Without replaceAll it must occur once.
   * @returns {Promise<{name, size, replacements: number}>}
   */
  function edit(workspaceId, name, oldText, newText, { replaceAll = false } = {}) {
    const clean = checkName(name);
    return withLock(workspaceId, async () => {
      if (typeof oldText !== 'string' || !oldText) throw new WorkspaceError('empty_old_text', { name: clean });
      const file = await readText(workspaceId, clean);
      const count = file.text.split(oldText).length - 1;
      if (!count) throw new WorkspaceError('text_not_found', { name: file.name });
      if (count > 1 && !replaceAll) throw new WorkspaceError('not_unique', { name: file.name, count });
      const text = replaceAll ? file.text.split(oldText).join(String(newText ?? '')) : file.text.replace(oldText, () => String(newText ?? ''));
      const data = toBuffer(text);
      await checkLimits(workspaceId, file.name, data.length, { size: file.size });
      await storage.writeWorkspaceFile(workspaceId, file.name, data);
      changed(workspaceId, 'edit', file.name);
      return { name: file.name, size: data.length, replacements: replaceAll ? count : 1 };
    });
  }

  /**
   * Rename a file (any kind, any new extension); a case-only change is
   * allowed.
   * @returns {Promise<{name, newName}>}
   */
  function rename(workspaceId, name, newName) {
    const from = checkName(name);
    const to = checkName(newName);
    return withLock(workspaceId, async () => {
      const entry = await mustFind(workspaceId, from);
      const other = await find(workspaceId, to);
      if (other && other.name !== entry.name) throw new WorkspaceError('exists', { name: other.name });
      if (entry.name !== to) {
        await storage.renameWorkspaceFile(workspaceId, entry.name, to);
        changed(workspaceId, 'rename', entry.name, to);
      }
      return { name: entry.name, newName: to };
    });
  }

  /** Delete a file (any kind). @returns {Promise<{name}>} */
  function remove(workspaceId, name) {
    const clean = checkName(name);
    return withLock(workspaceId, async () => {
      const entry = await mustFind(workspaceId, clean);
      await storage.deleteWorkspaceFile(workspaceId, entry.name);
      changed(workspaceId, 'delete', entry.name);
      return { name: entry.name };
    });
  }

  return { limits, list, usage, read, readText, write, append, edit, rename, remove };
}
