// HTML helpers for template functions.
//
//   html`<p>${userText}</p>`     interpolations are escaped
//   html`<div>${raw(markup)}</div>`  raw() marks trusted, already-safe markup
//   arrays are joined, null/undefined/false render as nothing
// The result of html`` is itself a SafeHtml, so templates can be nested.

class SafeHtml {
  constructor(value) { this.value = value; }
  toString() { return this.value; }
}

export function raw(value) {
  return new SafeHtml(String(value));
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function render(value) {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  return escapeHtml(value);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

// Built from char codes: literal U+2028/U+2029 in source would break regexes,
// and backslash escapes are easy to lose when files are generated.
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const BACKSLASH = String.fromCharCode(0x5c);

/** JSON safe to embed inside <script type="application/json">. */
export function jsonForScript(data) {
  return raw(JSON.stringify(data)
    .replaceAll('<', `${BACKSLASH}u003c`)
    .replaceAll(LINE_SEPARATOR, `${BACKSLASH}u2028`)
    .replaceAll(PARAGRAPH_SEPARATOR, `${BACKSLASH}u2029`));
}
