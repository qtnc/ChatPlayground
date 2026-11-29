// System prompts: form validation, the snapshot copied into a conversation,
// detection of a modified original, and the example prompts written on the
// first start.
//
// A conversation holds a snapshot {id, name, content, updatedAt} of the
// prompt chosen for it (or null for none). Editing the original later does
// not change the conversation; it then shows a notice offering to apply the
// new version (isModified).

import { DEFAULTS } from './config.js';

export const MAX_NAME_LENGTH = 100;

/** Fence info string of suggested replies (see markdown.js). */
export const BUTTONS_FENCE = 'buttons';

/** Prompts written on the first start (when no system prompt was ever stored). */
export const EXAMPLE_SYSTEM_PROMPTS = [
  {
    name: 'Suggested replies (example)',
    content: [
      'You are a helpful assistant.',
      '',
      'When it helps the user, end your answer with a few suggested replies the user can choose with one click.',
      `Write them in a fenced code block whose info string is "${BUTTONS_FENCE}", one reply per line.`,
      'A line is either the text to send, or "Label | text to send" when a short label is clearer than the text itself.',
      'Use at most 5 suggestions, keep them short, and do not explain the block.',
      '',
      'Example:',
      '',
      '```' + BUTTONS_FENCE,
      'Yes',
      'No',
      'More details | Please explain this in more detail.',
      '```',
    ].join('\n'),
  },
];

/** Copy of a stored prompt kept in a conversation. */
export function snapshotOf(prompt) {
  if (!prompt) return null;
  const { id, name, content, updatedAt } = prompt;
  return { id, name, content, updatedAt };
}

/**
 * True if the original of a conversation's snapshot was edited after the
 * snapshot was taken (its content or name changed). A deleted original is
 * not "modified": the conversation simply keeps its copy.
 */
export function isModified(snapshot, original) {
  if (!snapshot || !original || snapshot.id !== original.id) return false;
  if ((original.updatedAt ?? '') <= (snapshot.updatedAt ?? '')) return false;
  return original.content !== snapshot.content || original.name !== snapshot.name;
}

/**
 * Validate the create / edit form.
 * @param {object} body form fields {name, content}
 * @param {Array} existing stored prompts (names must be unique)
 * @param {string|null} id prompt being edited (null when creating)
 * @param {object} [options]
 * @param {number} [options.maxContentLength] characters (config
 *   maxSystemPromptLength)
 * @returns {{value: {name, content}, errors: object, values: {name, content}}}
 *   errors: field -> code (name_empty | name_too_long | name_taken |
 *   content_empty | content_too_long); values: texts as typed
 */
export function parseSystemPromptForm(body, existing = [], id = null, { maxContentLength = DEFAULTS.maxSystemPromptLength } = {}) {
  const rawName = typeof body?.name === 'string' ? body.name : '';
  const rawContent = typeof body?.content === 'string' ? body.content : '';
  // Browsers send CRLF line ends from a textarea.
  const content = rawContent.replace(/\r\n?/g, '\n');
  const name = rawName.replace(/\s+/g, ' ').trim();
  const errors = {};
  if (!name) errors.name = 'name_empty';
  else if (name.length > MAX_NAME_LENGTH) errors.name = 'name_too_long';
  else if (existing.some((p) => p.id !== id && p.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0)) errors.name = 'name_taken';
  if (!content.trim()) errors.content = 'content_empty';
  else if (content.length > maxContentLength) errors.content = 'content_too_long';
  return { value: { name, content }, errors, values: { name: rawName, content } };
}
