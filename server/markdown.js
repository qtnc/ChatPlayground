// Markdown rendering for assistant messages (server-side, single instance).
//
// - raw HTML disabled (`html: false`): any HTML in the text is escaped;
// - bare URLs become links (`linkify`);
// - headings shifted by 2 levels (# -> H3, ## -> H4 …), capped at H6, so they
//   sit below the page H1 and the message H2 in the heading outline;
// - links get rel="noopener noreferrer" (they open in the same tab: no
//   unexpected new windows). markdown-it already refuses javascript:,
//   vbscript:, file: and non-image data: URLs.
// - suggested replies: a fenced block ```buttons (one reply per line,
//   "Label | text to send" when the label differs) becomes a labelled group
//   of buttons when the caller asks for it (assistant messages); the code
//   block is kept next to it for pages without JavaScript (CSS shows one or
//   the other according to the "js" class set by app.js).
// - code blocks (fenced or indented): when the caller asks for it, the <pre>
//   goes in a <details class="code-block"> whose summary names the language,
//   the file name and the line count ("Code python (hello.py), 42 lines"),
//   open when the block is short; Copy and Download buttons follow the
//   summary (shown by CSS only with JavaScript; app.js uses the text of the
//   <code> element). The file name comes from the info string
//   (```python hello.py, or file=hello.py), else it is built from the
//   language. With `highlight`, a known language is coloured by
//   highlight.js (escaped output) and the <code> gets role="text" so
//   VoiceOver does not stop at every coloured span.

import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import { BUTTONS_FENCE } from './system-prompts.js';

export const HEADING_SHIFT = 2;
export const MAX_SUGGESTED_REPLIES = 20;
const LF = String.fromCharCode(10);

/**
 * Lines of a buttons block -> [{label, text}] ("Label | text" or "text").
 * Empty lines are skipped; at most MAX_SUGGESTED_REPLIES.
 */
export function parseSuggestedReplies(content) {
  const replies = [];
  // markdown-it has already normalised line ends to LF.
  for (const line of content.split(LF)) {
    const bar = line.indexOf('|');
    const label = (bar === -1 ? line : line.slice(0, bar)).trim();
    const text = bar === -1 ? label : line.slice(bar + 1).trim();
    if (!label && !text) continue;
    replies.push({ label: label || text, text: text || label });
    if (replies.length >= MAX_SUGGESTED_REPLIES) break;
  }
  return replies;
}

/** Language of a fenced block: first word of its info string, or null. */
export function codeLanguage(info) {
  const lang = typeof info === 'string' ? info.trim().split(/\s+/)[0] : '';
  return lang || null;
}

const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/** A safe download file name, or null (no path, no leading dot). */
export function safeFileName(name) {
  const clean = typeof name === 'string' ? name.trim().replace(/^["']|["']$/g, '') : '';
  return FILE_NAME.test(clean) && clean.includes('.') && !clean.endsWith('.') ? clean : null;
}

/**
 * File name given in a fenced block info string: "python hello.py",
 * "python file=hello.py" (also filename= / name=), or null.
 */
export function codeFileName(info) {
  const words = typeof info === 'string' ? info.trim().split(/\s+/).slice(1) : [];
  for (const word of words) {
    const m = /^(?:file|filename|name)=(.*)$/i.exec(word);
    const name = safeFileName(m ? m[1] : word);
    if (name) return name;
  }
  return null;
}

// Language (lower case, as written or highlight.js alias) -> file extension.
const EXTENSIONS = {
  python: 'py', py: 'py', javascript: 'js', js: 'js', mjs: 'mjs', typescript: 'ts', ts: 'ts',
  jsx: 'jsx', tsx: 'tsx', json: 'json', html: 'html', xml: 'xml', svg: 'svg', css: 'css', scss: 'scss',
  bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', powershell: 'ps1', ps1: 'ps1', pwsh: 'ps1', bat: 'bat',
  cmd: 'cmd', batch: 'bat', c: 'c', h: 'h', cpp: 'cpp', 'c++': 'cpp', hpp: 'hpp', csharp: 'cs', cs: 'cs',
  java: 'java', kotlin: 'kt', kt: 'kt', go: 'go', rust: 'rs', rs: 'rs', ruby: 'rb', rb: 'rb', php: 'php',
  perl: 'pl', lua: 'lua', r: 'r', swift: 'swift', scala: 'scala', dart: 'dart', haskell: 'hs',
  sql: 'sql', yaml: 'yaml', yml: 'yml', toml: 'toml', ini: 'ini', markdown: 'md', md: 'md',
  csv: 'csv', tex: 'tex', latex: 'tex', dockerfile: 'Dockerfile', makefile: 'Makefile', vb: 'vb',
  vbnet: 'vb', pascal: 'pas', delphi: 'pas', asm: 'asm', nasm: 'asm', diff: 'diff', text: 'txt', txt: 'txt',
};

/** File extension for a language ("txt" when unknown). */
export function codeExtension(lang) {
  return (lang && EXTENSIONS[lang.toLowerCase()]) || 'txt';
}

/** Number of lines of a code block content (its final line break excluded). */
export function lineCount(content) {
  if (!content) return 0;
  const text = content.endsWith(LF) ? content.slice(0, -1) : content;
  return text.split(LF).length;
}

/** "h1" -> "h3" … capped at "h6". */
export function shiftHeadingTag(tag, shift = HEADING_SHIFT) {
  const level = Number(tag.slice(1));
  return `h${Math.min(level + shift, 6)}`;
}

function createRenderer({ breaks }) {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks });

  const renderToken = (tokens, idx, options, env, self) => self.renderToken(tokens, idx, options);

  const defaultHeadingOpen = md.renderer.rules.heading_open ?? renderToken;
  const defaultHeadingClose = md.renderer.rules.heading_close ?? renderToken;
  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    tokens[idx].tag = shiftHeadingTag(tokens[idx].tag);
    return defaultHeadingOpen(tokens, idx, options, env, self);
  };
  md.renderer.rules.heading_close = (tokens, idx, options, env, self) => {
    tokens[idx].tag = shiftHeadingTag(tokens[idx].tag);
    return defaultHeadingClose(tokens, idx, options, env, self);
  };

  const defaultLinkOpen = md.renderer.rules.link_open ?? renderToken;
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrSet('rel', 'noopener noreferrer');
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  const esc = md.utils.escapeHtml;

  // <details> around a code block, if env.code asks for it (see the top).
  const codeBlock = (content, info, env, fallback) => {
    const code = env?.code;
    if (!code) return fallback();
    const lang = codeLanguage(info);
    const known = code.highlight && lang && hljs.getLanguage(lang);
    const body = known
      ? hljs.highlight(content, { language: lang, ignoreIllegals: true }).value
      : esc(content);
    const langClass = lang ? ` class="language-${esc(lang)}${known ? ' hljs' : ''}"` : '';
    env.codeBlocks = (env.codeBlocks ?? 0) + 1;
    const given = codeFileName(info);
    const fileName = given ?? `${code.namePrefix ?? 'code'}-${env.codeBlocks}.${codeExtension(lang)}`;
    const lines = lineCount(content);
    const open = lines <= (code.openLines ?? 20) && (code.openLines ?? 20) > 0 ? ' open' : '';
    return `<details class="code-block"${open}>
<summary><span class="code-label">${esc(code.label(lang, given, lines))}</span></summary>
<div class="code-actions"><button type="button" class="code-copy-button" aria-label="${esc(code.copyLabel(lang))}">${esc(code.copyText)}</button> <button type="button" class="code-download-button" data-filename="${esc(fileName)}" aria-label="${esc(code.downloadLabel(lang, fileName))}">${esc(code.downloadText)}</button></div>
<pre><code${langClass}${known ? ' role="text"' : ''}>${body}</code></pre>
</details>
`;
  };

  const defaultCodeBlock = md.renderer.rules.code_block;
  md.renderer.rules.code_block = (tokens, idx, options, env, self) =>
    codeBlock(tokens[idx].content, '', env, () => defaultCodeBlock(tokens, idx, options, env, self));

  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const info = md.utils.unescapeAll(token.info);
    const code = codeBlock(token.content, info, env, () => defaultFence(tokens, idx, options, env, self));
    const replies = env?.replies;
    if (!replies || token.info.trim().toLowerCase() !== BUTTONS_FENCE) return code;
    const list = parseSuggestedReplies(token.content);
    if (!list.length) return code;
    env.replyGroups = (env.replyGroups ?? 0) + 1;
    const id = `${replies.idPrefix}-${env.replyGroups}`;
    const buttons = list.map(({ label, text }) => {
      const sends = text === label ? '' : `<span class="suggested-reply-text">${esc(replies.sendsText(text))}</span>`;
      return `<button type="button" class="suggested-reply" data-send="${esc(text)}">${esc(label)}${sends}</button>
`;
    }).join('');
    return `<div class="suggested-replies-block">
<p id="${id}" class="suggested-replies-label">${esc(replies.groupLabel)}</p>
<div class="suggested-replies" role="group" aria-labelledby="${id}">
${buttons}</div>
<div class="suggested-replies-source">${code}</div>
</div>
`;
  };

  return md;
}

const standard = createRenderer({ breaks: false });
// User messages: a line break typed in the textarea stays a line break.
const withBreaks = createRenderer({ breaks: true });

/**
 * Markdown text -> safe HTML string (to be wrapped with raw()).
 * @param {string} text
 * @param {object} [options]
 * @param {boolean} [options.breaks] single newlines become <br>
 * @param {object} [options.replies] render ```buttons blocks as suggested
 *   replies: {idPrefix (unique in the page), groupLabel, sendsText(text) ->
 *   text added to a button whose label differs from what it sends}
 * @param {object} [options.code] render code blocks as <details>:
 *   {label(lang, fileName, lines) -> summary text, copyLabel(lang) ->
 *   accessible name of the copy button, copyText: its visible text,
 *   downloadLabel(lang, fileName), downloadText, openLines (open when
 *   lines <= openLines; 0 = always collapsed), highlight (boolean),
 *   namePrefix (default file names: <prefix>-<k>.<ext>)}; lang and
 *   fileName are null when not given
 */
export function renderMarkdown(text, { breaks = false, replies = null, code = null } = {}) {
  return (breaks ? withBreaks : standard).render(typeof text === 'string' ? text : '', { replies, code });
}

/**
 * Complete top-level blocks of a Markdown text being received (streamed
 * answer): every block except the last one, which may still grow (an
 * unclosed code fence runs to the end of the text, so it stays last until
 * it is closed). Each block is rendered as renderMarkdown() would render
 * it inside the whole text (same options, same code block numbering).
 * @param {string} text
 * @param {object} [options] as renderMarkdown()
 * @param {number} [from] first block to return (earlier ones are still
 *   rendered, for the numbering); Infinity = count only, nothing rendered
 * @returns {{count: number, blocks: string[]}} count of complete blocks,
 *   HTML of blocks from..count-1
 */
export function renderCompleteBlocks(text, { breaks = false, replies = null, code = null } = {}, from = 0) {
  const md = breaks ? withBreaks : standard;
  const env = { replies, code };
  const tokens = md.parse(typeof text === 'string' ? text : '', env);
  // A top-level block starts at a level-0 token that is not a closing one.
  const starts = [];
  tokens.forEach((token, i) => {
    if (token.level === 0 && token.nesting !== -1) starts.push(i);
  });
  const count = Math.max(0, starts.length - 1);
  const blocks = [];
  if (from >= count) return { count, blocks };
  for (let k = 0; k < count; k++) {
    const block = md.renderer.render(tokens.slice(starts[k], starts[k + 1]), md.options, env);
    if (k >= from) blocks.push(block);
  }
  return { count, blocks };
}
