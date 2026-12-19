import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createMockServer } from '../mock/server.js';
import { createLlmClient, buildRequestBody, toUpstreamMessages, normalizeUsage, computeCost, LlmError } from '../server/llm.js';
import { JobManager, JobBusyError } from '../server/jobs.js';
import { testConfig } from './helpers.js';

let server;
let config;
const logged = [];

before(async () => {
  server = createMockServer({ delay: 5, slow: 2000, verbose: true, log: (line) => logged.push(line) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  config = testConfig({
    baseUrl: `http://127.0.0.1:${server.address().port}/v1/`,
    extraBody: { provider: { sort: 'price' }, temperature: 0.1 },
    extraHeaders: { 'X-Title': 'Test' },
    requestTimeoutSeconds: 300,
  });
});

after(() => server.close());

/** Last request body received by the mock (verbose log). */
function lastMockBody() {
  for (let i = logged.length - 1; i >= 0; i--) if (logged[i].startsWith('{')) return JSON.parse(logged[i]);
  return null;
}

const userMsg = (content) => ({ role: 'user', content, date: '2026-11-27T10:00:00.000Z' });

const stored = [
  userMsg('Hello'),
  {
    role: 'assistant', date: '2026-11-27T10:00:01.000Z', model: 'x', usage: { prompt_tokens: 1 }, cost: 0,
    raw: { role: 'assistant', content: 'Hi', refusal: null, reasoning: 'thinking', reasoning_details: [{ type: 'reasoning.text', text: 'thinking' }] },
  },
  userMsg('Again'),
];

test('upstream messages: system prompt, raw assistant messages, no metadata', () => {
  const up = toUpstreamMessages(stored, 'Be brief.');
  assert.deepEqual(up, [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hello' },
    stored[1].raw,
    { role: 'user', content: 'Again' },
  ]);
  assert.equal(toUpstreamMessages(stored, '   ').length, 3, 'blank system prompt omitted');
});

test('request body: settings mapping, session id, extraBody as base', () => {
  const body = buildRequestBody({
    model: 'm', messages: [userMsg('x')], sessionId: 'sid',
    settings: { temperature: 0.7, maxTokens: 500, reasoningEffort: 'low' },
    extraBody: { temperature: 1, reasoning: { exclude: false }, provider: { sort: 'price' } },
  });
  assert.equal(body.temperature, 0.7, 'explicit setting wins over extraBody');
  assert.equal(body.max_tokens, 500);
  assert.deepEqual(body.reasoning, { exclude: false, effort: 'low' });
  assert.equal(body.session_id, 'sid');
  assert.deepEqual(body.provider, { sort: 'price' });

  const defaults = buildRequestBody({ model: 'm', messages: [userMsg('x')], settings: { temperature: null, maxTokens: null, reasoningEffort: null } });
  assert.deepEqual(Object.keys(defaults).sort(), ['messages', 'model'], 'null settings = provider defaults');
});

test('compatibility: no session id, standard assistant messages, max_completion_tokens', () => {
  const settings = { temperature: null, maxTokens: 300, reasoningEffort: null };
  const base = { model: 'm', messages: stored, sessionId: 'sid', settings };

  const openrouter = buildRequestBody(base);
  assert.equal(openrouter.session_id, 'sid', 'default: session_id sent');
  assert.equal(openrouter.max_tokens, 300, 'default: max_tokens');
  assert.deepEqual(openrouter.messages[1], stored[1].raw, 'default: raw assistant message');

  const renamed = buildRequestBody({ ...base, compat: { sessionIdField: 'user' } });
  assert.equal(renamed.user, 'sid');
  assert.equal(renamed.session_id, undefined);

  for (const sessionIdField of [null, '']) {
    const body = buildRequestBody({ ...base, compat: { sessionIdField } });
    assert.ok(!('session_id' in body), `no session id with ${JSON.stringify(sessionIdField)}`);
  }

  const strict = buildRequestBody({ ...base, compat: { assistantMessages: 'standard', maxTokensField: 'max_completion_tokens' } });
  assert.deepEqual(strict.messages[1], { role: 'assistant', content: 'Hi' }, 'reasoning, reasoning_details, refusal removed');
  assert.equal(strict.max_completion_tokens, 300);
  assert.ok(!('max_tokens' in strict));
  assert.deepEqual(stored[1].raw.reasoning_details.length, 1, 'stored message unchanged');

  const toolCall = { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'f', arguments: '{}' } }], reasoning_content: 'x' };
  const withTools = buildRequestBody({ ...base, messages: [userMsg('x'), { role: 'assistant', raw: toolCall }], compat: { assistantMessages: 'standard' } });
  assert.deepEqual(withTools.messages[1], { role: 'assistant', content: '', tool_calls: toolCall.tool_calls }, 'tool calls kept, null content as empty string');
});

test('client sends the compatibility options of the config', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }), { status: 200 });
  };
  const config = testConfig({ baseUrl: 'http://x/v1/', extraBody: {}, extraHeaders: {}, requestTimeoutSeconds: 5, sessionIdField: null, assistantMessages: 'standard', maxTokensField: 'max_completion_tokens' });
  const client = createLlmClient({ config, getApiKey: () => null, fetchImpl });
  await client.complete({ model: 'm', messages: stored, sessionId: 'sid', settings: { maxTokens: 10 } });
  assert.ok(!('session_id' in sent));
  assert.equal(sent.max_completion_tokens, 10);
  assert.deepEqual(sent.messages[1], { role: 'assistant', content: 'Hi' });
});

test('usage normalisation and cost', () => {
  const usage = {
    prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200,
    prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 100 },
    completion_tokens_details: { reasoning_tokens: 50 },
  };
  assert.deepEqual(normalizeUsage(usage), {
    promptTokens: 1000, completionTokens: 200, totalTokens: 1200, cachedTokens: 600, cacheWriteTokens: 100, reasoningTokens: 50, cost: null,
  });
  assert.equal(normalizeUsage(null), null);
  assert.equal(computeCost({ ...usage, cost: 0.5 }, null), 0.5, 'provider cost wins');
  const pricing = { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000005', input_cache_write: '0.0000025' };
  const expected = 300 * 0.000002 + 600 * 0.0000005 + 100 * 0.0000025 + 200 * 0.00001;
  assert.ok(Math.abs(computeCost(usage, pricing) - expected) < 1e-12);
  assert.equal(computeCost(usage, null), null, 'unknown without pricing');
  assert.equal(computeCost({ prompt_tokens: 1 }, pricing), null, 'unknown without completion tokens');
});

test('complete() against the mock', async () => {
  const llm = createLlmClient({ config, getApiKey: () => null });
  const result = await llm.complete({ model: 'openrouter/free', messages: stored, systemPrompt: 'Be brief.', sessionId: 'abc', settings: { maxTokens: 100 } });
  assert.equal(result.model, 'mock/free-model-a:free');
  assert.equal(result.provider, 'Mock');
  assert.equal(result.finishReason, 'stop');
  assert.equal(result.message.role, 'assistant');
  assert.match(result.message.content, /Answer number 2/, 'second user turn (second mock template)');
  assert.equal(result.cost, 0);
  assert.ok(result.usage.prompt_tokens > 0);
  assert.ok(result.durationMs >= 0);

  const sent = lastMockBody();
  assert.equal(sent.messages.length, 4);
  assert.deepEqual(sent.messages[2], stored[1].raw, 'assistant message re-sent unchanged');
  assert.ok(!JSON.stringify(sent.messages).includes('"date"'), 'no metadata upstream');
  assert.equal(sent.session_id, 'abc');
  assert.equal(sent.max_tokens, 100);
  assert.equal(sent.temperature, 0.1, 'extraBody applied');
  assert.deepEqual(sent.provider, { sort: 'price' });
});

test('HTTP and provider errors', async () => {
  const llm = createLlmClient({ config, getApiKey: () => null });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#error429')] }), (err) => {
    assert.ok(err instanceof LlmError);
    assert.equal(err.kind, 'http');
    assert.equal(err.status, 429);
    assert.match(err.message, /Rate limit exceeded/);
    assert.equal(err.details.error.code, 429);
    return true;
  });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#error500')] }), { kind: 'http', status: 500 });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#error200')] }), { kind: 'provider', status: 502 });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#network')] }), { kind: 'network' });
});

test('abort and timeout', async () => {
  const llm = createLlmClient({ config, getApiKey: () => null, timeoutMs: 150 });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#timeout')] }), { kind: 'timeout' });

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#slow')] }, controller.signal), { kind: 'aborted' });
});

test('invalid responses; key sent as Bearer but never leaked in errors', async () => {
  const secret = 'sk-secret-123';
  let seenHeaders;
  const fakeFetch = (body, status = 200) => async (url, init) => {
    seenHeaders = init.headers;
    return new Response(body, { status });
  };
  const make = (fetchImpl) => createLlmClient({ config, getApiKey: () => secret, fetchImpl });

  await assert.rejects(make(fakeFetch('<html>oops</html>')).complete({ model: 'm', messages: [userMsg('x')] }), (err) => {
    assert.equal(err.kind, 'invalid_response');
    assert.equal(err.details, '<html>oops</html>');
    assert.ok(!JSON.stringify(err).includes(secret));
    return true;
  });
  assert.equal(seenHeaders.Authorization, `Bearer ${secret}`);
  assert.equal(seenHeaders['X-Title'], 'Test');

  await assert.rejects(make(fakeFetch('{"choices": []}')).complete({ model: 'm', messages: [userMsg('x')] }), { kind: 'invalid_response' });
  await assert.rejects(make(fakeFetch('Bad Gateway', 502)).complete({ model: 'm', messages: [userMsg('x')] }), (err) => {
    assert.equal(err.kind, 'http');
    assert.equal(err.status, 502);
    assert.equal(err.details, 'Bad Gateway');
    return true;
  });
});

test('jobs: one per conversation, events, stop', async () => {
  const jobs = new JobManager();
  const events = [];
  jobs.on('start', (e) => events.push(`start:${e.conversationId}`));
  jobs.on('end', (e) => events.push(`end:${e.conversationId}:${e.status}`));

  const done = jobs.start('a', async () => 42);
  assert.equal(jobs.isPending('a'), true);
  assert.ok(jobs.startedAt('a'));
  assert.throws(() => jobs.start('a', async () => 0), JobBusyError);
  assert.deepEqual(await done, { conversationId: 'a', status: 'done', result: 42 });
  assert.equal(jobs.isPending('a'), false);

  const failed = await jobs.start('b', async () => { throw new Error('boom'); });
  assert.equal(failed.status, 'error');
  assert.equal(failed.error.message, 'boom');

  const slow = jobs.start('c', (signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  assert.equal(jobs.stop('c'), true);
  assert.equal((await slow).status, 'stopped');
  assert.equal(jobs.stop('c'), false, 'nothing left to stop');

  assert.deepEqual(events, ['start:a', 'end:a:done', 'start:b', 'end:b:error', 'start:c', 'end:c:stopped']);
});

test('jobs with the real client: stop aborts the upstream request', async () => {
  const llm = createLlmClient({ config, getApiKey: () => null });
  const jobs = new JobManager();
  const pending = jobs.start('conv', (signal) => llm.complete({ model: 'm', messages: [userMsg('#slow')] }, signal));
  await new Promise((r) => setTimeout(r, 50));
  jobs.stop('conv');
  const end = await pending;
  assert.equal(end.status, 'stopped');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(logged.includes('[mock] -> client aborted'), 'mock saw the abort');
});
