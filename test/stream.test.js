// Server-side streaming (step 22): SSE parsing, delta reassembly, real
// captured streams, timeouts, stop / errors / partial answers, audio.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMockServer } from '../mock/server.js';
import { SseParser, StreamAccumulator, mergeDelta, hasOutput } from '../server/stream.js';
import { createLlmClient, buildRequestBody, toUpstreamMessages, LlmError } from '../server/llm.js';
import { pcm16ToWav, extractGenerated } from '../server/generated.js';
import { JobManager } from '../server/jobs.js';
import { createChat, requestModalities } from '../server/chat.js';
import { renderMessage } from '../server/views/messages.js';
import { tempStorage, testConfig } from './helpers.js';
import { createI18n } from '../server/i18n.js';

const LF = String.fromCharCode(10);
const CR = String.fromCharCode(13);

let mock;
let baseUrl;
const logged = [];

before(async () => {
  mock = createMockServer({ delay: 5, slow: 600, keepAlive: 50, chunkDelay: 5, verbose: true, log: (line) => logged.push(line) });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${mock.address().port}/v1/`;
});

after(() => mock.close());

function lastMockBody() {
  for (let i = logged.length - 1; i >= 0; i--) if (logged[i].startsWith('{')) return JSON.parse(logged[i]);
  return null;
}

const userMsg = (content) => ({ role: 'user', content, date: '2026-11-30T10:00:00.000Z' });
const configOf = (extra = {}) => testConfig({ baseUrl, extraBody: {}, extraHeaders: {}, requestTimeoutSeconds: 300, ...extra });

/** Parse an SSE text into a result, fed in pieces of `size` characters. */
function replay(sse, size) {
  const parser = new SseParser();
  const acc = new StreamAccumulator();
  const events = [];
  for (let i = 0; i < sse.length; i += size) events.push(...parser.feed(sse.slice(i, i + size)));
  events.push(...parser.end());
  let done = false;
  for (const e of events) {
    if (e.type !== 'data') continue;
    if (e.data === '[DONE]') done = true;
    else acc.add(JSON.parse(e.data));
  }
  return { done, result: acc.result(), events };
}

test('SSE parser: split lines, CRLF / CR, comments, multi-line data, unterminated end', () => {
  const p = new SseParser();
  assert.deepEqual(p.feed('data: {"a"'), []);
  assert.deepEqual(p.feed(`:1}${LF}`), []);
  assert.deepEqual(p.feed(LF), [{ type: 'data', data: '{"a":1}' }]);
  assert.deepEqual(p.feed(`: OPENROUTER PROCESSING${CR}${LF}${CR}${LF}`), [{ type: 'comment', text: 'OPENROUTER PROCESSING' }]);
  // A CR at the end of a piece may be the first half of CRLF.
  assert.deepEqual(p.feed(`data: x${CR}`), []);
  assert.deepEqual(p.feed(`${LF}data: y${CR}${CR}`), []);
  assert.deepEqual(p.feed(`event: message${LF}id: 3${LF}data:z${LF}${LF}`), [{ type: 'data', data: `x${LF}y` }, { type: 'data', data: 'z' }]);
  assert.deepEqual(p.feed('data: [DONE]'), []);
  assert.deepEqual(p.end(), [{ type: 'data', data: '[DONE]' }]);
});

test('reassembly rules: strings, indexed arrays, audio, stream-only fields, nulls', () => {
  const m = {};
  mergeDelta(m, { role: 'assistant', content: '', reasoning: 'a', channel: 'analysis', reasoning_details: [{ type: 'reasoning.text', text: 'a', format: 'x', index: 0 }] });
  mergeDelta(m, { content: 'Hel', reasoning: 'b', reasoning_details: [{ type: 'reasoning.text', text: 'b', index: 0 }, { type: 'reasoning.encrypted', data: 'ENC', index: 1 }] });
  mergeDelta(m, { content: 'lo', reasoning: null, reasoning_details: [{ type: 'reasoning.text', text: '', signature: 'SIG', index: 0 }] });
  mergeDelta(m, { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_files', arguments: '{"a"' } }] });
  mergeDelta(m, { tool_calls: [{ index: 0, function: { arguments: ':1}' } }, { index: 1, id: 'call_2', type: 'function', function: { name: 'x', arguments: '{}' } }] });
  mergeDelta(m, { images: [{ type: 'image_url', image_url: { url: 'data:a' } }] });
  mergeDelta(m, { images: [{ type: 'image_url', image_url: { url: 'data:b' } }] });
  mergeDelta(m, { audio: { id: 'au', data: 'AAAA', transcript: 'Hi ' } });
  mergeDelta(m, { audio: { data: 'BBBB', transcript: 'there', expires_at: 5 } });
  assert.equal(m.content, 'Hello');
  assert.equal(m.reasoning, 'ab');
  assert.ok(!('channel' in m), 'stream-only field dropped');
  assert.deepEqual(m.reasoning_details, [
    { type: 'reasoning.text', text: 'ab', format: 'x', index: 0, signature: 'SIG' },
    { type: 'reasoning.encrypted', data: 'ENC', index: 1 },
  ]);
  assert.deepEqual(m.tool_calls.map((c) => [c.id, c.function.name, c.function.arguments]), [['call_1', 'list_files', '{"a":1}'], ['call_2', 'x', '{}']]);
  assert.equal(m.images.length, 2);
  assert.deepEqual(m.audio, { id: 'au', data: 'AAAABBBB', transcript: 'Hi there', expires_at: 5 });

  const acc = new StreamAccumulator();
  acc.add({ id: 'g1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] }, 10);
  assert.equal(acc.hasOutput(), false, 'role-only delta is not output');
  acc.add({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '' } }] } }] }, 20);
  acc.add({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3 } }, 30);
  assert.equal(acc.firstOutputAt, 20);
  const r = acc.result();
  assert.equal(r.finishReason, 'tool_calls');
  assert.deepEqual(r.usage, { prompt_tokens: 3 });
  assert.ok(!('index' in r.message.tool_calls[0]), 'no index in the final tool calls');
  assert.equal(hasOutput({ content: '' }), false);
  assert.equal(hasOutput({ reasoning: 'x' }), true);
});

test('real captured streams replay to the shape of the non-streamed answers', () => {
  for (const [stream, plain] of [['chat-stream-success', 'chat-success'], ['groq-chat-stream-success', 'groq-chat-success']]) {
    const sse = JSON.parse(fs.readFileSync(new URL(`../mock/fixtures/${stream}.real.json`, import.meta.url), 'utf8')).sse;
    const reference = JSON.parse(fs.readFileSync(new URL(`../mock/fixtures/${plain}.real.json`, import.meta.url), 'utf8')).body;
    for (const size of [1, 7, 4096]) {
      const { done, result } = replay(sse, size);
      assert.ok(done, `${stream}: [DONE]`);
      assert.equal(result.finishReason, 'stop');
      assert.ok(result.usage.prompt_tokens > 0 && result.usage.completion_tokens > 0, `${stream}: usage`);
      assert.ok(result.message.content.includes('# Test'), `${stream}: content`);
      // Same message fields (refusal: null is not streamed), same types.
      const expected = Object.keys(reference.choices[0].message).filter((k) => reference.choices[0].message[k] !== null).sort();
      assert.deepEqual(Object.keys(result.message).sort(), expected, `${stream}: message keys`);
      for (const k of expected) assert.equal(typeof result.message[k], typeof reference.choices[0].message[k], `${stream}: ${k}`);
      if (result.message.reasoning_details) {
        assert.equal(result.message.reasoning_details.length, 1);
        assert.equal(result.message.reasoning_details[0].text, result.message.reasoning, 'reasoning_details text complete');
      }
    }
  }
});

test('request body: stream fields, extraBody cannot override them, audio only with an audio modality', () => {
  const base = { model: 'm', messages: [userMsg('x')], extraBody: { stream: true, stream_options: { x: 1 } } };
  const plain = buildRequestBody(base);
  assert.ok(!('stream' in plain) && !('stream_options' in plain), 'stream false removes extraBody stream');
  const streamed = buildRequestBody({ ...base, stream: true });
  assert.equal(streamed.stream, true);
  assert.deepEqual(streamed.stream_options, { include_usage: true });
  assert.ok(!('stream_options' in buildRequestBody({ ...base, stream: true, streamUsage: false })));
  const audio = { voice: 'alloy', format: 'pcm16' };
  assert.deepEqual(buildRequestBody({ ...base, modalities: ['text', 'audio'], audio }).audio, audio);
  assert.ok(!('audio' in buildRequestBody({ ...base, modalities: ['image', 'text'], audio })));
  const audioModel = { outputModalities: ['text', 'audio'] };
  assert.equal(requestModalities(audioModel), null, 'no audio without streaming');
  assert.deepEqual(requestModalities(audioModel, { audio: true }), ['text', 'audio']);
  assert.deepEqual(requestModalities({ outputModalities: ['image', 'text'] }, { audio: true }), ['image', 'text']);
});

test('streamed complete() against the mock: same answer as without streaming, time to first token', async () => {
  const streamed = await createLlmClient({ config: configOf(), getApiKey: () => null })
    .complete({ model: 'openrouter/free', messages: [userMsg('hello #reasoning #buttons')], sessionId: 's' });
  const sent = lastMockBody();
  assert.equal(sent.stream, true);
  assert.deepEqual(sent.stream_options, { include_usage: true });
  const plain = await createLlmClient({ config: configOf({ stream: false }), getApiKey: () => null })
    .complete({ model: 'openrouter/free', messages: [userMsg('hello #reasoning #buttons')], sessionId: 's2' });
  assert.ok(!('stream' in lastMockBody()));
  assert.equal(streamed.message.content, plain.message.content);
  assert.equal(streamed.message.reasoning, plain.message.reasoning);
  assert.deepEqual(streamed.message.reasoning_details, plain.message.reasoning_details);
  assert.equal(streamed.finishReason, 'stop');
  assert.equal(streamed.model, plain.model);
  assert.equal(streamed.usage.completion_tokens, plain.usage.completion_tokens);
  assert.equal(typeof streamed.firstTokenMs, 'number');
  assert.ok(streamed.firstTokenMs <= streamed.durationMs);
  assert.equal(plain.firstTokenMs, null);
});

test('inactivity timeout: a long stream with keep-alives succeeds, a stalled one fails', async () => {
  // #slow waits 600 ms (keep-alive every 50 ms): longer than the 200 ms inactivity timeout.
  const llm = createLlmClient({ config: configOf(), getApiKey: () => null, timeoutMs: 200 });
  const ok = await llm.complete({ model: 'm', messages: [userMsg('#slow')] });
  assert.ok(ok.durationMs > 200);
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#stall')] }), (err) => {
    assert.equal(err.kind, 'timeout');
    assert.match(err.message, /No data received/);
    assert.ok(err.partial?.message.content, 'partial answer attached');
    return true;
  });
  const capped = createLlmClient({ config: configOf(), getApiKey: () => null, timeoutMs: 200, maxRequestMs: 300 });
  await assert.rejects(capped.complete({ model: 'm', messages: [userMsg('#slow')] }), { kind: 'timeout', message: /not finished after/ });
});

test('stream errors: error event, cut connection, stop mid-stream keep the partial answer in the error', async () => {
  const llm = createLlmClient({ config: configOf(), getApiKey: () => null });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#streamerror')] }), (err) => {
    assert.ok(err instanceof LlmError);
    assert.equal(err.kind, 'provider');
    assert.equal(err.status, 502);
    assert.ok(err.partial.message.content.length > 0);
    assert.ok(!('partial' in err.toJSON()), 'never sent to the client');
    return true;
  });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#cut')] }), { kind: 'network', message: /interrupted/ });
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#error200')] }), (err) => err.kind === 'provider' && err.partial === null);
  await assert.rejects(llm.complete({ model: 'm', messages: [userMsg('#error429')] }), { kind: 'http', status: 429 });

  const controller = new AbortController();
  const pending = llm.complete({ model: 'm', messages: [userMsg('#slow #long')] }, controller.signal);
  // #slow: 600 ms wait, then a chunk every 25 ms.
  setTimeout(() => controller.abort(), 700);
  await assert.rejects(pending, (err) => {
    assert.equal(err.kind, 'aborted');
    assert.ok(err.partial?.message.content.length > 0, 'content received before the stop');
    return true;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(logged.includes('[mock] -> client aborted'));
});

test('a server ignoring stream:true (plain JSON) still works', async () => {
  const body = JSON.stringify({ id: 'x', model: 'm', choices: [{ message: { role: 'assistant', content: 'plain' }, finish_reason: 'stop' }] });
  const fetchImpl = async () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
  const r = await createLlmClient({ config: configOf(), getApiKey: () => null, fetchImpl }).complete({ model: 'm', messages: [userMsg('x')] });
  assert.equal(r.message.content, 'plain');
});

test('audio: PCM16 streamed in deltas becomes a WAV file', async () => {
  const wav = pcm16ToWav(Buffer.from([1, 0, 2, 0, 3]));
  assert.equal(wav.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt32LE(40), 4, 'odd byte dropped');
  assert.equal(wav.length, 48);

  const llm = createLlmClient({ config: configOf(), getApiKey: () => null });
  const r = await llm.complete({
    model: 'm', messages: [userMsg('#audio')], modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'pcm16' },
  });
  assert.deepEqual(lastMockBody().audio, { voice: 'alloy', format: 'pcm16' });
  assert.equal(r.message.audio.format, 'pcm16', 'requested format recorded');
  assert.match(r.message.audio.transcript, /mock audio answer/);
  const { files, raw } = extractGenerated(r.message);
  assert.equal(files.length, 1);
  assert.equal(files[0].type, 'audio/wav');
  assert.equal(files[0].name, 'audio-1.wav');
  assert.equal(files[0].data.readUInt32LE(40), 24000, '0.5 s of 24 kHz PCM16');
  assert.ok(!('data' in raw.audio));
});

test('incomplete answers are re-sent as plain text', () => {
  const up = toUpstreamMessages([
    userMsg('a'),
    { role: 'assistant', incomplete: 'stopped', raw: { role: 'assistant', content: 'Partial', reasoning_details: [{ signature: 'unfinished' }] } },
  ], null);
  assert.deepEqual(up[1], { role: 'assistant', content: 'Partial' });
});

/** createChat with the mock, collecting notifications. */
async function chatWith(extra) {
  const { storage } = await tempStorage();
  const config = configOf({ ...extra, defaultModel: 'openrouter/free', messagesPerPage: 20, titleWords: 3 });
  const jobs = new JobManager();
  const pushed = [];
  const i18n = createI18n();
  const ctx = { t: (key, params) => i18n.t('en', key, params), locale: 'en', formatLocale: 'en' };
  const chat = createChat({ config, storage, jobs, llm: createLlmClient({ config, getApiKey: () => null }), notify: (id, build) => pushed.push(build(ctx)) });
  const ended = () => new Promise((resolve) => jobs.once('end', () => setTimeout(resolve, 50)));
  return { storage, jobs, chat, pushed, ended, ctx };
}

test('keepPartialAnswer false (default): stop / error drop the partial answer', async () => {
  const { storage, chat, pushed, ended } = await chatWith();
  let end = ended();
  const { conversation } = await chat.send({ conversationId: null, text: 'hi #slow #long' });
  setTimeout(() => chat.stop(conversation.id), 700);
  await end;
  assert.equal(pushed.at(-1).type, 'stopped');
  assert.equal(pushed.at(-1).text, 'hi #slow #long');
  assert.equal((await storage.getConversation(conversation.id)).messages.length, 0);

  end = ended();
  await chat.send({ conversationId: conversation.id, text: 'again #streamerror' });
  await end;
  assert.equal(pushed.at(-1).type, 'error');
  assert.equal((await storage.getConversation(conversation.id)).messages.length, 0);
});

test('keepPartialAnswer true: partial answer stored, marked, shown; nothing arrived = dropped', async () => {
  const { storage, chat, pushed, ended, ctx } = await chatWith({ keepPartialAnswer: true });
  let end = ended();
  const { conversation } = await chat.send({ conversationId: null, text: 'hi #slow #long' });
  setTimeout(() => chat.stop(conversation.id), 700);
  await end;
  let msg = pushed.at(-1);
  assert.equal(msg.type, 'answer');
  assert.equal(msg.incomplete, 'stopped');
  assert.match(msg.html, /Incomplete answer: the request was stopped/);
  let stored = (await storage.getConversation(conversation.id)).messages;
  assert.equal(stored.length, 2);
  assert.equal(stored[1].incomplete, 'stopped');
  assert.ok(stored[1].raw.content.length > 0);

  end = ended();
  await chat.send({ conversationId: conversation.id, text: 'again #streamerror' });
  await end;
  msg = pushed.at(-1);
  assert.equal(msg.type, 'answer');
  assert.equal(msg.incomplete, 'error');
  assert.match(msg.errorHtml, /message-error/);
  stored = (await storage.getConversation(conversation.id)).messages;
  assert.equal(stored.length, 4);
  assert.equal(stored[3].incomplete, 'error');
  assert.match(renderMessage(ctx, stored[3], 3).toString(), /the request failed/);

  // The next request re-sends the partial answers as plain text.
  end = ended();
  await chat.send({ conversationId: conversation.id, text: 'third' });
  await end;
  const sent = lastMockBody().messages.filter((m) => m.role === 'assistant');
  assert.deepEqual(Object.keys(sent[0]).sort(), ['content', 'role']);
  assert.equal(pushed.at(-1).type, 'answer');
  assert.ok(!pushed.at(-1).incomplete);
  const answer = (await storage.getConversation(conversation.id)).messages.at(-1);
  assert.equal(typeof answer.firstTokenMs, 'number');
  assert.match(renderMessage(ctx, answer, 5).toString(), /Time to first token/);

  // Error before any output: unchanged rule.
  end = ended();
  await chat.send({ conversationId: conversation.id, text: 'x #error200' });
  await end;
  assert.equal(pushed.at(-1).type, 'error');
  assert.equal((await storage.getConversation(conversation.id)).messages.length, 6);
});
