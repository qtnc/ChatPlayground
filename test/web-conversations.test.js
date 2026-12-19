// Step 27: OpenRouter server tools (web search / fetch, date), web
// citations, conversation tools, the web / conversations access settings.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createMockServer } from '../mock/server.js';
import { createApp } from '../server/app.js';
import { setupWebSocket } from '../server/ws.js';
import { JobManager } from '../server/jobs.js';
import { createLlmClient, buildRequestBody } from '../server/llm.js';
import { createChat } from '../server/chat.js';
import { serverToolsEnabled, loadConfig, ConfigError } from '../server/config.js';
import {
  toolNames, toolDefinitions, toolsPrompt, normalizeAccess, accessOf, createToolRunner, serverToolDefinitions,
} from '../server/tools.js';
import { extractCitations } from '../server/citations.js';
import { StreamAccumulator, SseParser } from '../server/stream.js';
import { groupMessage, renderMessage, messageStats, actionText, serverToolActions } from '../server/views/messages.js';
import { availableParameters, effectiveSettings, parseParametersForm } from '../server/parameters.js';
import { parametersForm, parametersSummary } from '../server/views/parameters.js';
import { createI18n } from '../server/i18n.js';
import { tempStorage, testConfig } from './helpers.js';
import os from 'node:os';
import path from 'node:path';

const LF = String.fromCharCode(10);
const keyCtx = { t: (k, p) => `${k}${p ? JSON.stringify(p) : ''}`, locale: 'en', formatLocale: 'en' };

// ---- configuration ----

test('serverToolsEnabled: auto = OpenRouter host only; true / false force it', () => {
  assert.equal(serverToolsEnabled({ baseUrl: 'https://openrouter.ai/api/v1/' }), true);
  assert.equal(serverToolsEnabled({ baseUrl: 'https://eu.openrouter.ai/api/v1/', serverTools: 'auto' }), true);
  assert.equal(serverToolsEnabled({ baseUrl: 'https://api.groq.com/openai/v1/' }), false);
  assert.equal(serverToolsEnabled({ baseUrl: 'http://127.0.0.1:3001/v1/' }), false);
  assert.equal(serverToolsEnabled({ baseUrl: 'http://127.0.0.1:3001/v1/', serverTools: true }), true);
  assert.equal(serverToolsEnabled({ baseUrl: 'https://openrouter.ai/api/v1/', serverTools: false }), false);
  assert.equal(serverToolsEnabled(null), false, 'provider not available');
});

test('config: server tool options validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpg-cfg-'));
  const load = ({ serverTools = 'auto', ...extra }) => {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      providers: [{ name: 'P', baseUrl: 'http://x.test/v1/', serverTools }], defaultModel: { provider: 'P', model: 'm' }, ...extra,
    }));
    return loadConfig({ rootDir: dir }).config;
  };
  const c = load({});
  assert.equal(c.providers[0].serverTools, 'auto');
  assert.equal(c.webSearchEngine, null);
  assert.equal(c.webSearchMaxResults, 5);
  assert.equal(c.webFetchEngine, 'openrouter');
  assert.equal(c.maxServerToolCalls, 10);
  assert.equal(load({ serverTools: false, webSearchEngine: 'parallel', webFetchEngine: null }).webSearchEngine, 'parallel');
  assert.throws(() => load({ serverTools: 'yes' }), ConfigError);
  assert.throws(() => load({ webSearchEngine: 'google' }), ConfigError);
  assert.throws(() => load({ webSearchMaxResults: 26 }), ConfigError);
  assert.throws(() => load({ webFetchEngine: 'bing' }), ConfigError);
  assert.throws(() => load({ maxServerToolCalls: 31 }), ConfigError);
});

// ---- tools offered ----

test('toolNames / toolDefinitions: accesses combined, date as soon as one access is given', () => {
  assert.deepEqual(toolNames('none'), []);
  assert.deepEqual(toolNames({ conversations: true }), ['get_datetime', 'list_conversations', 'search_conversations', 'read_conversation', 'rename_conversation']);
  assert.deepEqual(toolNames({ conversations: true, serverTools: true }), ['list_conversations', 'search_conversations', 'read_conversation', 'rename_conversation'], 'openrouter:datetime instead');
  assert.deepEqual(toolNames({ web: true }), [], 'web needs server tools');
  assert.equal(toolDefinitions({ web: true }), null);
  assert.equal(normalizeAccess({ web: true }).web, false);
  assert.deepEqual(toolNames({ workspace: 'read', serverTools: true }), ['list_files', 'read_file', 'search_files']);

  const defs = toolDefinitions({ workspace: 'none', web: true, serverTools: true }, { webSearchMaxResults: 3, webSearchEngine: 'parallel', webFetchEngine: 'openrouter' });
  assert.deepEqual(defs.map((t) => t.type), ['openrouter:datetime', 'openrouter:web_search', 'openrouter:web_fetch']);
  assert.match(defs[0].parameters.timezone, /\S/);
  assert.deepEqual(defs[1].parameters, { max_results: 3, engine: 'parallel' });
  assert.deepEqual(defs[2].parameters, { engine: 'openrouter' });
  // Defaults: OpenRouter's search engine choice, free fetch engine.
  const plain = serverToolDefinitions({ web: true, serverTools: true });
  assert.deepEqual(plain[1].parameters, { max_results: 5 });
  assert.deepEqual(plain[2].parameters, { engine: 'openrouter' });
  assert.deepEqual(serverToolDefinitions({ web: true, serverTools: true }, { webFetchEngine: null })[2], { type: 'openrouter:web_fetch' });
  assert.deepEqual(serverToolDefinitions({ conversations: true, serverTools: true }).map((t) => t.type), ['openrouter:datetime']);
  assert.deepEqual(serverToolDefinitions({ serverTools: true }), [], 'no access: nothing');

  const settings = { workspaceAccess: 'write', webAccess: true, conversationsAccess: true };
  assert.deepEqual(accessOf(settings, false), { workspace: 'write', web: false, conversations: true, serverTools: false });
  assert.deepEqual(accessOf(settings, true), { workspace: 'write', web: true, conversations: true, serverTools: true });

  assert.equal(toolsPrompt('none'), '');
  assert.match(toolsPrompt({ conversations: true }), /past conversations/);
  assert.match(toolsPrompt({ web: true, serverTools: true }), /search the web/);
  assert.match(toolsPrompt({ workspace: 'read', conversations: true }), /persistent workspace[\s\S]*past conversations/);
});

test('buildRequestBody: max_tool_calls only with server tools', () => {
  const base = { model: 'm', messages: [{ role: 'user', content: 'hi' }], systemPrompt: null, maxToolCalls: 4 };
  const fn = [{ type: 'function', function: { name: 'list_files', parameters: {} } }];
  assert.equal(buildRequestBody({ ...base, tools: fn }).max_tool_calls, undefined);
  const body = buildRequestBody({ ...base, tools: [...fn, { type: 'openrouter:datetime' }] });
  assert.equal(body.max_tool_calls, 4);
  assert.equal(body.tools[1].type, 'openrouter:datetime');
  assert.equal(buildRequestBody({ ...base, maxToolCalls: null, tools: [{ type: 'openrouter:datetime' }] }).max_tool_calls, undefined);
});

// ---- citations ----

test('extractCitations: url_citation kept apart, other annotations stay in raw', () => {
  const cite = (url, title) => ({ type: 'url_citation', url_citation: { url, title, content: 'long excerpt', start_index: 0, end_index: 0 } });
  const raw = {
    role: 'assistant',
    content: 'x',
    annotations: [
      cite('https://a.example/1', `First${LF}  page`), cite('https://a.example/1', 'dup'), cite('javascript:alert(1)', 'bad'),
      cite('https://b.example/', ''), { type: 'file', file: { hash: 'h', name: 'doc.pdf' } },
    ],
  };
  const { raw: out, citations } = extractCitations(raw);
  assert.deepEqual(citations, [{ url: 'https://a.example/1', title: 'First page' }, { url: 'https://b.example/', title: '' }]);
  assert.deepEqual(out.annotations, [{ type: 'file', file: { hash: 'h', name: 'doc.pdf' } }]);
  assert.equal(raw.annotations.length, 5, 'input not changed');
  const only = extractCitations({ role: 'assistant', content: 'y', annotations: [cite('https://c.example/', 'C')] });
  assert.ok(!('annotations' in only.raw));
  assert.deepEqual(extractCitations({ content: 'z' }), { raw: { content: 'z' }, citations: [] });
});

test('real streamed answer with server tools: annotations and server usage reassembled', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('../mock/fixtures/servertools-stream.real.json', import.meta.url), 'utf8'));
  const parser = new SseParser();
  const acc = new StreamAccumulator();
  for (const e of [...parser.feed(fixture.sse), ...parser.end()]) {
    if (e.type === 'data' && e.data !== '[DONE]') acc.add(JSON.parse(e.data));
  }
  const r = acc.result();
  assert.equal(r.finishReason, 'stop');
  assert.equal(r.message.annotations.length, 3);
  assert.deepEqual(r.usage.server_tool_use_details, { web_search_requests: 1, tool_calls_requested: 2, tool_calls_executed: 2 });
  const { citations } = extractCitations(r.message);
  assert.equal(citations[0].url, 'https://currentnodelts.com/');
  assert.deepEqual(serverToolActions([{ role: 'assistant', usage: r.usage }]), [{ tool: 'web_search', count: 1 }, { tool: 'server_tools', count: 1 }]);
});

// ---- display ----

test('display: server tool actions, web searches stat, sources list', () => {
  const answer = {
    role: 'assistant', date: '2026-12-02T10:00:00.000Z', raw: { role: 'assistant', content: 'Found it.' },
    usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.006, server_tool_use_details: { web_search_requests: 2, tool_calls_requested: 3, tool_calls_executed: 3 } },
    citations: [{ url: 'https://a.example/x?y=1&z=2', title: 'A <b>page</b>' }, { url: 'https://www.b.example/docs/', title: '' }],
  };
  const shown = groupMessage([answer]);
  assert.deepEqual(shown.actions, [{ tool: 'web_search', count: 2 }, { tool: 'server_tools', count: 1 }]);
  assert.ok(messageStats(keyCtx, shown).list.includes('stats.webSearches{"n":"2"}'));
  const htmlText = String(renderMessage(keyCtx, shown, 1));
  assert.match(htmlText, /<summary>actions.title\{&quot;n&quot;:2\}<\/summary>/);
  assert.ok(htmlText.includes('<p id="message-1-sources" class="sources-title">sources.title{&quot;n&quot;:2}</p>'));
  assert.ok(htmlText.includes('<ul aria-labelledby="message-1-sources">'));
  assert.ok(htmlText.includes('<a href="https://a.example/x?y=1&amp;z=2" rel="noopener noreferrer">A &lt;b&gt;page&lt;/b&gt;</a> (a.example)'));
  assert.ok(htmlText.includes('<a href="https://www.b.example/docs/" rel="noopener noreferrer">www.b.example/docs/</a></li>'));
  assert.ok(!htmlText.includes('target='));
  // Sources come after the content, before the details.
  assert.ok(htmlText.indexOf('message-content') < htmlText.indexOf('message-sources'));
  assert.ok(htmlText.indexOf('message-sources') < htmlText.indexOf('message-details'));

  // Plain answer without server tools: unchanged object.
  const plain = { role: 'assistant', raw: { content: 'x' }, usage: { prompt_tokens: 1 } };
  assert.equal(groupMessage([plain]), plain);

  // Tool loop: function actions first, then server actions summed; citations merged.
  const round = { role: 'assistant', raw: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_conversations', arguments: '{}' } }] }, usage: { server_tool_use_details: { web_search_requests: 1, tool_calls_executed: 1 } }, citations: [{ url: 'https://a.example/', title: 'A' }] };
  const result = { role: 'tool', tool_call_id: 'c1', content: '{}', tool: { name: 'list_conversations', action: { tool: 'list_conversations', count: 2, total: 2 } } };
  const final = { role: 'assistant', raw: { content: 'done' }, usage: { server_tool_use_details: { web_search_requests: 1, tool_calls_executed: 2 } }, citations: [{ url: 'https://a.example/', title: 'A' }, { url: 'https://c.example/', title: 'C' }] };
  const group = groupMessage([round, result, final]);
  assert.deepEqual(group.actions, [{ tool: 'list_conversations', count: 2, total: 2 }, { tool: 'web_search', count: 2 }, { tool: 'server_tools', count: 1 }]);
  assert.deepEqual(group.citations.map((c) => c.url), ['https://a.example/', 'https://c.example/']);
  assert.equal(group.usage.server_tool_use_details.web_search_requests, 2);
});

test('actionText: conversation and web actions in both languages', async () => {
  const i18n = createI18n();
  await i18n.load?.();
  for (const locale of ['en', 'fr']) {
    const ctx = { t: (k, p) => i18n.t(locale, k, p), locale, formatLocale: locale };
    const lines = [
      { tool: 'list_conversations', count: 3, total: 7 },
      { tool: 'search_conversations', query: 'plan', count: 2 },
      { tool: 'search_conversations', query: 'plan', count: 50, more: true },
      { tool: 'read_conversation', title: 'Trip', from: 1, to: 4, total: 4 },
      { tool: 'read_conversation', title: 'Empty', from: 0, to: 0, total: 0 },
      { tool: 'rename_conversation', title: 'New title' },
      { tool: 'web_search', count: 1 },
      { tool: 'web_search', count: 3 },
      { tool: 'server_tools', count: 2 },
      { tool: 'read_conversation', error: 'conversation_not_found' },
      { tool: 'rename_conversation', error: 'too_long' },
    ].map((a) => actionText(ctx, a));
    for (const line of lines) assert.ok(!/actions\./.test(line), `${locale}: ${line}`);
    if (locale === 'en') {
      assert.equal(lines[0], 'Listed the conversations (3 of 7)');
      assert.equal(lines[3], 'Read the conversation “Trip”, messages 1 to 4 of 4');
      assert.equal(lines[5], 'Renamed this conversation to “New title”');
      assert.equal(lines[6], 'Searched the web');
      assert.equal(lines[7], 'Searched the web (3 searches)');
      assert.equal(lines[9], 'Reading a conversation failed: conversation not found');
    }
  }
});

// ---- parameters ----

const toolsModel = { id: 'm', tools: true, supportedParameters: ['tools', 'temperature'] };
const plainModel = { id: 'p', tools: false, supportedParameters: ['temperature'] };

test('parameters: web offered only with server tools and a tools model; conversations with a tools model', () => {
  assert.equal(availableParameters(toolsModel).web, false);
  assert.equal(availableParameters(toolsModel, { serverTools: true }).web, true);
  assert.equal(availableParameters(plainModel, { serverTools: true }).web, false);

  const settings = { workspaceAccess: 'none', webAccess: true, conversationsAccess: true };
  assert.equal(effectiveSettings(settings, toolsModel).webAccess, false, 'no server tools');
  assert.equal(effectiveSettings(settings, toolsModel, { serverTools: true }).webAccess, true);
  assert.equal(effectiveSettings(settings, toolsModel).conversationsAccess, true);
  assert.equal(effectiveSettings(settings, plainModel, { serverTools: true }).conversationsAccess, false);
  assert.equal(effectiveSettings({}, toolsModel).conversationsAccess, false);

  const form = (body, features) => parseParametersForm({ temperature: '', workspaceAccess: 'none', ...body }, toolsModel, features);
  assert.deepEqual(form({ webAccess: 'yes', conversationsAccess: 'yes' }, { serverTools: true }).patch, { temperature: null, workspaceAccess: 'none', webAccess: true, conversationsAccess: true });
  assert.deepEqual(form({ webAccess: 'yes', conversationsAccess: 'no' }).patch, { temperature: null, workspaceAccess: 'none', conversationsAccess: false }, 'web not offered: kept');
  assert.equal(form({ conversationsAccess: 'maybe' }).errors.conversationsAccess, 'invalid_access');
  assert.equal(form({ webAccess: 'x' }, { serverTools: true }).errors.webAccess, 'invalid_access');
  assert.equal(parseParametersForm({ conversationsAccess: 'yes' }, plainModel).patch.conversationsAccess, undefined);
});

test('parameters form and summary: Web and Conversations groups', () => {
  const opts = { settings: { workspaceAccess: 'read', webAccess: true, conversationsAccess: false }, model: toolsModel, modelName: 'M', action: '/parameters', returnUrl: '/' };
  const withWeb = String(parametersForm(keyCtx, { ...opts, features: { serverTools: true } }));
  assert.match(withWeb, /<legend>parameters.web<\/legend>/);
  assert.match(withWeb, /<input type="radio" id="param-web-1" name="webAccess" value="yes" checked>/);
  assert.match(withWeb, /<input type="radio" id="param-conversations-0" name="conversationsAccess" value="no" checked>/);
  assert.match(withWeb, /aria-describedby="param-web-help"/);
  assert.ok(withWeb.indexOf('parameters.workspace<') < withWeb.indexOf('parameters.web<'));
  assert.ok(withWeb.indexOf('parameters.web<') < withWeb.indexOf('parameters.conversations<'));

  const noWeb = String(parametersForm(keyCtx, opts));
  assert.ok(!noWeb.includes('name="webAccess"'));
  assert.match(noWeb, /parameters.notSupported\{&quot;list&quot;:&quot;[^&]*parameters.web&quot;\}/);
  assert.ok(noWeb.includes('name="conversationsAccess"'));

  const errors = String(parametersForm(keyCtx, { ...opts, features: { serverTools: true }, values: { conversationsAccess: 'x' }, errors: { conversationsAccess: 'invalid_access' } }));
  assert.match(errors, /<p id="param-conversations-error" class="field-error">parameters.error.yesNo<\/p>/);
  assert.match(errors, /aria-describedby="param-conversations-error param-conversations-help"/);

  const summary = parametersSummary(keyCtx, { workspaceAccess: 'read', webAccess: true, conversationsAccess: true }, toolsModel, { serverTools: true });
  assert.match(summary, /parameters.summary.workspace.read, parameters.summary.web, parameters.summary.conversations/);
  assert.ok(!parametersSummary(keyCtx, { webAccess: true }, toolsModel).includes('summary.web'));
});

// ---- conversation tools (runner) ----

test('conversation tools: list, search, read, rename, errors', async () => {
  const { storage } = await tempStorage();
  const mk = async (id, title, texts, updatedAt) => {
    const messages = texts.map((content, i) => (i % 2 === 0
      ? { role: 'user', content, date: updatedAt }
      : { role: 'assistant', raw: { role: 'assistant', content }, date: updatedAt }));
    await storage.saveConversation({ id, title, createdAt: updatedAt, updatedAt, settings: {}, messages });
  };
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  await mk(ids[0], 'Trip to Scotland', ['Plan a trip', 'Here is a **plan**: day 1 Edinburgh.', 'And the budget?', 'About 900 pounds.'], '2026-12-01T10:00:00.000Z');
  await mk(ids[1], 'Recipes', ['A soup recipe', 'Leek soup.'], '2026-12-02T10:00:00.000Z');
  await mk(ids[2], 'Long one', ['x'.repeat(300), 'y'.repeat(300)], '2026-11-30T10:00:00.000Z');
  const renames = [];
  const runner = createToolRunner({
    workspace: null,
    config: { maxSearchResults: 2, maxToolReadChars: 500, maxTitleLength: 20 },
    conversations: {
      list: (o) => storage.listConversations(o),
      get: (id) => storage.getConversation(id),
      rename: async (id, title) => {
        if (title.length > 20) throw Object.assign(new Error('too long'), { code: 'too_long' });
        renames.push([id, title]);
        return { conversation: { id, title } };
      },
    },
  });
  const access = { conversations: true };
  const call = (name, args) => runner.run({ id: 'c', function: { name, arguments: JSON.stringify(args) } }, { access, conversationId: ids[1] });

  let r = await call('list_conversations', {});
  let out = JSON.parse(r.content);
  assert.deepEqual(out.conversations.map((c) => c.title), ['Recipes', 'Trip to Scotland']);
  assert.equal(out.conversations[0].current, true);
  assert.equal(out.total, 3);
  assert.match(out.note, /page 2/);
  assert.deepEqual(r.action, { tool: 'list_conversations', page: 1, count: 2, total: 3 });
  out = JSON.parse((await call('list_conversations', { page: 2 })).content);
  assert.deepEqual(out.conversations.map((c) => c.id), [ids[2]]);
  assert.equal((await call('list_conversations', { page: 5 })).error, true);

  r = await call('search_conversations', { query: 'PLAN' });
  out = JSON.parse(r.content);
  assert.deepEqual(out.matches.map((m) => [m.title, m.message, m.role]), [['Trip to Scotland', 1, 'user'], ['Trip to Scotland', 2, 'assistant']]);
  assert.equal(out.matches[1].text, 'Here is a **plan**: day 1 Edinburgh.');
  assert.equal(r.action.count, 2);
  out = JSON.parse((await call('search_conversations', { query: 'o' })).content);
  assert.equal(out.count, 2);
  assert.match(out.note, /first 2 matches/);
  out = JSON.parse((await call('search_conversations', { query: 'recipes' })).content);
  assert.deepEqual(out.matches[0], { id: ids[1], title: 'Recipes', inTitle: true, current: true });
  assert.equal((await call('search_conversations', { query: '' })).error, true);

  r = await call('read_conversation', { id: ids[0], offset: 2, limit: 2 });
  out = JSON.parse(r.content);
  assert.deepEqual(out.messages.map((m) => [m.number, m.role, m.text]), [[2, 'assistant', 'Here is a **plan**: day 1 Edinburgh.'], [3, 'user', 'And the budget?']]);
  assert.equal(out.totalMessages, 4);
  assert.match(out.note, /offset 4/);
  assert.deepEqual(r.action, { tool: 'read_conversation', title: 'Trip to Scotland', from: 2, to: 3, total: 4 });
  out = JSON.parse((await call('read_conversation', { id: ids[2] })).content);
  assert.equal(out.messages.length, 1, 'output limit: 500 characters');
  assert.match(out.note, /Output limited/);
  r = await call('read_conversation', { id: '../secret' });
  assert.equal(r.error, true);
  assert.equal(r.action.error, 'conversation_not_found');
  assert.equal((await call('read_conversation', { id: ids[0], offset: 9 })).error, true);

  r = await call('rename_conversation', { title: 'Soups' });
  assert.deepEqual(renames, [[ids[1], 'Soups']]);
  assert.deepEqual(r.action, { tool: 'rename_conversation', title: 'Soups' });
  r = await call('rename_conversation', { title: 'A much too long title for this' });
  assert.equal(r.error, true);
  assert.equal(r.action.error, 'too_long');
  assert.match(r.content, /20 characters/);

  // Without the access the tools are refused.
  const refused = await runner.run({ id: 'c', function: { name: 'list_conversations', arguments: '{}' } }, { access: 'read', conversationId: ids[1] });
  assert.equal(refused.action.error, 'not_allowed');
});

// ---- with the mock and the app ----

let mock;
const mockLog = [];
const servers = [];
const modelOf = (id) => ({ id, name: id, tools: true, supportedParameters: ['tools', 'temperature', 'max_tokens'] });
const models = { peek: ({ model }) => modelOf(model), get: async ({ model }) => modelOf(model), load: async () => ({ models: [modelOf('openrouter/free')], unavailable: [] }), labelOf: ({ model }) => model };

async function startApp(extra = {}) {
  const { storage } = await tempStorage();
  const config = testConfig({
    baseUrl: `http://127.0.0.1:${mock.address().port}/v1/`,
    defaultModel: 'openrouter/free', extraBody: {}, extraHeaders: {},
    requestTimeoutSeconds: 300, messagesPerPage: 20, conversationsPerPage: 25,
    titleWords: 3, focusOnAnswer: 'auto', stream: true, titleModel: null, serverTools: true,
    ...extra,
  });
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 5000 });
  const events = [];
  const notify = (id, build) => events.push(build(keyCtx));
  const chat = createChat({ config, storage, jobs, llm, notify, models });
  const server = http.createServer(createApp({ config, storage, jobs, chat, models }));
  const wsApi = setupWebSocket(server, { config, storage, jobs, chat, models });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push({ server, wsApi });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    storage, chat, events,
    async waitFor(type, id) {
      for (let i = 0; i < 500; i++) {
        const found = events.find((m) => m.type === type && m.conversationId === id);
        if (found) {
          events.splice(events.indexOf(found), 1);
          return found;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`no ${type}`);
    },
    async page(p) {
      return (await fetch(`${base}${p}`, { headers: { 'Accept-Language': 'en' } })).text();
    },
    async start(text, settings = {}) {
      await chat.updateSettings(null, settings);
      return (await chat.send({ conversationId: null, text })).conversation.id;
    },
  };
}

const bodiesSince = (from) => mockLog.slice(from).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((b) => Array.isArray(b.messages));

before(async () => {
  mock = createMockServer({ delay: 5, slow: 300, chunkDelay: 1, log: (line) => mockLog.push(line), verbose: true });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
});

after(() => {
  for (const { server, wsApi } of servers) {
    wsApi.close();
    server.close();
  }
  mock.close();
});

test('web access: server tools sent, citations stored apart and shown, stats, totals cost', async () => {
  const app = await startApp({ maxServerToolCalls: 7, webSearchEngine: 'exa' });
  const from = mockLog.length;
  const id = await app.start('What is new? #web', { webAccess: true });
  await app.waitFor('answer', id);
  const [req] = bodiesSince(from);
  assert.deepEqual(req.tools.map((t) => t.type), ['openrouter:datetime', 'openrouter:web_search', 'openrouter:web_fetch']);
  assert.deepEqual(req.tools[1].parameters, { max_results: 5, engine: 'exa' });
  assert.equal(req.max_tool_calls, 7);
  assert.match(req.messages[0].content, /search the web/);

  const stored = await app.storage.getConversation(id);
  const answer = stored.messages[1];
  assert.equal(answer.citations.length, 3);
  assert.deepEqual(answer.citations[2], { url: 'https://www.example.net/news/third', title: '' });
  assert.ok(!('annotations' in answer.raw), 'excerpts not stored');
  assert.deepEqual(answer.usage.server_tool_use_details, { web_search_requests: 1, tool_calls_requested: 2, tool_calls_executed: 2 });

  const page = await app.page(`/c/${id}`);
  assert.match(page, /<p id="message-1-sources" class="sources-title">Sources \(3\)<\/p>/);
  assert.ok(page.includes('<a href="https://example.com/mock-search/first" rel="noopener noreferrer">First mock search result</a> (example.com)'));
  assert.match(page, /<summary>Actions \(2\)<\/summary>/);
  assert.ok(page.includes('<li>Searched the web</li>'));
  assert.ok(page.includes('<li>Other OpenRouter tool calls (date, reading web pages): 1</li>'));
  assert.ok(page.includes('<li>Web searches: 1</li>'));
  assert.match(page, /Parameters: <span id="current-parameters">provider defaults; web<\/span>/);

  // Next turn: the citations are not re-sent.
  const next = mockLog.length;
  await app.chat.send({ conversationId: id, text: 'Thanks' });
  await app.waitFor('answer', id);
  const [req2] = bodiesSince(next);
  assert.ok(!('annotations' in req2.messages[2]));
});

test('server tools off: no web tools, get_datetime instead of openrouter:datetime', async () => {
  const app = await startApp({ serverTools: false });
  const from = mockLog.length;
  const id = await app.start('Hello #web', { webAccess: true, conversationsAccess: true });
  await app.waitFor('answer', id);
  const [req] = bodiesSince(from);
  assert.deepEqual(req.tools.map((t) => t.function?.name ?? t.type), ['get_datetime', 'list_conversations', 'search_conversations', 'read_conversation', 'rename_conversation']);
  assert.equal(req.max_tool_calls, undefined);
  const stored = await app.storage.getConversation(id);
  assert.equal(stored.settings.webAccess, true, 'stored value kept');
  assert.equal(stored.messages[1].citations, undefined);
});

test('no access: no tools at all', async () => {
  const app = await startApp();
  const from = mockLog.length;
  const id = await app.start('Hello #web');
  await app.waitFor('answer', id);
  const [req] = bodiesSince(from);
  assert.equal(req.tools, undefined);
  assert.equal(req.max_tool_calls, undefined);
});

test('conversation tools through the loop: read another conversation, rename the current one', async () => {
  const app = await startApp();
  const first = await app.start('Plan a mock trip');
  await app.waitFor('answer', first);
  const id = await app.start(`#tool-conv-list #tool-conv-search #tool-conv-read ${first} #tool-conv-rename`, { conversationsAccess: true });
  const renamed = await app.waitFor('renamed', id);
  assert.equal(renamed.title, 'Renamed by the mock');
  await app.waitFor('answer', id);
  const stored = await app.storage.getConversation(id);
  assert.equal(stored.title, 'Renamed by the mock');
  assert.equal(stored.titleSource, 'user', 'the automatic title never overwrites it');
  const tools = stored.messages.filter((m) => m.role === 'tool');
  assert.deepEqual(tools.map((m) => m.tool.name), ['list_conversations', 'search_conversations', 'read_conversation', 'rename_conversation']);
  assert.ok(tools.every((m) => !m.tool.error), JSON.stringify(tools.map((m) => m.content)));
  const read = JSON.parse(tools[2].content);
  assert.equal(read.id, first);
  assert.equal(read.messages[0].text, 'Plan a mock trip');
  const page = await app.page(`/c/${id}`);
  const start = page.indexOf('<details class="tool-actions"');
  const actions = page.slice(start, page.indexOf('</details>', start));
  assert.ok(actions.includes('<li>Renamed this conversation to “Renamed by the mock”</li>'), actions);
  assert.ok(actions.includes('<li>Read the conversation “Plan a mock…”, messages 1 to 2 of 2</li>'), actions);
  assert.match(page, /<h1[^>]*>Renamed by the mock<\/h1>/);
});
