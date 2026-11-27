// Development tool: capture real responses from the configured endpoint and
// save them as fixtures for the mock stub server.
//
// Usage:
//   node tools/capture-fixtures.js models          GET {baseUrl}models (no quota used)
//   node tools/capture-fixtures.js chat [model]    ONE chat completion (uses quota!)
//
// The API key is read through server/config.js and never written anywhere:
// only response bodies (and status) are saved.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT_DIR } from '../server/config.js';

const FIXTURES_DIR = path.join(ROOT_DIR, 'mock', 'fixtures');
const { config, getApiKey } = loadConfig();

function headers() {
  const h = { 'Content-Type': 'application/json', ...config.extraHeaders };
  const key = getApiKey();
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

function save(name, data) {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  const file = path.join(FIXTURES_DIR, name);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`Saved ${path.relative(ROOT_DIR, file)}`);
}

async function captureModels() {
  const res = await fetch(new URL('models', config.baseUrl), { headers: headers() });
  const body = await res.json();
  console.log(`HTTP ${res.status}, ${body.data?.length ?? 0} models`);
  // Full list kept out of git (large); a trimmed copy is built by the caller.
  save('models-full.local.json', body);
}

async function captureChat(model) {
  const request = {
    model,
    messages: [
      { role: 'system', content: 'You are a concise assistant.' },
      { role: 'user', content: 'Reply in Markdown: a level-1 heading "Test", then a list of two fruits. Nothing else.' },
    ],
    max_tokens: 1000,
    ...config.extraBody,
  };
  const started = Date.now();
  const res = await fetch(new URL('chat/completions', config.baseUrl), {
    method: 'POST', headers: headers(), body: JSON.stringify(request),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { nonJsonBody: text }; }
  console.log(`HTTP ${res.status} in ${Date.now() - started} ms`);
  save(`chat-${res.ok ? 'success' : 'error'}.real.json`, { request, status: res.status, body });
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'models') await captureModels();
else if (cmd === 'chat') await captureChat(arg || config.defaultModel);
else {
  console.error('Usage: node tools/capture-fixtures.js models | chat [model]');
  process.exit(1);
}
