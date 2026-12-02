// Function tools offered to the model (step 25): workspace files and the
// date; step 27: conversations and OpenRouter server tools (web search,
// web fetch, date). Definitions in the OpenAI function format (English
// descriptions), execution of one tool call, and the short result sent
// back to the model. Each call also gives an `action` stored with the tool
// message (our metadata, never sent upstream) and rendered by
// views/messages.js as one line of the "Actions" list.
//
// Accesses (conversation settings, see normalizeAccess): workspace none |
// read (list_files, read_file, search_files) | write (all file tools);
// conversations (list / search / read conversations, rename the current
// one); web (OpenRouter's openrouter:web_search and openrouter:web_fetch,
// run by OpenRouter: never by us). The date is offered as soon as one
// access is given: openrouter:datetime with server tools, otherwise our
// get_datetime.

import vm from 'node:vm';
import { WorkspaceError, DEFAULT_WORKSPACE, mayBeText } from './workspace.js';
import { DEFAULTS } from './config.js';
import { displayGroups, groupMessage, messageText } from './views/messages.js';

export const WORKSPACE_ACCESS = Object.freeze(['none', 'read', 'write']);

const READ_TOOLS = ['list_files', 'read_file', 'search_files'];
const WRITE_TOOLS = ['write_file', 'append_file', 'edit_file', 'rename_file', 'delete_file'];
const CONVERSATION_TOOLS = ['list_conversations', 'search_conversations', 'read_conversation', 'rename_conversation'];
/** Function tools run by us (server tools are not listed: OpenRouter runs them). */
export const FUNCTION_TOOLS = Object.freeze([...READ_TOOLS, 'get_datetime', ...WRITE_TOOLS, ...CONVERSATION_TOOLS]);

/** Longest line returned by search_files (characters around the match). */
const SEARCH_LINE_CHARS = 200;
/** Lines longer than this are cut before a regular expression search. */
const SEARCH_MAX_LINE = 10_000;
/** Time given to a regular expression search (ms). */
const REGEX_TIMEOUT_MS = 2000;

const NAME_RULES = 'Flat names (no folders), any extension: no control characters, none of < > : " / \\ | ? *, no leading dot, no "..", no trailing dot or space, not a reserved Windows name (con, nul, com1...).';

const DEFINITIONS = {
  list_files: {
    description: 'List the files of the workspace (name, kind, size, last change) and the space left. Kinds: text, image, audio, video, pdf, other (unknown type: readable as text when its content is text). The workspace is persistent and shared between conversations.',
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
    description: 'Rename a file (any kind).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Current file name.' },
        new_name: { type: 'string', description: 'New file name.' },
      },
      required: ['name', 'new_name'],
      additionalProperties: false,
    },
  },
  delete_file: {
    description: 'Delete a file (any kind). This cannot be undone.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'File name.' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  list_conversations: {
    description: 'List the user\'s conversations with this app, most recently active first (id, title, dates), by pages. The current conversation is marked.',
    parameters: {
      type: 'object',
      properties: { page: { type: 'integer', description: 'Page number, 1-based (default 1).' } },
      additionalProperties: false,
    },
  },
  search_conversations: {
    description: 'Search the user\'s conversations (titles and message texts, case-insensitive plain text). Returns the matching conversations and messages with a shortened excerpt; read one with read_conversation.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Text to look for.' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  read_conversation: {
    description: 'Read the messages of a conversation (user messages and final answers, numbered from 1), in parts for long conversations.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Conversation id (from list_conversations or search_conversations).' },
        offset: { type: 'integer', description: 'First message number to read, 1-based (default 1).' },
        limit: { type: 'integer', description: 'Number of messages to read (default: up to the end, within the output limit).' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  rename_conversation: {
    description: 'Rename the current conversation (the title shown in the user\'s conversation list). Use it when the user asks for it.',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string', description: 'New title, short (a few words).' } },
      required: ['title'],
      additionalProperties: false,
    },
  },
};

/**
 * Accesses of a conversation as one object. A string is a workspace
 * access alone (step 25 callers and tests).
 * @param {string|object} access {workspace: none|read|write, web, conversations, serverTools}
 */
export function normalizeAccess(access) {
  const a = typeof access === 'string' ? { workspace: access } : (access ?? {});
  return {
    workspace: WORKSPACE_ACCESS.includes(a.workspace) ? a.workspace : 'none',
    web: a.web === true && a.serverTools === true,
    conversations: a.conversations === true,
    serverTools: a.serverTools === true,
  };
}

/** Accesses from effective settings (parameters.js) and the server tools switch. */
export function accessOf(settings, serverTools) {
  return normalizeAccess({
    workspace: settings?.workspaceAccess, web: settings?.webAccess === true, conversations: settings?.conversationsAccess === true, serverTools,
  });
}

/** True when some access is given (tools are sent). */
export function hasAccess(access) {
  const a = normalizeAccess(access);
  return a.workspace !== 'none' || a.web || a.conversations;
}

/** Names of the function tools (run by us) offered for the accesses. */
export function toolNames(access) {
  const a = normalizeAccess(access);
  const names = [];
  if (a.workspace !== 'none') names.push(...READ_TOOLS);
  if (hasAccess(a) && !a.serverTools) names.push('get_datetime');
  if (a.workspace === 'write') names.push(...WRITE_TOOLS);
  if (a.conversations) names.push(...CONVERSATION_TOOLS);
  return names;
}

/** Server time zone (IANA name), for openrouter:datetime. */
const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * OpenRouter server tools sent for the accesses (run by OpenRouter; their
 * calls never come back to us): the date as soon as one access is given,
 * web search and fetch with the web access.
 * @param {object} [config] webSearchEngine, webSearchMaxResults, webFetchEngine
 */
export function serverToolDefinitions(access, config = {}) {
  const a = normalizeAccess(access);
  if (!a.serverTools || !hasAccess(a)) return [];
  const tools = [{ type: 'openrouter:datetime', parameters: { timezone: serverTimeZone() } }];
  if (a.web) {
    const search = { max_results: config.webSearchMaxResults ?? DEFAULTS.webSearchMaxResults };
    const searchEngine = config.webSearchEngine ?? DEFAULTS.webSearchEngine;
    if (searchEngine) search.engine = searchEngine;
    const fetch = {};
    const fetchEngine = config.webFetchEngine === undefined ? DEFAULTS.webFetchEngine : config.webFetchEngine;
    if (fetchEngine) fetch.engine = fetchEngine;
    tools.push({ type: 'openrouter:web_search', parameters: search });
    tools.push(Object.keys(fetch).length ? { type: 'openrouter:web_fetch', parameters: fetch } : { type: 'openrouter:web_fetch' });
  }
  return tools;
}

/** True when a tool definition is an OpenRouter server tool. */
export const isServerTool = (tool) => typeof tool?.type === 'string' && tool.type.startsWith('openrouter:');

/**
 * Tool definitions sent upstream for the accesses (null when none): our
 * function tools, then the server tools.
 * @param {string|object} access
 * @param {object} [config]
 */
export function toolDefinitions(access, config = {}) {
  const names = toolNames(access);
  const tools = [
    ...names.map((name) => ({ type: 'function', function: { name, ...structuredClone(DEFINITIONS[name]) } })),
    ...serverToolDefinitions(access, config),
  ];
  return tools.length ? tools : null;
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

/** Paragraphs appended to the system prompt sent for the accesses ('' when none). */
export function toolsPrompt(access) {
  const a = normalizeAccess(access);
  const parts = [];
  if (a.workspace !== 'none') parts.push(workspacePrompt(a.workspace));
  if (a.conversations) parts.push('You can look at the user\'s past conversations with this app (list_conversations, search_conversations, read_conversation) when they refer to them or when earlier work is relevant.');
  if (a.web) parts.push('You can search the web and read web pages. Cite the pages you use.');
  return parts.join('\n\n');
}

/** Simple glob (*, ?) as a case-insensitive regular expression for whole names. */
export function globToRegExp(pattern) {
  const source = [...String(pattern)].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`^${source}$`, 'iu');
}

const kindArticle = (kind) => ({ image: 'an image', audio: 'an audio file', video: 'a video', pdf: 'a PDF file' })[kind] ?? 'a binary file';

/** Text sent to the model for a workspace error. */
export function errorText(err) {
  const p = err.params ?? {};
  switch (err.code) {
    case 'invalid_name':
      return `Invalid file name "${p.name}". ${NAME_RULES}`;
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

/** Text with its line breaks and runs of spaces turned into single spaces. */
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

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
 * @param {object} [deps.conversations] {list({page, perPage}), get(id),
 *   rename(id, title)} (conversation tools; rename throws ChatError-like
 *   errors with a code)
 * @returns {{run(call, options): Promise<{content: string, action: object, error: boolean}>}}
 */
export function createToolRunner({ workspace, config = {}, conversations = null }) {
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
      const names = (await workspace.list(ws)).filter((f) => mayBeText(f.kind) && (!re || re.test(f.name))).map((f) => f.name);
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

    async list_conversations(args, ws, { conversationId }) {
      const page = intArg(args, 'page') ?? 1;
      const list = await conversations.list({ page, perPage: maxResults });
      if (list.total && page > list.pageCount) throw new ToolInputError('invalid_arguments', `page ${page} is after the last page (${list.pageCount}).`);
      const result = {
        conversations: list.items.map((c) => ({ id: c.id, title: c.title, created: c.createdAt, updated: c.updatedAt, ...(c.id === conversationId ? { current: true } : {}) })),
        page: list.page, pageCount: list.pageCount, total: list.total,
      };
      if (list.page < list.pageCount) result.note = `More conversations: call again with page ${list.page + 1}.`;
      return { content: json(result), action: { tool: 'list_conversations', page: list.page, count: list.items.length, total: list.total } };
    },

    async search_conversations(args, ws, { conversationId }) {
      const query = stringArg(args, 'query', { allowEmpty: false });
      const needle = query.toLowerCase();
      const matches = [];
      let searched = 0;
      let more = false;
      const all = await conversations.list({ page: 1, perPage: Number.MAX_SAFE_INTEGER });
      outer: for (const item of all.items) {
        const c = await conversations.get(item.id);
        if (!c) continue; // deleted meanwhile
        searched++;
        const current = c.id === conversationId ? { current: true } : {};
        if (c.title.toLowerCase().includes(needle)) {
          if (matches.length >= maxResults) { more = true; break; }
          matches.push({ id: c.id, title: c.title, inTitle: true, ...current });
        }
        const messages = c.messages ?? [];
        const groups = displayGroups(messages);
        for (let n = 0; n < groups.length; n++) {
          const g = groups[n];
          const m = groupMessage(messages.slice(g.start, g.end));
          const text = oneLine(messageText(m));
          const at = text.toLowerCase().indexOf(needle);
          if (at === -1) continue;
          if (matches.length >= maxResults) { more = true; break outer; }
          matches.push({ id: c.id, title: c.title, message: n + 1, role: m.role === 'user' ? 'user' : 'assistant', text: shorten(text, at, query.length), ...current });
        }
      }
      const result = { matches, count: matches.length, conversationsSearched: searched };
      if (more) result.note = `Only the first ${maxResults} matches are shown: refine the query.`;
      return { content: json(result), action: { tool: 'search_conversations', query, count: matches.length, more } };
    },

    async read_conversation(args) {
      const id = stringArg(args, 'id', { allowEmpty: false });
      const offset = intArg(args, 'offset') ?? 1;
      const limit = intArg(args, 'limit');
      const c = /^[A-Za-z0-9_-]{1,100}$/.test(id) ? await conversations.get(id) : null;
      if (!c) throw new ToolInputError('conversation_not_found', `Conversation not found: ${id}. Call list_conversations or search_conversations to get ids.`);
      const messages = c.messages ?? [];
      const groups = displayGroups(messages);
      const total = groups.length;
      if (total && offset > total) throw new ToolInputError('invalid_arguments', `offset ${offset} is after the last message (${total} messages).`);
      const wanted = groups.slice(offset - 1, limit ? offset - 1 + limit : undefined);
      const out = [];
      let chars = 0;
      let cut = false;
      for (const g of wanted) {
        const m = groupMessage(messages.slice(g.start, g.end));
        const item = { number: offset + out.length, role: m.role === 'user' ? 'user' : 'assistant', date: m.date ?? null, text: messageText(m) };
        if (Array.isArray(m.attachments) && m.attachments.length) item.attachments = m.attachments.map((a) => a.name);
        if (m.unfinished || m.incomplete) item.unfinished = true;
        const size = item.text.length + 100;
        if (chars + size > maxReadChars) {
          if (!out.length) out.push({ ...item, text: item.text.slice(0, maxReadChars), truncated: true });
          cut = true;
          break;
        }
        out.push(item);
        chars += size;
      }
      const to = total ? offset + out.length - 1 : 0;
      const result = { id: c.id, title: c.title, totalMessages: total, fromMessage: total ? offset : 0, toMessage: to, messages: out };
      if (cut) result.note = `Output limited to ${maxReadChars} characters. Continue with offset ${to + 1}.`;
      else if (to < total) result.note = `More messages follow: continue with offset ${to + 1}.`;
      return { content: json(result), action: { tool: 'read_conversation', title: c.title, from: result.fromMessage, to, total } };
    },

    async rename_conversation(args, ws, { conversationId }) {
      const title = stringArg(args, 'title', { allowEmpty: false });
      if (!conversationId) throw new ToolInputError('conversation_not_found', 'There is no current conversation to rename.');
      try {
        const { conversation } = await conversations.rename(conversationId, title);
        return { content: json({ ok: true, title: conversation.title }), action: { tool: 'rename_conversation', title: conversation.title } };
      } catch (err) {
        const reason = { empty_title: 'The title must not be empty.', too_long: `The title is too long: ${config.maxTitleLength ?? DEFAULTS.maxTitleLength} characters at most.`, not_found: 'The conversation no longer exists.' }[err?.code];
        if (reason) throw new ToolInputError(err.code === 'not_found' ? 'conversation_not_found' : err.code, reason);
        throw err;
      }
    },
  };

  /**
   * Run one tool call. Never throws for a bad call: errors become a result
   * the model can act on (error: true).
   * @param {{id, function: {name, arguments}}} call
   * @param {object} options {access: workspace access string or accesses
   *   object (normalizeAccess), workspaceId, conversationId (current)}
   */
  async function run(call, { access, workspaceId = DEFAULT_WORKSPACE, conversationId = null } = {}) {
    const name = typeof call?.function?.name === 'string' ? call.function.name : '';
    const fail = (code, text, params = {}) => ({ content: `Error: ${text}`, action: { tool: name || 'unknown', ...params, error: code }, error: true });
    const offered = toolNames(access).filter((n) => conversations || !CONVERSATION_TOOLS.includes(n));
    if (!Object.hasOwn(tools, name)) return fail('unknown_tool', `unknown tool "${name}". Available tools: ${offered.join(', ')}.`);
    if (!offered.includes(name)) return fail('not_allowed', `the tool ${name} is not available in this conversation.`);
    let args = {};
    try {
      args = parseArguments(call.function.arguments);
      return { ...(await tools[name](args, workspaceId, { conversationId })), error: false };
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

