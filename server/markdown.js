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
// - code blocks (fenced or indented): when the caller asks for it, a header
//   is placed before the <pre>: a visible label with the language ("Code
//   python", "Code" when none) and a copy button (shown by CSS only with
//   JavaScript; app.js copies the text of the <code> element).

import MarkdownIt from 'markdown-it';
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

  // Header (label + copy button) before a rendered <pre>, if env.code asks for it.
  const withCodeHeader = (pre, info, env) => {
    const code = env?.code;
    if (!code) return pre;
    const lang = codeLanguage(info);
    return `<div class="code-block">
<div class="code-header"><span class="code-label">${esc(code.label(lang))}</span> <button type="button" class="code-copy-button" aria-label="${esc(code.copyLabel(lang))}">${esc(code.copyText)}</button></div>
${pre}</div>
`;
  };

  const defaultCodeBlock = md.renderer.rules.code_block;
  md.renderer.rules.code_block = (tokens, idx, options, env, self) =>
    withCodeHeader(defaultCodeBlock(tokens, idx, options, env, self), '', env);

  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const code = withCodeHeader(defaultFence(tokens, idx, options, env, self), token.info, env);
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
 * @param {object} [options.code] add a header to code blocks: {label(lang)
 *   -> visible label, copyLabel(lang) -> accessible name of the copy
 *   button, copyText: its visible text}; lang is null when not given
 */
export function renderMarkdown(text, { breaks = false, replies = null, code = null } = {}) {
  return (breaks ? withBreaks : standard).render(typeof text === 'string' ? text : '', { replies, code });
}
