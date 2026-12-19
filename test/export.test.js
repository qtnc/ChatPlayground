// Export of a conversation as Markdown (step 32).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { shiftHeadings, yamlString, exportDate, exportFileName } from '../server/export.js';
import { tempStorage, testConfig } from './helpers.js';

const lines = (...l) => l.join(String.fromCharCode(10));
const FENCE = '`'.repeat(3);

test('headings are shifted one level, capped at H6', () => {
  assert.equal(shiftHeadings(lines('# A', '', 'text #1', '## B ##', '##### E', '###### F', '#not')), lines('## A', '', 'text #1', '### B ##', '###### E', '###### F', '#not'));
  assert.equal(shiftHeadings(lines('> # Quote', '', '1. # Item')), lines('> ## Quote', '', '1. ## Item'));
});

test('underlined headings become # headings', () => {
  assert.equal(shiftHeadings(lines('Title', '===', '', 'Two', 'lines', '---', 'text')), lines('## Title', '', '### Two lines', 'text'));
  assert.equal(shiftHeadings(lines('1. 1', '   ---')), '1. ### 1');
  assert.equal(shiftHeadings(lines('In C#', '===')), '## In C# #');
  assert.equal(shiftHeadings(lines('text', '', '---', 'after')), lines('text', '', '---', 'after'), 'a rule is kept');
});

test('code blocks are untouched, and closed when left open', () => {
  const code = lines(`${FENCE}sh`, '# comment', FENCE, '', '    # indented');
  assert.equal(shiftHeadings(code), code);
  assert.equal(shiftHeadings(lines(`${FENCE}sh`, '# comment')), lines(`${FENCE}sh`, '# comment', FENCE));
  assert.equal(shiftHeadings(FENCE), lines(FENCE, FENCE));
});

test('YAML strings, dates and file names', () => {
  assert.equal(yamlString('a: "b" # c'), '"a: \\"b\\" # c"');
  assert.equal(yamlString(`a${String.fromCharCode(0x2028)}b`), '"a\\u2028b"');
  assert.equal(exportDate(new Date(2026, 11, 9, 4, 5, 6).toISOString()), '2026-12-09 04:05:06');
  assert.equal(exportDate('x'), null);
  assert.equal(exportFileName('TCP/IP: what?'), 'TCP-IP_ what_.md');
  assert.equal(exportFileName('con'), '_con.md');
  assert.equal(exportFileName('...'), 'file.md');
  assert.equal(exportFileName('x'.repeat(500)), `${'x'.repeat(100)}.md`);
  assert.doesNotThrow(() => encodeURIComponent(exportFileName(String.fromCharCode(0xd800))));
});

test('the export route returns the whole conversation', async () => {
  const { storage } = await tempStorage();
  const config = testConfig({ baseUrl: 'http://127.0.0.1:1/v1/', defaultModel: 'openrouter/free', messagesPerPage: 2 });
  const server = http.createServer(createApp({ config, storage }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const at = (s) => new Date(2026, 11, 19, 14, 0, s).toISOString();
    const id = randomUUID();
    const usage = { prompt_tokens: 100, completion_tokens: 20 };
    await storage.saveConversation({
      id, title: 'Été: "test"', createdAt: at(0), updatedAt: at(9),
      settings: { provider: 'Groq', model: 'some/model', temperature: 0.5 },
      systemPrompt: { id: 'p', name: 'Helper', content: '# Role\nYou are helpful.' },
      messages: [
        { role: 'user', content: 'Hello', date: at(0), attachments: [{ id: 'a', name: 'notes.txt', type: 'text/plain', size: 3, kind: 'text' }] },
        { role: 'assistant', date: at(2), raw: { role: 'assistant', content: 'Let me look.', reasoning: 'SECRET THOUGHT', tool_calls: [{ id: 't', type: 'function', function: { name: 'list_files', arguments: '{}' } }] }, model: 'some/model', providerName: 'Groq', usage, cost: 0.0000001 },
        { role: 'tool', tool_call_id: 't', content: 'TOOL OUTPUT', date: at(3), tool: { name: 'list_files', action: { tool: 'list_files', count: 1 } } },
        { role: 'assistant', date: at(4), raw: { role: 'assistant', content: '# Answer\nDone.' }, model: 'some/model', providerName: 'Groq', usage, cost: 0.25, citations: [{ url: 'https://example.com/a', title: 'A [page]' }] },
        { role: 'user', content: 'More', date: at(5) },
        { role: 'assistant', date: at(9), raw: { role: 'assistant', content: 'Par' }, incomplete: 'stopped' },
      ],
    });
    const res = await fetch(`${base}/c/${id}/export`, { headers: { 'Accept-Language': 'fr' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.equal(res.headers.get('content-disposition'), `attachment; filename*=UTF-8''${encodeURIComponent('Été_ _test_.md')}`);
    assert.equal(await res.text(), lines(
      '---', 'title: "Été: \\"test\\""', `id: "${id}"`, 'created: "2026-12-19 14:00:00"', 'updated: "2026-12-19 14:00:09"',
      `timeZone: "${Intl.DateTimeFormat().resolvedOptions().timeZone}"`, 'provider: "Groq"', 'model: "some/model"',
      'modelsUsed:', '  - "some/model, Groq"', 'systemPrompt: "Helper"', 'temperature: 0.5', 'messages: 4',
      'totalCost: 0.2500001', 'currency: "USD"', 'requestsWithUnknownCost: 1', 'promptTokens: 200', 'completionTokens: 40', 'contextSize: 120', '---',
      '', '# System prompt', '', '## Role', 'You are helpful.',
      '', '# User, 2026-12-19 14:00:00', '', 'Hello', '', '**Attached files:**', '', '- notes.txt (text/plain)',
      '', '# Assistant, 2026-12-19 14:00:04', '', 'Let me look.', '', '## Answer', 'Done.', '', '**Sources:**', '', '- [A \\[page\\]](<https://example.com/a>)',
      '', '# User, 2026-12-19 14:00:05', '', 'More',
      '', '# Assistant, 2026-12-19 14:00:09', '', 'Par', '', '*Incomplete answer: the request was stopped.*', '',
    ));
    assert.equal((await fetch(`${base}/c/${randomUUID()}/export`)).status, 404);
    assert.equal((await fetch(`${base}/c/nope/export`)).status, 404);
  } finally {
    server.close();
  }
});
