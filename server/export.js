// Export of a conversation as a Markdown file (step 32): YAML front matter,
// then one H1 per displayed message ("# User, 2026-12-19 14:00:00"). The
// headings inside the texts are shifted one level down, so that only the
// export's own headings are H1. The format is always in English, whatever
// the language of the interface; dates are in the server time zone.
// Left out on purpose: reasoning and tool actions.

import MarkdownIt from 'markdown-it';
import { displayGroups, groupMessage, messageText } from './views/messages.js';
import { audioTranscript } from './generated.js';
import { toWorkspaceName } from './workspace.js';

const LF = String.fromCharCode(10);
const MAX_FILE_TITLE = 100;
// Same syntax as the display (raw HTML disabled).
const md = new MarkdownIt({ html: false });

/**
 * Markdown text with every heading one level down (capped at H6), the
 * content of code blocks untouched. Underlined headings become "#" ones
 * (there is no underlined H3). A code block left open is closed, or it
 * would swallow the rest of the file.
 */
export function shiftHeadings(text) {
  const source = String(text ?? '').replace(/\r\n?/g, LF);
  const lines = source.split(LF);
  let openFence = null;
  const tokens = md.parse(source, {});
  tokens.forEach((token, i) => {
    if (token.type === 'heading_open') {
      const [start, end] = token.map;
      const marks = '#'.repeat(Math.min(Number(token.tag.slice(1)) + 1, 6));
      if (token.markup.startsWith('#')) {
        lines[start] = lines[start].replace(/#+/, marks);
        return;
      }
      // Underlined: the text may take several lines; the first one may
      // follow a list or quote mark, which is kept.
      const parts = tokens[i + 1].content.split(LF).map((part) => part.trim());
      const first = lines[start].trimEnd();
      const heading = parts.join(' ');
      const closing = heading.endsWith('#') ? ' #' : ''; // a final "#" would be dropped
      lines[start] = `${first.slice(0, first.length - parts[0].length)}${marks} ${heading}${closing}`;
      for (let n = start + 1; n < end; n++) lines[n] = null;
    } else if (token.type === 'fence' && token.level === 0) {
      const [start, end] = token.map;
      const last = end - 1 > start ? lines[end - 1].trim() : '';
      const closed = last.length >= token.markup.length && last === token.markup[0].repeat(last.length);
      if (!closed) openFence = token.markup;
    }
  });
  const out = lines.filter((line) => line !== null).join(LF);
  return openFence ? `${out.trimEnd()}${LF}${openFence}` : out;
}

const pad = (n) => String(n).padStart(2, '0');

/** "2026-12-19 14:00:00" (server time zone), or null. */
export function exportDate(iso) {
  const d = new Date(typeof iso === 'string' ? iso : NaN);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Characters JSON allows as they are but YAML does not (or reads as line breaks). */
const needsEscape = (code) => (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || code === 0xfeff;

/** YAML double-quoted string (a JSON string is one, with a few more escapes). */
export function yamlString(text) {
  const backslash = String.fromCharCode(92);
  return [...JSON.stringify(String(text))].map((c) => {
    const code = c.codePointAt(0);
    return needsEscape(code) ? `${backslash}u${code.toString(16).padStart(4, '0')}` : c;
  }).join('');
}

/** Number without exponent (1e-7 is a string for some YAML readers) nor rounding noise. */
const yamlNumber = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(10).replace(/\.?0+$/, ''));

/** Front matter; null, undefined and empty values are left out. */
function frontMatter(fields) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length) lines.push(`${key}:`, ...value.map((v) => `  - ${yamlString(v)}`));
    } else lines.push(`${key}: ${typeof value === 'number' ? yamlNumber(value) : yamlString(value)}`);
  }
  lines.push('---');
  return lines.join(LF);
}

/** Plain text on one line, its Markdown marks escaped. */
const plain = (text) => String(text ?? '').split(/\s+/).filter(Boolean).join(' ').replace(/[\\`*[\]<>]/g, (c) => `\\${c}`);

const list = (title, items) => [`**${title}:**`, items.map((item) => `- ${item}`).join(LF)];

const fileItem = (file) => `${plain(file.name)}${file.type ? ` (${plain(file.type)})` : ''}`;

function citationItem({ url, title }) {
  const target = url.replace(/</g, '%3C').replace(/>/g, '%3E');
  return title ? `[${plain(title)}](<${target}>)` : `<${target}>`;
}

/** One displayed message (groupMessage() result) -> blocks of text. */
function messageBlocks(message) {
  const date = exportDate(message.date);
  const blocks = [`# ${message.role === 'user' ? 'User' : 'Assistant'}${date ? `, ${date}` : ''}`];
  let text = messageText(message);
  if (!text.trim()) text = audioTranscript(message.raw) ?? '';
  // Empty lines around the text are dropped, not the indentation of its first line.
  text = shiftHeadings(text).replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  if (text) blocks.push(text);
  if (message.incomplete) blocks.push(`*Incomplete answer: the request ${message.incomplete === 'stopped' ? 'was stopped' : 'failed'}.*`);
  else if (message.unfinished) blocks.push('*No final answer.*');
  if (message.attachments?.length) blocks.push(...list('Attached files', message.attachments.map(fileItem)));
  if (message.generated?.length) blocks.push(...list('Generated files', message.generated.map(fileItem)));
  if (message.citations?.length) blocks.push(...list('Sources', message.citations.map(citationItem)));
  return blocks;
}

/**
 * The whole conversation as Markdown.
 * @param {object} conversation stored conversation
 * @param {object} info
 * @param {string} info.title displayed title
 * @param {{provider, model}} info.ref selected model
 * @param {object} info.settings settings in effect (effectiveSettings)
 * @param {object} info.totals conversationTotals() result
 */
export function exportConversation(conversation, { title, ref, settings, totals }) {
  const groups = displayGroups(conversation.messages);
  const prompt = conversation.systemPrompt;
  const blocks = [frontMatter({
    title,
    id: conversation.id,
    created: exportDate(conversation.createdAt),
    updated: exportDate(conversation.updatedAt),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    provider: ref.provider,
    model: ref.model,
    modelsUsed: totals.models.map((m) => m.model),
    systemPrompt: prompt?.name,
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    reasoningEffort: settings.reasoningEffort,
    messages: groups.length,
    totalCost: totals.cost,
    currency: totals.cost === null ? null : 'USD',
    requestsWithUnknownCost: totals.costUnknown || null,
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    reasoningTokens: totals.reasoningTokens,
    contextSize: totals.context?.tokens,
    contextLimit: totals.context?.limit,
  })];
  if (prompt?.content?.trim()) blocks.push('# System prompt', shiftHeadings(prompt.content).trim());
  for (const g of groups) blocks.push(...messageBlocks(groupMessage(conversation.messages.slice(g.start, g.end))));
  return blocks.join(LF + LF) + LF;
}

/** Download name: the title with the characters file names refuse replaced, ".md". */
export function exportFileName(title) {
  const short = [...String(title).toWellFormed().replace(/[\\/]/g, '-')].slice(0, MAX_FILE_TITLE).join('');
  return `${toWorkspaceName(short).toWellFormed()}.md`;
}
