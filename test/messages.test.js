// Markdown rendering and message display (step 9, revised).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, shiftHeadingTag, codeLanguage, codeFileName, codeExtension, lineCount, safeFileName } from '../server/markdown.js';
import {
  renderMessage, renderMessages, codeOptions, displayGroups, groupMessage, actionText, reasoningText, messageStats, formatCost, formatDate,
} from '../server/views/messages.js';
import { createI18n, detectFormatLocale } from '../server/i18n.js';

const i18n = createI18n();
// Fixed "now" long after the fixtures' dates: full dates are displayed.
const LATER = new Date('2027-06-01T12:00:00.000Z');
const ctxFor = (locale, formatLocale = locale, now = LATER) => ({ locale, formatLocale, now, t: (key, params) => i18n.t(locale, key, params) });
const en = ctxFor('en');
const fr = ctxFor('fr');
const frCH = ctxFor('fr', 'fr-CH');

test('heading shift: # -> h3 … capped at h6', () => {
  assert.equal(shiftHeadingTag('h1'), 'h3');
  assert.equal(shiftHeadingTag('h4'), 'h6');
  assert.equal(shiftHeadingTag('h6'), 'h6');
  const out = renderMarkdown('# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six');
  assert.match(out, /<h3>One<\/h3>/);
  assert.match(out, /<h4>Two<\/h4>/);
  assert.match(out, /<h5>Three<\/h5>/);
  assert.match(out, /<h6>Four<\/h6>/);
  assert.match(out, /<h6>Five<\/h6>/);
  assert.match(out, /<h6>Six<\/h6>/);
  assert.doesNotMatch(out, /<h[12][\s>]/);
});

test('raw HTML is escaped, dangerous links refused', () => {
  const out = renderMarkdown('Hello <script>alert(1)</script> <b>bold</b>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1))');
  assert.doesNotMatch(out, /<script/);
  assert.doesNotMatch(out, /<b>/);
  assert.doesNotMatch(out, /<img/);
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(out, /href="javascript:/);
});

test('links: linkify and rel="noopener noreferrer"', () => {
  const out = renderMarkdown('See https://example.com and [docs](https://example.org/a?b=1&c=2).');
  assert.match(out, /<a href="https:\/\/example.com" rel="noopener noreferrer">https:\/\/example.com<\/a>/);
  assert.match(out, /<a href="https:\/\/example.org\/a\?b=1&amp;c=2" rel="noopener noreferrer">docs<\/a>/);
  assert.doesNotMatch(out, /target=/);
});

test('code blocks, lists and tables are rendered', () => {
  const out = renderMarkdown('- a\n- b\n\n```js\nconst x = "<b>";\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  assert.match(out, /<ul>\s*<li>a<\/li>/);
  assert.match(out, /<pre><code class="language-js">const x = &quot;&lt;b&gt;&quot;;/);
  assert.match(out, /<table>/);
});

test('code blocks: details, label, line count, copy and download buttons (steps 18, 21)', () => {
  const out = renderMarkdown('```python extra\nprint("<b>")\n```\n', { code: codeOptions(fr, { highlight: false }) });
  assert.match(out, /<details class="code-block" open>\s*<summary><span class="code-label">Code python, 1 ligne<\/span><\/summary>/);
  assert.match(out, /<div class="code-actions"><button type="button" class="code-copy-button" aria-label="Copier le code python">Copier<\/button> <button type="button" class="code-download-button" data-filename="code-1.py" aria-label="Télécharger le code python \(code-1.py\)">Télécharger<\/button><\/div>\s*<pre><code class="language-python">print\(&quot;&lt;b&gt;&quot;\)/);
  assert.ok(!out.includes('role="text"'), 'no role without highlighting');
  assert.ok(out.indexOf('code-actions') < out.indexOf('<pre>'), 'buttons before the code');
  assert.ok(out.indexOf('</summary>') < out.indexOf('<button'), 'no button inside the summary');

  const none = renderMarkdown('```\nx\ny\n```\n\n    indented\n', { code: codeOptions(en, {}, 'message-3-code') });
  assert.match(none, /<span class="code-label">Code, 2 lines<\/span>/);
  assert.match(none, /<span class="code-label">Code, 1 line<\/span>/);
  assert.match(none, /aria-label="Copy code">Copy</);
  assert.match(none, /data-filename="message-3-code-1.txt" aria-label="Download code \(message-3-code-1.txt\)"/);
  assert.match(none, /data-filename="message-3-code-2.txt"/, 'numbered per message');

  const hostile = renderMarkdown('```"><img/src=x> "a.js<x>\nx\n```\n', { code: codeOptions(en) });
  assert.ok(!hostile.includes('<img') && !hostile.includes('<x>'), 'info string escaped');
  assert.match(hostile, /Code &quot;&gt;&lt;img\/src=x&gt;, 1 line/);

  assert.ok(!renderMarkdown('```js\nx\n```\n').includes('code-block'), 'not asked: plain block');
  assert.equal(codeLanguage('  rust  foo'), 'rust');
  assert.equal(codeLanguage(''), null);
});

test('code blocks: open threshold (step 21)', () => {
  const block = (n) => '```\n' + Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n```\n';
  assert.match(renderMarkdown(block(20), { code: codeOptions(en) }), /<details class="code-block" open>/);
  assert.match(renderMarkdown(block(21), { code: codeOptions(en) }), /<details class="code-block">\s*<summary><span class="code-label">Code, 21 lines/);
  assert.match(renderMarkdown(block(3), { code: codeOptions(en, { openLines: 2 }) }), /<details class="code-block">/);
  assert.match(renderMarkdown(block(1), { code: codeOptions(en, { openLines: 0 }) }), /<details class="code-block">/, '0 = always collapsed');
  assert.equal(lineCount('a\nb\n'), 2);
  assert.equal(lineCount('a'), 1);
  assert.equal(lineCount(''), 0);
});

test('code blocks: file name from the info string (step 21)', () => {
  assert.equal(codeFileName('python hello.py'), 'hello.py');
  assert.equal(codeFileName('python file=hello.py'), 'hello.py');
  assert.equal(codeFileName('js filename="app.min.js"'), 'app.min.js');
  assert.equal(codeFileName('python extra'), null, 'not a file name');
  assert.equal(codeFileName('sh ../etc/passwd'), null, 'no path');
  assert.equal(codeFileName('sh .bashrc'), null, 'no leading dot');
  assert.equal(codeFileName('python'), null);
  assert.equal(safeFileName('a\b.txt'), null);
  assert.equal(codeExtension('Python'), 'py');
  assert.equal(codeExtension('powershell'), 'ps1');
  assert.equal(codeExtension('unknown-lang'), 'txt');
  assert.equal(codeExtension(null), 'txt');
  const out = renderMarkdown('```python hello.py\nprint(1)\n```\n', { code: codeOptions(en) });
  assert.match(out, /Code python \(hello.py\), 1 line/);
  assert.match(out, /data-filename="hello.py" aria-label="Download python code \(hello.py\)"/);
});

test('code blocks: syntax highlighting (step 21)', () => {
  const out = renderMarkdown('```js\nconst a = "<b>"; // c\n```\n', { code: codeOptions(en) });
  assert.match(out, /<pre><code class="language-js hljs" role="text"><span class="hljs-keyword">const<\/span> a = <span class="hljs-string">&quot;&lt;b&gt;&quot;<\/span>;/);
  assert.ok(!out.includes('<b>'), 'content escaped');
  const unknown = renderMarkdown('```nosuchlang\n<b>x</b>\n```\n', { code: codeOptions(en) });
  assert.match(unknown, /<code class="language-nosuchlang">&lt;b&gt;x&lt;\/b&gt;/);
  assert.ok(!unknown.includes('role="text"'));
  const off = renderMarkdown('```js\nconst a;\n```\n', { code: codeOptions(en, { highlight: false }) });
  assert.match(off, /<code class="language-js">const a;/);
  const indented = renderMarkdown('    const a;\n', { code: codeOptions(en) });
  assert.ok(!indented.includes('hljs'), 'no language: not highlighted');
});

test('messages and reasoning get code blocks; buttons blocks keep theirs', () => {
  const user = String(renderMessage(en, { role: 'user', content: '```js\nlet a;\n```', date: '2026-01-01T00:00:00Z' }, 0));
  assert.match(user, /Code js, 1 line/);
  assert.match(user, /data-filename="message-1-code-1.js"/);
  const assistant = String(renderMessage(en, {
    role: 'assistant', date: '2026-01-01T00:00:00Z',
    raw: { role: 'assistant', content: '```buttons\nYes\n```', reasoning: '```sql\nselect 1\n```' },
  }, 1, { code: { openLines: 0, highlight: false } }));
  assert.match(assistant, /class="suggested-replies"/);
  assert.match(assistant, /<div class="suggested-replies-source"><details class="code-block">[\s\S]*Code buttons/);
  assert.match(assistant, /<div class="reasoning-content markdown"><details class="code-block">[\s\S]*Code sql/);
  assert.match(assistant, /data-filename="message-2-reasoning-code-1.sql"/);
  assert.ok(!assistant.includes('hljs'), 'display options passed');
});

test('date format follows the regional variant of the browser', () => {
  assert.equal(detectFormatLocale('fr', 'fr-CH, fr;q=0.9, en;q=0.8'), 'fr-CH');
  assert.equal(detectFormatLocale('fr', 'en-US, fr;q=0.5'), 'fr');
  assert.equal(detectFormatLocale('en', 'fr-CH, en-GB;q=0.9'), 'en-GB');
  assert.equal(detectFormatLocale('en', 'not a tag!!, en;q=0.1'), 'en');
  assert.equal(detectFormatLocale('fr', undefined), 'fr');
  // Local time zone of the server: only the shape is checked.
  assert.match(formatDate(frCH, '2026-11-27T10:05:00.000Z'), /^\d\d\.\d\d\.2026 \d\d:\d\d$/);
  assert.match(formatDate(fr, '2026-11-27T10:05:00.000Z'), /^\d\d\/\d\d\/2026 \d\d:\d\d$/);
  assert.equal(formatDate(en, 'nope'), null);
});

test('recent dates are relative: today, yesterday, weekday up to 6 days back', () => {
  // Local dates (server time zone), built from local components.
  const now = new Date(2026, 10, 27, 18, 0); // Friday 27 November 2026, 18:00
  const at = (day, h, m) => new Date(2026, 10, day, h, m).toISOString();
  const ctx = ctxFor('fr', 'fr-CH', now);
  assert.equal(formatDate(ctx, at(27, 17, 43)), "aujourd'hui 17:43");
  assert.equal(formatDate(ctx, at(27, 0, 5)), "aujourd'hui 00:05");
  assert.equal(formatDate(ctx, at(26, 19, 11)), 'hier 19:11');
  assert.equal(formatDate(ctx, at(25, 8, 0)), 'mercredi 08:00');
  assert.equal(formatDate(ctx, at(21, 13, 38)), 'samedi 13:38', '6 days back: weekday');
  assert.equal(formatDate(ctx, at(20, 13, 38)), '20.11.2026 13:38', '7 days back (same weekday as today): full date');
  assert.equal(formatDate(ctx, at(28, 9, 0)), '28.11.2026 09:00', 'future: full date');
  const enCtx = ctxFor('en', 'en', now);
  assert.match(formatDate(enCtx, at(26, 19, 11)), /^yesterday 07:11 PM$/);
  assert.match(formatDate(enCtx, at(23, 9, 30)), /^Monday 09:30 AM$/);
  // In a heading.
  const out = String(renderMessage(ctx, { role: 'user', content: 'x', date: at(26, 19, 11) }, 0));
  assert.match(out, />1\. Votre message, hier 19:11<\/h2>/);
});

test('user message: numbered heading with date, Markdown with line breaks, details', () => {
  const out = String(renderMessage(frCH, { role: 'user', content: '**gras** <b>x</b>\nligne 2', date: '2026-11-27T10:05:00.000Z' }, 2));
  assert.match(out, /<div class="message message-user" id="message-2" data-index="2" data-role="user" data-source="\*\*gras\*\* &lt;b&gt;x&lt;\/b&gt;\nligne 2">/);
  assert.match(out, /<h2 id="message-2-heading" tabindex="-1">3\. Votre message, \d\d\.\d\d\.2026 \d\d:\d\d<\/h2>/);
  assert.match(out, /<div class="message-content markdown"><p><strong>gras<\/strong> &lt;b&gt;x&lt;\/b&gt;<br>\nligne 2<\/p>/);
  assert.match(out, /<details class="message-details">\s*<summary>Détails du message 3<\/summary>\s*<div class="message-actions"><button type="button" class="copy-button">Copier<\/button>\s*<\/div>\s*<\/details>/);
  assert.doesNotMatch(out, /branch-form/, 'no conversation id: no branch form');
  const withId = String(renderMessage(frCH, { role: 'user', content: 'x', date: '2026-11-27T10:05:00.000Z' }, 2, { conversationId: 'abc' }));
  assert.match(withId, /<form class="branch-form" method="post" action="\/c\/abc\/branch"><input type="hidden" name="index" value="2"><button type="submit" class="branch-button">Créer une branche à partir du message 3<\/button><\/form>/);
  assert.doesNotMatch(out, /message-stats|message-info/);
});

const answer = {
  role: 'assistant',
  date: '2026-11-27T10:06:00.000Z',
  raw: { role: 'assistant', content: '# Title\n\nSome **bold** text.\nSame paragraph.', reasoning: 'I *think* so.' },
  model: 'mock/model-a',
  provider: 'MockProvider',
  systemPromptName: 'Helper <1>',
  usage: {
    prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290,
    prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 20 },
    cost: 0.000123456,
  },
  cost: 0.000123456,
  durationMs: 3270,
};

test('assistant message: Markdown, reasoning before the answer, stats in the details', () => {
  const out = String(renderMessage(en, answer, 1));
  assert.match(out, /<h2 id="message-1-heading" tabindex="-1">2\. Assistant, \d\d\/\d\d\/2026, \d\d:\d\d [AP]M<\/h2>/);
  assert.match(out, /<h3>Title<\/h3>/);
  assert.match(out, /<p>Some <strong>bold<\/strong> text.\nSame paragraph.<\/p>/, 'no forced line breaks');
  const reasoningAt = out.indexOf('<details class="reasoning">');
  assert.ok(reasoningAt > 0 && reasoningAt < out.indexOf('<h3>Title'), 'reasoning before the answer');
  assert.match(out, /<details class="reasoning">\s*<summary>Reasoning<\/summary>\s*<div class="reasoning-content markdown"><p>I <em>think<\/em> so.<\/p>/);
  assert.doesNotMatch(out, /<details[^>]* open/);
  const details = out.slice(out.indexOf('<details class="message-details">'));
  assert.ok(details.indexOf('<details') === 0 && out.indexOf('<h3>Title') < out.indexOf('<details class="message-details">'), 'details after the content');
  assert.match(details, /<summary>Details of message 2<\/summary>/);
  assert.match(details, /<button type="button" class="copy-button">Copy<\/button>/);
  assert.match(details, /<p class="message-info">Model: mock\/model-a \(provider: MockProvider\)<\/p>/);
  assert.match(details, /<p class="message-info">System prompt: Helper &lt;1&gt;<\/p>/);
  assert.match(details, /<ul class="message-stats">\s*<li>Tokens: 1,234 in, 56 out, 1,000 cached, 20 reasoning<\/li>\s*<li>Cost: \$0.000123<\/li>\s*<li>Time: 3.3 s<\/li>\s*<\/ul>/);
  assert.match(out, /data-source="# Title\n\nSome \*\*bold\*\* text.\nSame paragraph."/);
});

test('assistant message: French formatting, reasoning hidden by option', () => {
  const out = String(renderMessage(fr, answer, 1, { showReasoning: false }));
  assert.doesNotMatch(out, /class="reasoning/);
  assert.match(out, /<li>Jetons : 1\s234 en entrée, 56 en sortie, 1\s000 en cache, 20 de raisonnement<\/li>/);
  assert.match(out, /<li>Coût : 0,000123/);
  assert.match(out, /<li>Durée : 3,3 s<\/li>/);
});

test('stats: only available values', () => {
  assert.deepEqual(messageStats(en, { role: 'assistant', raw: { content: 'x' } }), { info: [], list: [] });
  assert.deepEqual(messageStats(en, { role: 'assistant', model: 'm', usage: { prompt_tokens: 5, completion_tokens: 2 }, cost: 0 }), {
    info: ['Model: m'], list: ['Tokens: 5 in, 2 out', `Cost: ${formatCost(en, 0)}`],
  });
  assert.match(formatCost(en, 0), /^\$0/);
  assert.doesNotMatch(String(renderMessage(en, { role: 'assistant', raw: { content: 'x' } }, 0)), /message-stats/);
});

test('reasoning text from reasoning_details when reasoning is absent', () => {
  assert.equal(reasoningText({ raw: { content: 'x', reasoning_details: [{ type: 'reasoning.summary', summary: 'S' }, { type: 'reasoning.text', text: 'T' }] } }), 'S\n\nT');
  assert.equal(reasoningText({ raw: { content: 'x', reasoning: '  ' } }), null);
  assert.equal(reasoningText({ role: 'user', content: 'x' }), null);
});

// Tool loop (step 25): one displayed message per exchange.
const call = (id, name, args = {}) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const toolLoop = [
  { role: 'user', content: 'Update my notes', date: '2026-11-27T10:00:00.000Z' },
  {
    role: 'assistant', date: '2026-11-27T10:00:01.000Z', model: 'm1', raw: { content: 'Let me look.', reasoning: 'First think.', tool_calls: [call('a', 'list_files'), call('b', 'read_file', { name: 'notes.md' })] },
    usage: { prompt_tokens: 100, completion_tokens: 10 }, cost: 0.001, durationMs: 1000, firstTokenMs: 300,
  },
  { role: 'tool', tool_call_id: 'a', content: '{}', tool: { name: 'list_files', action: { tool: 'list_files', count: 2 } } },
  { role: 'tool', tool_call_id: 'b', content: '{}', tool: { name: 'read_file', action: { tool: 'read_file', file: 'notes.md', from: 1, to: 40, total: 120 } } },
  {
    role: 'assistant', date: '2026-11-27T10:00:03.000Z', model: 'm1', raw: { content: '', tool_calls: [call('c', 'edit_file')] },
    usage: { prompt_tokens: 200, completion_tokens: 20 }, cost: 0.002, durationMs: 500,
  },
  { role: 'tool', tool_call_id: 'c', content: 'Error: …', tool: { name: 'edit_file', action: { tool: 'edit_file', file: 'plan.md', error: 'text_not_found' }, error: true } },
  {
    role: 'assistant', date: '2026-11-27T10:00:05.000Z', model: 'm2', provider: 'P', raw: { content: 'Done: notes updated.' },
    usage: { prompt_tokens: 300, completion_tokens: 30 }, cost: 0.003, durationMs: 700,
  },
  { role: 'user', content: 'Thanks' },
];

test('display groups: a user message alone, an answer with its tool rounds together', () => {
  assert.deepEqual(displayGroups(toolLoop), [{ start: 0, end: 1 }, { start: 1, end: 7 }, { start: 7, end: 8 }]);
  assert.deepEqual(displayGroups([]), []);
  assert.deepEqual(displayGroups([{ role: 'user' }, { role: 'user' }]), [{ start: 0, end: 1 }, { start: 1, end: 2 }]);
  const plain = { role: 'assistant', raw: { content: 'x' } };
  assert.equal(groupMessage([plain]), plain, 'a plain answer is displayed as stored');

  const merged = groupMessage(toolLoop.slice(1, 7));
  assert.equal(merged.raw.content, 'Let me look.\n\nDone: notes updated.');
  assert.equal(merged.raw.reasoning, 'First think.');
  assert.equal(merged.raw.tool_calls, undefined);
  assert.equal(merged.model, 'm2', 'model of the final answer');
  assert.equal(merged.requests, 3);
  assert.equal(merged.cost, 0.006);
  assert.equal(merged.durationMs, 2200);
  assert.equal(merged.firstTokenMs, 300);
  assert.equal(merged.usage.prompt_tokens, 600);
  assert.equal(merged.usage.completion_tokens, 60);
  assert.equal(merged.actions.length, 3);
  assert.equal(merged.unfinished, false);
  assert.equal(groupMessage(toolLoop.slice(1, 6)).unfinished, true, 'ends with a tool result: no final answer');

  const out = renderMessages(en, toolLoop, 0, 3, { perPage: 20, conversationId: '00000000-0000-4000-8000-000000000000' }).map(String);
  assert.equal(out.length, 3);
  assert.match(out[1], /<h2 id="message-1-heading" tabindex="-1">2\. Assistant, /);
  assert.match(out[1], /<details class="tool-actions" id="message-1-actions">\s*<summary>Actions \(3\)<\/summary>/);
  assert.ok(out[1].includes('<li>Listed the files (2)</li>'));
  assert.ok(out[1].includes('<li>Read notes.md, lines 1 to 40 of 120</li>'));
  assert.ok(out[1].includes('<li class="action-failed">Edit of plan.md failed: text not found</li>'));
  assert.ok(out[1].indexOf('tool-actions') < out[1].indexOf('message-content'), 'actions before the content');
  assert.ok(out[1].includes('<li>Requests: 3 (tool rounds)</li>'));
  assert.ok(out[1].includes('<input type="hidden" name="index" value="1">'), 'branch form: display index');
  assert.match(out[2], /<h2 id="message-2-heading" tabindex="-1">3\. Your message/);

  const unfinished = renderMessages(en, toolLoop.slice(0, 6), 0, 2, {}).map(String);
  assert.ok(unfinished[1].includes('No final answer'));
  const running = renderMessages(en, toolLoop.slice(0, 6), 0, 2, { inProgress: true }).map(String);
  assert.ok(!running[1].includes('No final answer'), 'not while the loop runs');
});

test('action lines, localised', () => {
  assert.equal(actionText(en, { tool: 'write_file', file: 'a.md', size: 2048, created: true }), 'Created a.md (2 kB)');
  assert.equal(actionText(fr, { tool: 'edit_file', file: 'a.md', count: 3 }), 'Modification de a.md (3 remplacements)');
  assert.equal(actionText(en, { tool: 'edit_file', file: 'a.md', error: 'not_unique', count: 3 }), 'Edit of a.md failed: text found 3 times');
  assert.equal(actionText(en, { tool: 'rename_file', file: 'a.md', newFile: 'b.md' }), 'Renamed a.md to b.md');
  assert.equal(actionText(en, { tool: 'search_files', query: 'x', count: 50, more: true }), 'Searched for “x”: more than 50 results');
  assert.equal(actionText(en, { tool: 'hack', error: 'unknown_tool' }), 'Unknown action hack failed: unknown tool');
  assert.equal(actionText(fr, { tool: 'get_datetime' }), 'Date et heure obtenues');
});
