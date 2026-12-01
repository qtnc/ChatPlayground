// Function tools offered to the model (step 25): workspace files and the
// date. Definitions in the OpenAI function format (English descriptions),
// execution of one tool call, and the short result sent back to the model.
// Each call also gives an `action` stored with the tool message (our
// metadata, never sent upstream) and rendered by views/messages.js as one
// line of the "Actions" list.
//
// Access levels (conversation setting workspaceAccess): none (no tools),
// read (list_files, read_file, search_files, get_datetime), write (all).

import vm from 'node:vm';
import { WorkspaceError, DEFAULT_WORKSPACE, TEXT_TYPES, BINARY_TYPES } from './workspace.js';
import { DEFAULTS } from './config.js';

export const WORKSPACE_ACCESS = Object.freeze(['none', 'read', 'write']);

const READ_TOOLS = ['list_files', 'read_file', 'search_files', 'get_datetime'];
const WRITE_TOOLS = ['write_file', 'append_file', 'edit_file', 'rename_file', 'delete_file'];

/** Longest line returned by search_files (characters around the match). */
const SEARCH_LINE_CHARS = 200;
/** Lines longer than this are cut before a regular expression search. */
const SEARCH_MAX_LINE = 10_000;
/** Time given to a regular expression search (ms). */
const REGEX_TIMEOUT_MS = 2000;

const NAME_RULES = `Flat names (no folders): letters, digits, spaces, "-", "_", ".", ending with one of these extensions: ${Object.keys(TEXT_TYPES).join(', ')} (text) or ${Object.keys(BINARY_TYPES).join(', ')} (binary: images, audio, PDF).`;

const DEFINITIONS = {
  list_files: {
    description: 'List the files of the workspace (name, kind, size, last change) and the space left. The workspace is persistent and shared between conversations.',
    parameters: {
      type: 'object',
      properties: { pattern: { type: 'string', description: 'Optional name filter: * matches any characters, ? one character, case-insensitive (e.g. "*.md").' } },
      additionalProperties: false,
    },
  },
  read_file: {
    description: 'Read a text file of the workspace, in parts for long files. Returns the lines asked for, the total line count, and a note when the output was truncated.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name.' },
        offset: { type: 'integer', description: 'First line to read, 1-based (default 1).' },
        limit: { type: 'integer', description: 'Number of lines to read (default: up to the end, within the output limit).' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  search_files: {
    description: 'Search the text files of the workspace. Returns matching lines (file name, line number, line shortened).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to look for (case-insensitive), or a JavaScript regular expression when regex is true.' },
        regex: { type: 'boolean', description: 'Treat query as a JavaScript regular expression (default false).' },
        pattern: { type: 'string', description: 'Optional file name filter, as in list_files (e.g. "*.md").' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  get_datetime: {
    description: 'Current date, time and time zone.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  write_file: {
    description: `Create a file or replace its whole content. Write long documents in parts: write_file for the first part, then append_file. Prefer edit_file to change part of an existing file. ${NAME_RULES}`,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name.' },
        content: { type: 'string', description: 'Complete new content (UTF-8 text).' },
      },
      required: ['name', 'content'],
      additionalProperties: false,
    },
  },
  append_file: {
    description: 'Add text at the end of a text file (created when missing). Include the line breaks you need at the start of the text.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name.' },
        content: { type: 'string', description: 'Text to add.' },
      },
      required: ['name', 'content'],
      additionalProperties: false,
    },
  },
  edit_file: {
    description: 'Replace an exact text in a text file. old_text must match exactly (spaces and line breaks included) and be unique in the file, unless replace_all is true (then every occurrence is replaced).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name.' },
        old_text: { type: 'string', description: 'Exact text to replace.' },
        new_text: { type: 'string', description: 'Replacement text (may be empty).' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence (default false).' },
      },
      required: ['name', 'old_text', 'new_text'],
      additionalProperties: false,
    },
  },
  rename_file: {
    description: 'Rename a file (text or binary).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Current file name.' },
        new_name: { type: 'string', description: 'New file name, same kind (text or binary).' },
      },
      required: ['name', 'new_name'],
      additionalProperties: false,
    },
  },
  delete_file: {
    description: 'Delete a file (text or binary). This cannot be undone.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'File name.' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
};

/** Names of the tools offered at an access level. */
export function toolNames(access) {
  if (access === 'write') return [...READ_TOOLS, ...WRITE_TOOLS];
  if (access === 'read') return [...READ_TOOLS];
  return [];
}

/** Tool definitions sent upstream for an access level (null for none). */
export function toolDefinitions(access) {
  const names = toolNames(access);
  if (!names.length) return null;
  return names.map((name) => ({ type: 'function', function: { name, ...structuredClone(DEFINITIONS[name]) } }));
}

/**
 * Paragraph appended to the system prompt sent upstream (never to the
 * stored snapshot) when tools are sent. No file list (the model calls
 * list_files itself).
 */
export function workspacePrompt(access) {
  const base = 'You have a persistent workspace of files shared between conversations (notes, memory, documents). Call list_files to see what it holds and read the relevant files before answering.';
  if (access !== 'write') return `${base} You can only read it in this conversation.`;
  return `${base} Write long documents in parts (write_file, then append_file) and prefer edit_file for changes to an existing file.`;
}

/** Simple glob (*, ?) as a case-insensitive regular expression for whole names. */
export function globToRegExp(pattern) {
  const source = [...String(pattern)].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`^${source}$`, 'iu');
}

const kindArticle = (kind) => (kind === 'image' ? 'an image' : kind === 'audio' ? 'an audio file' : kind === 'pdf' ? 'a PDF file' : 'a binary file');

/** Text sent to the model for a workspace error. */
export function errorText(err) {
  const p = err.params ?? {};
  switch (err.code) {
    case 'invalid_name':
      return p.problem === 'kind'
        ? `Cannot rename to "${p.name}": a text file must keep a text extension and a binary file a binary one.`
        : `Invalid file name "${p.name}". ${NAME_RULES}`;
    case 'not_found': return `File not found: ${p.name}. Call list_files to see the files.`;
    case 'exists': return `A file named ${p.name} already exists.`;
    case 'binary': return `${p.name} is ${kindArticle(p.kind)}: it cannot be read or written as text.`;
    case 'too_large': return `Limit reached: one file can hold at most ${p.max} bytes.`;
    case 'too_many_files': return `Limit reached: ${p.max} files at most. Delete files you no longer need first.`;
    case 'workspace_full': return `Limit reached: the workspace can hold at most ${p.max} bytes in all.`;
    case 'not_unique': return `old_text found ${p.count} times in ${p.name}: include more surrounding text to make it unique, or set replace_all to true.`;
    case 'text_not_found': return `old_text not found in ${p.name}: it must match exactly, spaces and line breaks included. Read the file again.`;
    case 'empty_old_text': return 'old_text must not be empty.';
    default: return `Error: ${err.code}`;
  }
}

class ToolInputError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Arguments of a tool call: an object, or a ToolInputError. */
function parseArguments(text) {
  if (text === undefined || text === null || (typeof text === 'string' && !text.trim())) return {};
  if (typeof text === 'object' && !Array.isArray(text)) return text; // some providers send an object
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new ToolInputError('invalid_arguments', `Invalid JSON arguments: ${err.message}. Send the arguments as a JSON object.`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ToolInputError('invalid_arguments', 'The arguments must be a JSON object.');
  return value;
}

function stringArg(args, key, { required = true, allowEmpty = true } = {}) {
  const v = args[key];
  if (v === undefined || v === null) {
    if (required) throw new ToolInputError('invalid_arguments', `Missing argument "${key}".`);
    return null;
  }
  if (typeof v !== 'string') throw new ToolInputError('invalid_arguments', `Argument "${key}" must be a string.`);
  if (!allowEmpty && !v) throw new ToolInputError('invalid_arguments', `Argument "${key}" must not be empty.`);
  return v;
}

function intArg(args, key) {
  const v = args[key];
  if (v === undefined || v === null) return null;
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  if (!Number.isInteger(n) || n < 1) throw new ToolInputError('invalid_arguments', `Argument "${key}" must be a whole number of at least 1.`);
  return n;
}

const boolArg = (args, key) => args[key] === true || args[key] === 'true';

/** Lines of a text, without their line breaks. */
const splitLines = (text) => (text === '' ? [] : text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n'));

/** Line shortened around a match position. */
function shorten(line, at = 0, length = 0) {
  if (line.length <= SEARCH_LINE_CHARS) return line;
  const start = Math.max(0, Math.min(at - 60, line.length - SEARCH_LINE_CHARS));
  const end = Math.min(line.length, Math.max(start + SEARCH_LINE_CHARS, at + length));
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

/**
 * Matches of a regular expression in [{name, lines}], run in a separate
 * context with a time limit (a catastrophic pattern cannot block the
 * server for long). Returns [{file index, line index, at, length}].
 */
function regexMatches(source, files, max) {
  const context = vm.createContext({ source, files: files.map((f) => f.lines.map((l) => l.slice(0, SEARCH_MAX_LINE))), max });
  const code = `(() => {
    const re = new RegExp(source, 'iu');
    const out = [];
    for (let f = 0; f < files.length; f++) {
      const lines = files[f];
      for (let i = 0; i < lines.length; i++) {
        const m = re.exec(lines[i]);
        if (m) {
          out.push([f, i, m.index, m[0].length]);
          if (out.length > max) return out;
        }
      }
    }
    return out;
  })()`;
  return vm.runInContext(code, context, { timeout: REGEX_TIMEOUT_MS }).map(([f, i, at, length]) => ({ f, i, at, length }));
}

/** Current date and time of the server. */
export function dateTimeInfo(now = new Date()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = -now.getTimezoneOffset();
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const sign = offset >= 0 ? '+' : '-';
  const local = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
  return {
    local,
    weekday: new Intl.DateTimeFormat('en', { weekday: 'long' }).format(now),
    timeZone,
    utc: now.toISOString(),
  };
}

/**
 * @param {object} deps
 * @param {object} deps.workspace createWorkspace() instance
 * @param {object} [deps.config] maxToolReadChars, maxSearchResults
 * @returns {{run(call, options): Promise<{content: string, action: object, error: boolean}>}}
 */
export function createToolRunner({ workspace, config = {} }) {
  const maxReadChars = config.maxToolReadChars ?? DEFAULTS.maxToolReadChars;
  const maxResults = config.maxSearchResults ?? DEFAULTS.maxSearchResults;
  const json = (value) => JSON.stringify(value);

  const tools = {
    async list_files(args, ws) {
      const pattern = stringArg(args, 'pattern', { required: false });
      const re = pattern ? globToRegExp(pattern) : null;
      const all = await workspace.list(ws);
      const files = re ? all.filter((f) => re.test(f.name)) : all;
      const used = await workspace.usage(ws);
      return {
        content: json({
          files: files.map((f) => ({ name: f.name, kind: f.kind, size: f.size, modified: f.updatedAt })),
          count: files.length,
          ...(re ? { total: all.length } : {}),
          space: { filesLeft: Math.max(0, used.maxFiles - used.files), bytesLeft: Math.max(0, used.maxSize - used.size), maxFileSize: used.maxFileSize },
        }),
        action: { tool: 'list_files', ...(pattern ? { pattern } : {}), count: files.length },
      };
    },

    async read_file(args, ws) {
      const name = stringArg(args, 'name');
      const offset = intArg(args, 'offset') ?? 1;
      const limit = intArg(args, 'limit');
      const file = await workspace.readText(ws, name);
      const lines = splitLines(file.text);
      const total = lines.length;
      if (total && offset > total) throw new ToolInputError('invalid_arguments', `offset ${offset} is after the end of ${file.name} (${total} lines).`);
      const wanted = lines.slice(offset - 1, limit ? offset - 1 + limit : undefined);
      const out = [];
      let chars = 0;
      let cut = false;
      for (const line of wanted) {
        if (chars + line.length + 1 > maxReadChars) {
          if (!out.length) out.push(line.slice(0, maxReadChars)); // a single very long line
          cut = true;
          break;
        }
        out.push(line);
        chars += line.length + 1;
      }
      const to = total ? offset + out.length - 1 : 0;
      const result = { name: file.name, totalLines: total, fromLine: total ? offset : 0, toLine: to, content: out.join('\n') };
      if (cut) result.note = `Output limited to ${maxReadChars} characters. Continue with offset ${to + 1}.`;
      else if (to < total) result.note = `More lines follow: continue with offset ${to + 1}.`;
      return { content: json(result), action: { tool: 'read_file', file: file.name, from: result.fromLine, to, total } };
    },

    async search_files(args, ws) {
      const query = stringArg(args, 'query', { allowEmpty: false });
      const regex = boolArg(args, 'regex');
      const pattern = stringArg(args, 'pattern', { required: false });
      const re = pattern ? globToRegExp(pattern) : null;
      const names = (await workspace.list(ws)).filter((f) => f.kind === 'text' && (!re || re.test(f.name))).map((f) => f.name);
      const files = [];
      for (const name of names) {
        try {
          files.push({ name, lines: splitLines((await workspace.readText(ws, name)).text) });
        } catch (err) {
          if (!(err instanceof WorkspaceError)) throw err; // deleted meanwhile: skipped
        }
      }
      let found;
      if (regex) {
        try {
          new RegExp(query, 'iu'); // eslint-disable-line no-new
        } catch (err) {
          throw new ToolInputError('invalid_regex', `Invalid regular expression: ${err.message}`);
        }
        try {
          found = regexMatches(query, files, maxResults);
        } catch (err) {
          if (err?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new ToolInputError('regex_timeout', 'The regular expression took too long: use a simpler one, or a plain text search.');
          throw err;
        }
      } else {
        const needle = query.toLowerCase();
        found = [];
        outer: for (let f = 0; f < files.length; f++) {
          for (let i = 0; i < files[f].lines.length; i++) {
            const at = files[f].lines[i].toLowerCase().indexOf(needle);
            if (at !== -1) {
              found.push({ f, i, at, length: query.length });
              if (found.length > maxResults) break outer;
            }
          }
        }
      }
      const truncated = found.length > maxResults;
      const matches = found.slice(0, maxResults).map(({ f, i, at, length }) => ({ name: files[f].name, line: i + 1, text: shorten(files[f].lines[i], at, length) }));
      const result = { matches, count: matches.length, filesSearched: files.length };
      if (truncated) result.note = `Only the first ${maxResults} matches are shown: refine the query or use pattern.`;
      return { content: json(result), action: { tool: 'search_files', query, ...(regex ? { regex: true } : {}), count: matches.length, more: truncated } };
    },

    async get_datetime() {
      return { content: json(dateTimeInfo()), action: { tool: 'get_datetime' } };
    },

    async write_file(args, ws) {
      const name = stringArg(args, 'name');
      const content = stringArg(args, 'content');
      const r = await workspace.write(ws, name, content);
      return { content: json({ ok: true, name: r.name, size: r.size, created: r.created }), action: { tool: 'write_file', file: r.name, size: r.size, created: r.created } };
    },

    async append_file(args, ws) {
      const name = stringArg(args, 'name');
      const content = stringArg(args, 'content');
      const r = await workspace.append(ws, name, content);
      return { content: json({ ok: true, name: r.name, size: r.size, created: r.created }), action: { tool: 'append_file', file: r.name, size: r.size, added: Buffer.byteLength(content) } };
    },

    async edit_file(args, ws) {
      const name = stringArg(args, 'name');
      const oldText = stringArg(args, 'old_text');
      const newText = stringArg(args, 'new_text');
      const r = await workspace.edit(ws, name, oldText, newText, { replaceAll: boolArg(args, 'replace_all') });
      return { content: json({ ok: true, name: r.name, replacements: r.replacements, size: r.size }), action: { tool: 'edit_file', file: r.name, count: r.replacements } };
    },

    async rename_file(args, ws) {
      const name = stringArg(args, 'name');
      const newName = stringArg(args, 'new_name');
      const r = await workspace.rename(ws, name, newName);
      return { content: json({ ok: true, name: r.newName }), action: { tool: 'rename_file', file: r.name, newFile: r.newName } };
    },

    async delete_file(args, ws) {
      const name = stringArg(args, 'name');
      const r = await workspace.remove(ws, name);
      return { content: json({ ok: true, deleted: r.name }), action: { tool: 'delete_file', file: r.name } };
    },
  };

  /**
   * Run one tool call. Never throws for a bad call: errors become a result
   * the model can act on (error: true).
   * @param {{id, function: {name, arguments}}} call
   * @param {object} options {access: 'read'|'write', workspaceId}
   */
  async function run(call, { access, workspaceId = DEFAULT_WORKSPACE } = {}) {
    const name = typeof call?.function?.name === 'string' ? call.function.name : '';
    const fail = (code, text, params = {}) => ({ content: `Error: ${text}`, action: { tool: name || 'unknown', ...params, error: code }, error: true });
    if (!Object.hasOwn(tools, name)) return fail('unknown_tool', `unknown tool "${name}". Available tools: ${toolNames(access).join(', ')}.`);
    if (!toolNames(access).includes(name)) return fail('not_allowed', `the tool ${name} is not available in this conversation (workspace access: ${access}).`);
    let args = {};
    try {
      args = parseArguments(call.function.arguments);
      return { ...(await tools[name](args, workspaceId)), error: false };
    } catch (err) {
      const file = typeof args?.name === 'string' ? { file: args.name.slice(0, 200) } : {};
      if (err instanceof ToolInputError) return fail(err.code, err.message, file);
      if (err instanceof WorkspaceError) return fail(err.code, errorText(err), { ...file, ...(err.params?.name ? { file: err.params.name } : {}), ...(err.params?.count ? { count: err.params.count } : {}) });
      console.error(`Tools: ${name} failed:`, err);
      return fail('internal', `the tool failed (${err.message}).`, file);
    }
  }

  return { run };
}

/** A tool call result for a call not run (request stopped meanwhile). */
export function notRunResult(call) {
  return { content: 'Error: not run, the request was stopped by the user.', action: { tool: call?.function?.name || 'unknown', error: 'not_run' }, error: true };
}

