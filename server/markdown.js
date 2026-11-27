// Markdown rendering for assistant messages (server-side, single instance).
//
// - raw HTML disabled (`html: false`): any HTML in the text is escaped;
// - bare URLs become links (`linkify`);
// - headings shifted by 2 levels (# -> H3, ## -> H4 …), capped at H6, so they
//   sit below the page H1 and the message H2 in the heading outline;
// - links get rel="noopener noreferrer" (they open in the same tab: no
//   unexpected new windows). markdown-it already refuses javascript:,
//   vbscript:, file: and non-image data: URLs.

import MarkdownIt from 'markdown-it';

export const HEADING_SHIFT = 2;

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
 */
export function renderMarkdown(text, { breaks = false } = {}) {
  return (breaks ? withBreaks : standard).render(typeof text === 'string' ? text : '');
}
