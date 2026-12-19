// Tool loop (step 25), with the mock and the app: workspace tools in write /
// read / none modes, model without tools, rounds stored and displayed as
// one message, round limit, stop between rounds, error after a round,
// branch, totals, inherited setting, streamed tool calls, standard mode.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { conversationTotals } from '../server/totals.js';
import { displayCount } from '../server/views/messages.js';
import { DEFAULT_WORKSPACE } from '../server/workspace.js';
import { tempStorage, testConfig } from './helpers.js';

let mock;
const mockLog = [];
const apps = [];

// Models in memory: "mock/no-tools" does not support tools, the others do.
const modelOf = (id) => (id === 'mock/no-tools'
  ? { id, name: id, tools: false, supportedParameters: ['temperature'] }
  : { id, name: id, tools: true, supportedParameters: ['tools', 'temperature', 'max_tokens'] });
const models = {
  peek: ({ model }) => modelOf(model),
  get: async ({ model }) => modelOf(model),
  load: async () => ({ models: [modelOf('openrouter/free'), modelOf('mock/no-tools')], unavailable: [] }),
  labelOf: ({ model }) => model,
};

async function startApp(extra = {}) {
  const { storage } = await tempStorage();
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto', stream: false, titleModel: null,
    ...extra,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 5000 });
  const events = [];
  const waiters = [];
  const broadcasts = [];
  const notify = (id, build) => {
    const msg = build({ t: (k, p) => `${k}${p ? JSON.stringify(p) : ''}`, locale: 'en', formatLocale: 'en' });
    events.push(msg);
    for (const w of [...waiters]) {
      if (w.match(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  };
  const chat = createChat({ config, storage, jobs, llm, notify, models, notifyAll: (m) => broadcasts.push(m) });
  const server = http.createServer(createApp({ config, storage, jobs, chat, models }));
  const wsApi = setupWebSocket(server, { config, storage, jobs, chat, models });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const app = {
    config, storage, chat, jobs, events, broadcasts, server, wsApi,
    waitFor(types, conversationId, timeoutMs = 5000) {
      const list = [].concat(types);
      const match = (m) => list.includes(m.type) && m.conversationId === conversationId;
      const found = events.find(match);
      if (found) {
        events.splice(events.indexOf(found), 1);
        return Promise.resolve(found);
      }
      return new Promise((resolve, reject) => {
        const w = { match, resolve: (m) => { events.splice(events.indexOf(m), 1); resolve(m); } };
        waiters.push(w);
        setTimeout(() => {
          if (waiters.includes(w)) {
            waiters.splice(waiters.indexOf(w), 1);
            reject(new Error(`no ${list.join('/')}`));
          }
        }, timeoutMs).unref();
      });
    },
    async page(path) {
      const res = await fetch(`${base}${path}`, { headers: { 'Accept-Language': 'en' } });
      return res.text();
    },
    /** New conversation with these settings, then send `text`. */
    async start(text, settings = {}) {
      await chat.updateSettings(null, settings);
      return (await chat.send({ conversationId: null, text })).conversation.id;
    },
  };
  apps.push(app);
  return app;
}

/** Chat request bodies seen by the mock since index `from` (verbose log). */
function bodiesSince(from) {
  return mockLog.slice(from).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((b) => Array.isArray(b.messages));
}

let app;

before(async () => {
  mock = createMockServer({ delay: 5, slow: 300, chunkDelay: 1, log: (line) => mockLog.push(line), verbose: true });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  app = await startApp();
});

after(() => {
  for (const a of apps) {
    a.wsApi.close();
    a.server.close();
  }
  mock.close();
});

test('write mode: tool calls run, rounds stored, one displayed answer with its actions', async () => {
  const from = mockLog.length;
  const id = await app.start('Please #tool-write #tool-read notes.md', { workspaceAccess: 'write' });
  const round = await app.waitFor('round', id);
  assert.equal(round.index, 1, 'display index of the answer');
  assert.equal(round.messageCount, 2);
  assert.equal(round.storedCount, 4);
  assert.ok(round.html.includes('<summary>actions.title{&quot;n&quot;:2}</summary>'));
  const answer = await app.waitFor('answer', id);
  assert.equal(answer.index, 1);
  assert.equal(answer.messageCount, 2);
  assert.equal(answer.storedCount, 5);

  const stored = await app.storage.getConversation(id);
  assert.deepEqual(stored.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
  const [, first, written, read, final] = stored.messages;
  assert.deepEqual(first.raw.tool_calls.map((c) => c.function.name), ['write_file', 'read_file']);
  assert.equal(written.tool_call_id, first.raw.tool_calls[0].id);
  assert.deepEqual(written.tool.action, { tool: 'write_file', file: 'notes.md', size: 36, created: true });
  assert.equal(read.tool.action.tool, 'read_file');
  assert.match(read.content, /Written by the mock model/);
  assert.match(final.raw.content, /after 2 tool results/);
  assert.equal(stored.settings.workspaceAccess, 'write');

  // Requests: tools and the workspace paragraph sent; the second one
  // carries the assistant tool calls and the results.
  const [req1, req2] = bodiesSince(from);
  assert.equal(req1.tools.length, 9);
  assert.equal(req1.tool_choice, undefined);
  assert.match(req1.messages[0].content, /persistent workspace/);
  assert.equal(req2.messages.at(-3).role, 'assistant');
  assert.equal(req2.messages.at(-3).tool_calls.length, 2);
  assert.deepEqual(req2.messages.at(-1), { role: 'tool', tool_call_id: read.tool_call_id, content: read.content });
  assert.ok(!('tool' in req2.messages.at(-1)), 'our metadata is not sent');
  assert.ok(!stored.systemPrompt, 'the workspace paragraph is not stored');

  assert.equal((await app.chat.workspace.readText(DEFAULT_WORKSPACE, 'notes.md')).text.trim(), '# Notes\n\nWritten by the mock model.');
  assert.ok(app.broadcasts.some((m) => m.type === 'workspace' && m.action === 'write' && m.name === 'notes.md'), 'workspace notification');

  // Page: one H2 for the answer, the actions, pagination of displayed messages.
  const page = await app.page(`/c/${id}`);
  assert.equal((page.match(/<h2 id="message-\d+-heading"/g) ?? []).length, 2);
  assert.match(page, /<summary>Actions \(2\)<\/summary>/);
  assert.ok(page.includes('<li>Created notes.md (36 bytes)</li>'));
  assert.match(page, /data-message-count="2" data-stored-count="5"/);
  assert.match(page, /<li>Requests: 2 \(tool rounds\)<\/li>/);

  // Next turns: append, edit, rename, then delete; search and date.
  await app.chat.send({ conversationId: id, text: '#tool-append #tool-edit #tool-rename notes.md plan.md' });
  await app.waitFor('answer', id);
  assert.equal((await app.chat.workspace.readText(DEFAULT_WORKSPACE, 'plan.md')).text, '# Notes\n\nEdited by the mock model.\n\nAppended by the mock model.\n');
  await app.chat.send({ conversationId: id, text: '#tool-search #tool-date #tool-delete plan.md' });
  await app.waitFor('answer', id);
  const last = (await app.storage.getConversation(id)).messages.filter((m) => m.role === 'tool').slice(-3);
  assert.deepEqual(last.map((m) => m.tool.action.tool), ['search_files', 'get_datetime', 'delete_file']);
  assert.match(last[0].content, /"count":2/);
  assert.deepEqual(await app.chat.workspace.list(DEFAULT_WORKSPACE), []);
  const conversation = await app.storage.getConversation(id);
  assert.equal(displayCount(conversation.messages), 6);
  const totals = conversationTotals(conversation.messages);
  assert.equal(totals.answers, 3);
  assert.equal(totals.requests, 6);
});

test('read mode lists, searches and reads only; none mode and a model without tools get no tools', async () => {
  await app.chat.workspace.write(DEFAULT_WORKSPACE, 'memo.md', 'A mock memo');
  let from = mockLog.length;
  const readId = await app.start('#tool-write #tool-list #tool-read memo.md', { workspaceAccess: 'read' });
  await app.waitFor('answer', readId);
  const [first] = bodiesSince(from);
  assert.deepEqual(first.tools.map((t) => t.function.name), ['list_files', 'read_file', 'search_files', 'get_datetime']);
  assert.match(first.messages[0].content, /only read/);
  const tools = (await app.storage.getConversation(readId)).messages.filter((m) => m.role === 'tool');
  assert.deepEqual(tools.map((m) => m.tool.name), ['list_files', 'read_file'], 'write_file not offered, not called');
  assert.equal((await app.chat.workspace.readText(DEFAULT_WORKSPACE, 'memo.md')).text, 'A mock memo');

  from = mockLog.length;
  const noneId = await app.start('#tool-list', { workspaceAccess: 'none' });
  const none = await app.waitFor('answer', noneId);
  assert.equal(none.storedCount, 2);
  const [plain] = bodiesSince(from);
  assert.equal(plain.tools, undefined);
  assert.ok(!plain.messages.some((m) => m.role === 'system'), 'no workspace paragraph');

  from = mockLog.length;
  const noToolsId = await app.start('#tool-list', { workspaceAccess: 'write', model: 'mock/no-tools' });
  await app.waitFor('answer', noToolsId);
  assert.equal(bodiesSince(from)[0].tools, undefined);
  const settings = (await app.storage.getConversation(noToolsId)).settings;
  assert.equal(settings.workspaceAccess, 'write', 'stored value kept');
  await app.chat.updateSettings(null, { model: 'openrouter/free', workspaceAccess: 'none' });
});

test('new conversations inherit the access setting', async () => {
  await app.chat.updateSettings(null, { workspaceAccess: 'read' });
  const { conversation } = await app.chat.send({ conversationId: null, text: 'hello' });
  assert.equal(conversation.settings.workspaceAccess, 'read');
  await app.waitFor('answer', conversation.id);
  await app.chat.updateSettings(conversation.id, { workspaceAccess: 'write' });
  assert.equal((await app.chat.newConversationSettings()).workspaceAccess, 'write', 'last used setting');
});

test('round limit: the last request asks for a text answer (tool_choice none)', async () => {
  const limited = await startApp({ maxToolRounds: 3 });
  const from = mockLog.length;
  const id = await limited.start('#tool-loop forever', { workspaceAccess: 'read' });
  const answer = await limited.waitFor('answer', id);
  assert.equal(answer.index, 1);
  const bodies = bodiesSince(from);
  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies.map((b) => b.tool_choice ?? null), [null, null, 'none']);
  const stored = await limited.storage.getConversation(id);
  assert.deepEqual(stored.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  assert.match(stored.messages.at(-1).raw.content, /tool_choice: none/);
});

test('stop between rounds keeps the question and the rounds; the next request is valid', async () => {
  const id = await app.start('#tool-loop #slow', { workspaceAccess: 'read' });
  await app.waitFor('round', id);
  assert.equal(app.chat.stop(id), true);
  const stopped = await app.waitFor(['stopped', 'error'], id);
  assert.equal(stopped.type, 'stopped');
  assert.equal(stopped.removedIndex, null);
  assert.equal(stopped.text, null, 'nothing goes back to the prompt');
  assert.equal(stopped.index, 1);
  assert.match(stopped.groupHtml, /message\.noFinalAnswer/);
  const stored = await app.storage.getConversation(id);
  assert.equal(stored.messages[0].role, 'user');
  assert.equal(stored.messages.at(-1).role, 'tool', 'ends with a tool result');
  // Displayed again: not repaired as an interrupted request.
  const page = await app.page(`/c/${id}`);
  assert.match(page, /No final answer/);
  assert.equal((await app.storage.getConversation(id)).messages.length, stored.messages.length);

  const from = mockLog.length;
  await app.chat.send({ conversationId: id, text: 'continue' });
  const answer = await app.waitFor('answer', id);
  assert.equal(answer.index, 3);
  const [body] = bodiesSince(from);
  assert.deepEqual(body.messages.slice(-2).map((m) => m.role), ['tool', 'user']);
});

test('error after a finished round keeps the rounds; error before any round removes the question', async () => {
  const id = await app.start('#tool-list #tool-fail', { workspaceAccess: 'read' });
  await app.waitFor('round', id);
  const error = await app.waitFor(['error', 'answer'], id);
  assert.equal(error.type, 'error');
  assert.equal(error.removedIndex, null);
  assert.equal(error.text, null);
  assert.ok(error.html && error.groupHtml);
  assert.deepEqual((await app.storage.getConversation(id)).messages.map((m) => m.role), ['user', 'assistant', 'tool']);

  const early = await app.start('#tool-list #error500', { workspaceAccess: 'read' });
  const failed = await app.waitFor(['error', 'answer'], early);
  assert.equal(failed.type, 'error');
  assert.equal(failed.removedIndex, 0);
  assert.equal(failed.text, '#tool-list #error500');
  assert.deepEqual((await app.storage.getConversation(early)).messages, []);
});

test('bad tool arguments give an error result the model sees, not a crash', async () => {
  const id = await app.start('#tool-error', { workspaceAccess: 'write' });
  await app.waitFor('answer', id);
  const tool = (await app.storage.getConversation(id)).messages.find((m) => m.role === 'tool');
  assert.equal(tool.tool.error, true);
  assert.match(tool.content, /^Error: Invalid JSON arguments/);
  assert.match((await app.page(`/c/${id}`)), /Writing broken.md failed: invalid arguments|failed: invalid arguments/);
});

test('branch copies an answer with all its rounds (display index)', async () => {
  const id = await app.start('#tool-list again', { workspaceAccess: 'read' });
  await app.waitFor('answer', id);
  await app.chat.send({ conversationId: id, text: 'second' });
  await app.waitFor('answer', id);
  const { conversation } = await app.chat.branch(id, 1);
  assert.deepEqual(conversation.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(displayCount(conversation.messages), 2);
});

test('streamed tool calls are rebuilt; standard assistant messages keep tool_calls and tool_call_id', async () => {
  const streamed = await startApp({ stream: true, assistantMessages: 'standard', sessionIdField: null });
  const from = mockLog.length;
  const id = await streamed.start('#tool-write #tool-read stream.md #strict', { workspaceAccess: 'write' });
  const answer = await streamed.waitFor(['answer', 'error'], id);
  assert.equal(answer.type, 'answer', answer.html);
  const stored = await streamed.storage.getConversation(id);
  const calls = stored.messages[1].raw.tool_calls;
  assert.deepEqual(calls.map((c) => [c.type, c.function.name, JSON.parse(c.function.arguments).name]), [['function', 'write_file', 'stream.md'], ['function', 'read_file', 'stream.md']]);
  assert.equal(stored.messages[1].finishReason, 'tool_calls');
  const second = bodiesSince(from)[1];
  const assistant = second.messages.find((m) => m.role === 'assistant');
  assert.deepEqual(Object.keys(assistant).sort(), ['content', 'role', 'tool_calls']);
  assert.deepEqual(Object.keys(second.messages.at(-1)).sort(), ['content', 'role', 'tool_call_id']);
  await streamed.chat.workspace.remove(DEFAULT_WORKSPACE, 'stream.md');
});

test('progressive display: after a tool round the answer in progress continues message N (no heading)', async () => {
  const live = await startApp({ stream: true, streamToBrowser: true, streamToBrowserIntervalMs: 1 });
  const id = await live.start('#tool-list #long', { workspaceAccess: 'read' });
  const round = await live.waitFor('round', id);
  assert.equal(round.index, 1);
  const partial = await live.waitFor('partial', id);
  assert.equal(partial.index, 1);
  assert.equal(partial.continued, true);
  const html = live.chat.liveAnswer(id, { t: (k) => k, locale: 'en' }, 'html');
  if (html) {
    assert.ok(String(html.html).includes('data-continued="true"'));
    assert.ok(!String(html.html).includes('<h2'), 'no heading of its own');
  }
  const answer = await live.waitFor('answer', id);
  assert.equal(answer.index, 1);
});
