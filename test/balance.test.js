// Balance page: OpenRouter's /credits and /key endpoints.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.js';
import { createBalances, normalizeCredits, normalizeKeyInfo } from '../server/balance.js';
import { PROVIDER_DEFAULTS, balanceEnabled } from '../server/config.js';
import { createMockServer } from '../mock/server.js';
import { tempStorage } from './helpers.js';

const servers = [];
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function listen(server) {
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

const provider = (options) => ({ ...PROVIDER_DEFAULTS, ...options });

async function startApp(providers, deps = {}) {
  const { storage } = await tempStorage();
  const config = { providers, fallbackProvider: providers[0].name };
  const balances = createBalances({ config, ...deps });
  const base = await listen(http.createServer(createApp({ config, storage, balances })));
  return async (path, lang = 'en') => {
    const res = await fetch(base + path, { headers: { 'Accept-Language': lang } });
    return { status: res.status, body: (await res.text()).replace(/[\u00a0\u202f]/g, ' ') };
  };
}

async function quiet(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try { return await fn(); } finally { console.warn = warn; }
}

test('balance: option and normalisation', () => {
  assert.equal(balanceEnabled(provider({ baseUrl: 'https://openrouter.ai/api/v1/' })), true);
  assert.equal(balanceEnabled(provider({ baseUrl: 'https://openrouter.ai/api/v1/', balance: false })), false);
  assert.equal(balanceEnabled(provider({ baseUrl: 'https://api.groq.com/openai/v1/' })), false);
  assert.deepEqual(normalizeCredits({ data: { total_credits: 0.3, total_usage: 0.1 } }), { remaining: 0.2, purchased: 0.3, used: 0.1 });
  assert.equal(normalizeCredits({ data: {} }), null);
  assert.equal(normalizeKeyInfo({ error: {} }), null);
  assert.deepEqual(normalizeKeyInfo({ data: { usage: 1, limit: null, limit_remaining: null } }), { used: 1, limit: null, limitRemaining: null, freeRequests: null });
});

test('balance page: amounts, provider without balance, header link', async () => {
  const baseUrl = `${await listen(createMockServer())}/v1/`;
  const get = await startApp([provider({ name: 'Mock', baseUrl, balance: true }), provider({ name: 'Other', baseUrl })]);
  const { status, body } = await get('/balance');
  assert.equal(status, 200);
  assert.match(body, /<a class="balance-link" href="\/balance" aria-current="page">Balance<\/a>/);
  assert.match(body, /<h2>Mock<\/h2>\s*<ul>\s*<li>Remaining balance: \$13\.06<\/li>/);
  assert.match(body, /API key limit: \$85\.10 left of \$100\.00/);
  assert.match(body, /Free model requests left today: 997 of 1,000/);
  assert.match(body, /<h2>Other<\/h2>\s*<p>This provider does not give its balance\.<\/p>/);
  assert.match((await get('/')).body, /<a class="balance-link" href="\/balance">Balance<\/a>/);
  assert.match((await get('/balance', 'fr')).body, /Solde restant : 13,06 \$/);
});

test('balance page: refused credits still show the key, key sent, nothing leaked', async () => {
  const seen = [];
  const fetchImpl = async (url, { headers }) => {
    seen.push(headers.Authorization);
    return String(url).endsWith('/credits')
      ? new Response('{"error":{"message":"no"}}', { status: 403 })
      : Response.json({ data: { usage: 0.0012, limit: null, limit_remaining: null } });
  };
  const get = await startApp([provider({ name: 'P', baseUrl: 'http://up.test/v1/', balance: true })], { fetchImpl, getApiKey: () => 'secret-key' });
  const { body } = await quiet(() => get('/balance'));
  assert.deepEqual(seen, ['Bearer secret-key', 'Bearer secret-key']);
  assert.match(body, /The balance could not be read/);
  assert.match(body, /Used with this API key: \$0\.0012/);
  assert.ok(!body.includes('secret-key'));
});

test('no provider with a balance: no link, no page', async () => {
  const get = await startApp([provider({ name: 'P', baseUrl: 'http://up.test/v1/' })]);
  assert.ok(!(await get('/')).body.includes('balance-link'));
  assert.equal((await get('/balance')).status, 404);
});
