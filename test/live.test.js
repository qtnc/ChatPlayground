// Progressive display in the browser (step 23): complete Markdown blocks,
// `partial` pushes (throttled, append-only), live answer for pages and
// hello, focus rule.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createMockServer } from '../mock/server.js';
import { renderCompleteBlocks, renderMarkdown } from '../server/markdown.js';
import { createLlmClient } from '../server/llm.js';
import { JobManager } from '../server/jobs.js';
import { createChat } from '../server/chat.js';
import { createApp } from '../server/app.js';
import { createI18n } from '../server/i18n.js';
import { liveTexts, renderLiveMessage } from '../server/views/messages.js';
import { tempStorage, testConfig } from './helpers.js';

const LF = String.fromCharCode(10);
const FENCE = '`'.repeat(3);

let mock;
let baseUrl;

before(async () => {
  mock = createMockServer({ delay: 5, slow: 50, keepAlive: 1000, chunkDelay: 2, slowChunkDelay: 8, log: () => {} });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${mock.address().port}/v1/`;
});

after(() => mock.close());

test('complete blocks: all but the last; unclosed fence stays last; same HTML as the whole text', () => {
  const text = ['# Title', '', 'Para one', 'still one.', '', '- a', '- b', '', '  more of b', '', '| x | y |', '|---|---|', '| 1 | 2 |', '',
    `${FENCE}js`, 'let a', FENCE, '', 'Last par'].join(LF);
  const { count, blocks } = renderCompleteBlocks(text);
  assert.equal(count, 5);
  assert.match(blocks[0], /^<h3>Title<\/h3>/, 'headings shifted');
  assert.match(blocks[2], /^<ul>[\s\S]*more of b[\s\S]*<\/ul>/, 'whole list in one block');
  assert.match(blocks[3], /^<table>/);
  assert.ok(renderMarkdown(text).startsWith(blocks.join('')));
  assert.equal(renderCompleteBlocks(`${FENCE}js${LF}let a${LF}${LF}more`).count, 0, 'unclosed fence');
  assert.equal(renderCompleteBlocks('only one').count, 0);
  assert.equal(renderCompleteBlocks('').count, 0);
  assert.deepEqual(renderCompleteBlocks(text, {}, 3).blocks, blocks.slice(3), 'from');
  assert.deepEqual(renderCompleteBlocks(text, {}, Infinity), { count: 5, blocks: [] }, 'count only');
});

test('complete blocks keep the code block numbering of the whole text', () => {
  const i18nCode = {
    label: () => 'Code', copyLabel: () => 'Copy code', copyText: 'Copy', downloadLabel: () => 'Download', downloadText: 'Download',
    namePrefix: 'message-2-code',
  };
  const text = [`${FENCE}py`, 'a = 1', FENCE, '', `${FENCE}py`, 'b = 2', FENCE, '', 'end'].join(LF);
  const { blocks } = renderCompleteBlocks(text, { code: i18nCode }, 1);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0], /data-filename="message-2-code-2\.py"/);
});

/** createChat with the mock, collecting notifications with their time. */
async function chatWith(extra = {}) {
  const { storage } = await tempStorage();
  const config = testConfig({
    baseUrl, extraBody: {}, extraHeaders: {}, requestTimeoutSeconds: 300, defaultModel: 'openrouter/free',
    messagesPerPage: 20, titleWords: 3, streamToBrowser: true, streamToBrowserIntervalMs: 100, ...extra,
  });
  const jobs = new JobManager();
  const pushed = [];
  const i18n = createI18n();
  const ctx = { t: (key, params) => i18n.t('en', key, params), locale: 'en', formatLocale: 'en' };
  const chat = createChat({
    config, storage, jobs, llm: createLlmClient({ config, getApiKey: () => null }),
    notify: (id, build) => pushed.push({ at: Date.now(), ...build(ctx) }),
  });
  const ended = () => new Promise((resolve) => jobs.once('end', () => setTimeout(resolve, 50)));
  return { config, storage, jobs, chat, pushed, ended, ctx };
}

/** Check that the `part` pushes of a kind follow each other without gap or overlap. */
function joined(partials, kind) {
  let next = 0;
  const blocks = [];
  for (const p of partials) {
    assert.equal(p[kind].start, next, `${kind} blocks contiguous`);
    next += p[kind].blocks.length;
    blocks.push(...p[kind].blocks);
  }
  return blocks;
}

test('streamToBrowser: complete blocks pushed in order, throttled, then the answer', async () => {
  const { chat, pushed, ended, ctx, storage } = await chatWith();
  const end = ended();
  const { conversation } = await chat.send({ conversationId: null, text: 'hi #slow #long #reasoning' });
  // While the answer streams, a page / hello gets every complete block so far.
  let live = null;
  for (let i = 0; i < 100 && !live?.content.blocks.length; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    live = chat.liveAnswer(conversation.id, ctx);
  }
  assert.equal(live.index, 1);
  assert.equal(live.content.start, 0);
  assert.ok(live.content.blocks.length > 0);
  assert.match(String(chat.liveAnswer(conversation.id, ctx, 'html').html), /id="answer-in-progress"/);
  await end;

  const answerAt = pushed.findIndex((m) => m.type === 'answer');
  assert.ok(answerAt > 0);
  const partials = pushed.filter((m) => m.type === 'partial');
  assert.ok(partials.length >= 3, `several pushes (${partials.length})`);
  assert.ok(pushed.slice(answerAt).every((m) => m.type !== 'partial'), 'nothing after the answer');
  assert.ok(partials.every((p) => p.index === 1 && p.conversationId === conversation.id));
  for (let i = 1; i < partials.length; i++) assert.ok(partials[i].at - partials[i - 1].at >= 90, 'at most one push per interval');
  assert.ok(partials.every((p) => p.content.blocks.length || p.reasoning.blocks.length), 'never an empty push');

  const stored = (await storage.getConversation(conversation.id)).messages[1];
  const content = joined(partials, 'content');
  const reasoning = joined(partials, 'reasoning');
  assert.ok(content.length > 5 && reasoning.length >= 2);
  const final = renderCompleteBlocks(stored.raw.content).blocks;
  assert.deepEqual(content, final.slice(0, content.length), 'blocks rendered as in the whole answer (no re-rendering needed)');
  assert.equal(chat.liveAnswer(conversation.id, ctx), null, 'nothing live after the end');
});

test('streamToBrowser: stop removes the live answer; option off or no upstream streaming = no push', async () => {
  const on = await chatWith();
  let end = on.ended();
  const { conversation } = await on.chat.send({ conversationId: null, text: 'hi #slow #long' });
  setTimeout(() => on.chat.stop(conversation.id), 400);
  await end;
  assert.ok(on.pushed.some((m) => m.type === 'partial'));
  assert.equal(on.pushed.at(-1).type, 'stopped');
  assert.equal(on.chat.liveAnswer(conversation.id, on.ctx), null);

  for (const extra of [{ streamToBrowser: false }, { stream: false }]) {
    const off = await chatWith(extra);
    end = off.ended();
    await off.chat.send({ conversationId: null, text: 'hi #long' });
    await end;
    assert.ok(off.pushed.some((m) => m.type === 'answer'));
    assert.ok(!off.pushed.some((m) => m.type === 'partial'), JSON.stringify(extra));
  }
});

test('live message markup: heading, hidden reasoning until it has a block, block counts', () => {
  const i18n = createI18n();
  const ctx = { t: (key, params) => i18n.t('fr', key, params), locale: 'fr', formatLocale: 'fr' };
  const texts = liveTexts({ content: `Un.${LF}${LF}Deux.${LF}${LF}Trois`, reasoning: 'Pense' });
  const markup = String(renderLiveMessage(ctx, texts, 3));
  assert.match(markup, /<h2 id="answer-in-progress-heading" tabindex="-1">4\. Assistant, réponse en cours<\/h2>/);
  assert.match(markup, /<details class="reasoning" hidden>/);
  assert.match(markup, /class="message-content markdown" data-blocks="2"><p>Un\.<\/p>\n<p>Deux\.<\/p>/);
  assert.doesNotMatch(markup, /Trois/, 'unfinished block not shown');
  assert.doesNotMatch(markup, /aria-busy|aria-live/);
});

test('page: live answer rendered while pending, focus never moves with streamToBrowser', async () => {
  const { config, storage, jobs, chat, ended, ctx } = await chatWith();
  const server = http.createServer(createApp({ config, storage, jobs, chat }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const end = ended();
    const { conversation } = await chat.send({ conversationId: null, text: 'hi #slow #long' });
    while (!chat.liveAnswer(conversation.id, ctx)?.content.blocks.length) await new Promise((resolve) => setTimeout(resolve, 20));
    const page = await (await fetch(`${base}/c/${conversation.id}`)).text();
    assert.match(page, /<div class="message message-assistant message-live" id="answer-in-progress" data-index="1">/);
    assert.match(page, /"focusOnAnswer":"never"/);
    chat.stop(conversation.id);
    await end;
    assert.doesNotMatch(await (await fetch(`${base}/c/${conversation.id}`)).text(), /answer-in-progress/);
  } finally {
    server.close();
  }
});
