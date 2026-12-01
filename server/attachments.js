// File attachments: kind detection on upload, request content parts, and
// the display texts (kind, size) shared by pages, ws pushes and upload
// replies. Files are kept through the storage interface (see storage/index.js).
//
// Kinds and the model input modality each one needs:
//   text   any text file (decoded and sent as a text part)      always accepted
//   image  png, jpeg, gif, webp... (image_url, data: URL)        "image"
//   file   PDF and other documents (file part, data: URL)        "file"
//   audio  (input_audio {data, format})                          "audio"
//   video  (video_url, data: URL)                                "video"

import { formatNumber, numberLocale } from './views/messages.js';

export const KINDS = ['text', 'image', 'file', 'audio', 'video'];
const MODALITY = { text: null, image: 'image', file: 'file', audio: 'audio', video: 'video' };
export const MAX_NAME_LENGTH = 200;

const EXTENSION_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', aiff: 'audio/aiff', aif: 'audio/aiff',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mpeg: 'video/mpeg',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', xml: 'application/xml',
  html: 'text/html', htm: 'text/html', svg: 'image/svg+xml',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  rtf: 'application/rtf',
};

// Types sent as text even outside text/* (when their bytes decode).
const TEXT_TYPES = new Set([
  'application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
  'application/ecmascript', 'application/x-sh', 'application/x-yaml', 'application/yaml',
  'application/sql', 'application/x-httpd-php', 'application/toml', 'image/svg+xml',
]);

const AUDIO_FORMATS = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/vnd.wave': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/aiff': 'aiff', 'audio/x-aiff': 'aiff',
  'audio/webm': 'webm',
};

const extensionOf = (name) => {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1].toLowerCase() : '';
};

/**
 * Clean file name from the upload header: no path, no control characters,
 * at most MAX_NAME_LENGTH characters. "file" when nothing is left.
 */
export function cleanFileName(value) {
  let name = typeof value === 'string' ? value : '';
  name = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (name.length > MAX_NAME_LENGTH) {
    const ext = extensionOf(name);
    const keep = ext ? `.${ext}` : '';
    name = name.slice(0, MAX_NAME_LENGTH - keep.length) + keep;
  }
  return name || 'file';
}

/** Media type without parameters, lower case; "" when missing. */
export function cleanType(value) {
  const type = typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type) ? type : '';
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Text of a buffer if it is valid UTF-8 without NUL bytes, else null. */
export function utf8Text(data) {
  if (data.includes(0)) return null;
  try {
    return utf8.decode(data);
  } catch {
    return null;
  }
}

/**
 * Kind and media type of an uploaded file.
 * @param {{name: string, type: string, data: Buffer}} file type as sent by
 *   the browser (may be "" or application/octet-stream)
 * @returns {{kind: string, type: string}}
 */
export function detectKind({ name, type, data }) {
  let t = cleanType(type);
  if (!t || t === 'application/octet-stream') t = EXTENSION_TYPES[extensionOf(name)] ?? t;
  const isText = t.startsWith('text/') || TEXT_TYPES.has(t) || t.endsWith('+json') || t.endsWith('+xml');
  if (isText) {
    // A file declared as text but not UTF-8 (e.g. a Windows-1252 CSV) is
    // still text: decoded with that encoding when sent.
    return { kind: data.includes(0) ? 'file' : 'text', type: t };
  }
  if (t.startsWith('image/')) return { kind: 'image', type: t };
  if (t.startsWith('audio/')) return { kind: 'audio', type: t };
  if (t.startsWith('video/')) return { kind: 'video', type: t };
  if (t === 'application/pdf') return { kind: 'file', type: t };
  // Unknown type: any valid UTF-8 without NUL bytes is text (source code...).
  if (!EXTENSION_TYPES[extensionOf(name)] && utf8Text(data) !== null) return { kind: 'text', type: t || 'text/plain' };
  return { kind: 'file', type: t || 'application/octet-stream' };
}

/**
 * Kinds the model cannot read, from its input modalities. Unknown
 * modalities (empty list: model not listed, or no information) accept all.
 * @param {Array<{kind}>} attachments
 * @param {string[]|null|undefined} inputModalities
 * @returns {string[]} distinct refused kinds
 */
export function unsupportedKinds(attachments, inputModalities) {
  if (!Array.isArray(inputModalities) || inputModalities.length === 0) return [];
  const refused = new Set();
  for (const a of attachments) {
    const needed = MODALITY[a.kind];
    if (needed && !inputModalities.includes(needed)) refused.add(a.kind);
  }
  return [...refused];
}

/** Text of a text attachment (UTF-8, else Windows-1252). */
export function decodeText(data) {
  return utf8Text(data) ?? new TextDecoder('windows-1252').decode(data);
}

/** Fence longer than any backtick run of the text. */
function fenceFor(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

const NL = String.fromCharCode(10);

/** Text part of a text file: "File: name" + fenced content. */
export function textFilePart(name, text) {
  const fence = fenceFor(text);
  const body = text.endsWith(NL) ? text : text + NL;
  return { type: 'text', text: `File: ${name}${NL}${NL}${fence}${NL}${body}${fence}` };
}

/**
 * Content part of one attachment for the Chat Completions request.
 * @param {object} meta {name, type, kind}
 * @param {Buffer|null} data null when the file is missing (a text part says so)
 */
export function attachmentPart(meta, data) {
  if (!data) return { type: 'text', text: `[Attachment unavailable: ${meta.name}]` };
  if (meta.kind === 'text') return textFilePart(meta.name, decodeText(data));
  const base64 = data.toString('base64');
  const dataUrl = `data:${meta.type || 'application/octet-stream'};base64,${base64}`;
  switch (meta.kind) {
    case 'image':
      return { type: 'image_url', image_url: { url: dataUrl } };
    case 'audio':
      return { type: 'input_audio', input_audio: { data: base64, format: AUDIO_FORMATS[meta.type] ?? (extensionOf(meta.name) || 'wav') } };
    case 'video':
      return { type: 'video_url', video_url: { url: dataUrl } };
    default:
      return { type: 'file', file: { filename: meta.name, file_data: dataUrl } };
  }
}

/**
 * Content of a user message with attachments: its text (if any) then one
 * part per attachment.
 * @param {string} text
 * @param {Array<object>} attachments metas
 * @param {Map<string, Buffer>} files id -> data
 */
export function userContentParts(text, attachments, files) {
  const parts = [];
  if (typeof text === 'string' && text.trim()) parts.push({ type: 'text', text });
  for (const a of attachments) parts.push(attachmentPart(a, files?.get(a.id) ?? null));
  return parts;
}

/** Ids of every attachment, generated file and reasoning block of stored messages. */
export function attachmentIds(messages) {
  const ids = (list) => (Array.isArray(list) ? list.map((a) => a.id) : []);
  return messages.flatMap((m) => [...ids(m.attachments), ...ids(m.generated), ...ids(m.reasoningData)]);
}

// ---- display texts

/** "12.3 KB" / "1.2 MB" in the number locale ("12,3 ko" in French). */
export function formatSize(ctx, bytes) {
  const units = [['byte', 1], ['kilobyte', 1024], ['megabyte', 1024 * 1024], ['gigabyte', 1024 ** 3]];
  let [unit, factor] = units[0];
  for (const u of units) if (bytes >= u[1]) [unit, factor] = u;
  if (unit === 'byte') return ctx.t(bytes === 1 ? 'attachments.byte' : 'attachments.bytes', { n: formatNumber(ctx, bytes) });
  return new Intl.NumberFormat(numberLocale(ctx), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / factor);
}

export function kindText(ctx, kind) {
  return ctx.t(`attachments.kind.${KINDS.includes(kind) ? kind : 'file'}`);
}

/** Attachment as sent to the client (upload reply, restored lists). */
export function clientAttachment(ctx, meta) {
  return {
    id: meta.id, name: meta.name, type: meta.type, size: meta.size, kind: meta.kind,
    kindText: kindText(ctx, meta.kind), sizeText: formatSize(ctx, meta.size),
  };
}
