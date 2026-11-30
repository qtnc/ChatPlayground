import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ConfigError } from '../server/config.js';

function tempProject(config, key = 'test-key') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpg-'));
  if (config !== undefined) {
    fs.writeFileSync(path.join(dir, 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  }
  if (key !== null) fs.writeFileSync(path.join(dir, 'test.key'), `${key}\n`);
  return dir;
}

test('loads config with defaults and keeps the key out of the config object', () => {
  const dir = tempProject({ apiKeyFile: 'test.key', baseUrl: 'http://127.0.0.1:3001/v1' });
  const { config, getApiKey } = loadConfig({ rootDir: dir });
  assert.equal(config.port, 3000);
  assert.equal(config.messagesPerPage, 20);
  assert.equal(config.baseUrl, 'http://127.0.0.1:3001/v1/', 'trailing slash added');
  assert.equal(config.dataDir, path.join(dir, 'data'));
  assert.equal(getApiKey(), 'test-key');
  assert.ok(!JSON.stringify(config).includes('test-key'));
  assert.ok(Object.isFrozen(config));
});

test('accepts a UTF-8 BOM', () => {
  const dir = tempProject('\uFEFF{"apiKeyFile": "test.key"}');
  assert.equal(loadConfig({ rootDir: dir }).config.port, 3000);
});

test('no key needed when apiKeyFile is empty', () => {
  const dir = tempProject({ apiKeyFile: '' }, null);
  assert.equal(loadConfig({ rootDir: dir }).getApiKey(), null);
});

test('clear errors', () => {
  const cases = [
    [undefined, /Configuration file not found/],
    ['{not json', /Invalid JSON/],
    [{ apiKeyFile: 'missing.key' }, /API key file not found/],
    [{ apiKeyFile: 'test.key', port: 70000 }, /"port"/],
    [{ apiKeyFile: 'test.key', baseUrl: 'ftp://x' }, /http or https/],
    [{ apiKeyFile: 'test.key', focusOnAnswer: 'sometimes' }, /"focusOnAnswer"/],
    [{ apiKeyFile: 'test.key', extraBody: [] }, /"extraBody"/],
    [{ apiKeyFile: 'test.key', numberLocale: 'not a locale!' }, /"numberLocale"/],
    [{ apiKeyFile: 'test.key', numberLocale: 12 }, /"numberLocale"/],
    [{ apiKeyFile: 'test.key', sessionIdField: 'bad name' }, /"sessionIdField"/],
    [{ apiKeyFile: 'test.key', sessionIdField: false }, /"sessionIdField"/],
    [{ apiKeyFile: 'test.key', assistantMessages: 'clean' }, /"assistantMessages"/],
    [{ apiKeyFile: 'test.key', maxTokensField: 'maxTokens' }, /"maxTokensField"/],
    [{ apiKeyFile: 'test.key', maxSystemPromptLength: 0 }, /"maxSystemPromptLength"/],
    [{ apiKeyFile: 'test.key', maxMessageLength: '1000' }, /"maxMessageLength"/],
    [{ apiKeyFile: 'test.key', maxTitleLength: 5000 }, /"maxTitleLength"/],
    [{ apiKeyFile: 'test.key', maxAttachmentsTotalSize: 1.5 }, /"maxAttachmentsTotalSize"/],
    [{ apiKeyFile: 'test.key', stream: 'yes' }, /"stream"/],
    [{ apiKeyFile: 'test.key', streamUsage: 1 }, /"streamUsage"/],
    [{ apiKeyFile: 'test.key', keepPartialAnswer: null }, /"keepPartialAnswer"/],
    [{ apiKeyFile: 'test.key', maxRequestSeconds: -1 }, /"maxRequestSeconds"/],
    [{ apiKeyFile: 'test.key', audioVoice: '' }, /"audioVoice"/],
    [{ apiKeyFile: 'test.key', audioFormat: 'pcm' }, /"audioFormat"/],
    [{ apiKeyFile: 'test.key', streamToBrowser: 'on' }, /"streamToBrowser"/],
    [{ apiKeyFile: 'test.key', streamToBrowserIntervalMs: 0 }, /"streamToBrowserIntervalMs"/],
  ];
  for (const [config, pattern] of cases) {
    const dir = tempProject(config);
    assert.throws(() => loadConfig({ rootDir: dir }), (err) => err instanceof ConfigError && pattern.test(err.message));
  }
});

test('numberLocale: null by default, a language tag when set', () => {
  assert.equal(loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key' }) }).config.numberLocale, null);
  assert.equal(loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key', numberLocale: 'de-CH' }) }).config.numberLocale, 'de-CH');
});

test('compatibility options: OpenRouter defaults, other values accepted', () => {
  const defaults = loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key' }) }).config;
  assert.equal(defaults.sessionIdField, 'session_id');
  assert.equal(defaults.assistantMessages, 'raw');
  assert.equal(defaults.maxTokensField, 'max_tokens');
  const strict = loadConfig({ rootDir: tempProject({
    apiKeyFile: 'test.key', sessionIdField: null, assistantMessages: 'standard', maxTokensField: 'max_completion_tokens',
  }) }).config;
  assert.equal(strict.sessionIdField, null);
  assert.equal(strict.assistantMessages, 'standard');
  assert.equal(strict.maxTokensField, 'max_completion_tokens');
  assert.equal(loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key', sessionIdField: '' }) }).config.sessionIdField, '');
});

test('empty key file is an error', () => {
  const dir = tempProject({ apiKeyFile: 'test.key' }, '   ');
  assert.throws(() => loadConfig({ rootDir: dir }), /API key file is empty/);
});

test('config.example.json is valid', () => {
  const example = JSON.parse(fs.readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  const dir = tempProject({ ...example, apiKeyFile: 'test.key' });
  assert.doesNotThrow(() => loadConfig({ rootDir: dir }));
});

test('generated titles: off by default, options validated', () => {
  const defaults = loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key' }) }).config;
  assert.equal(defaults.titleModel, null);
  assert.equal(defaults.titleMaxTokens, 60);
  assert.deepEqual(defaults.titleExtraBody, {});
  assert.equal(defaults.titleSystemPrompt, null);
  const on = loadConfig({ rootDir: tempProject({
    apiKeyFile: 'test.key', titleModel: 'google/gemma-4-31b-it:free', titleExtraBody: { reasoning: { enabled: false } }, titleSystemPrompt: 'Title in {words} words',
  }) }).config;
  assert.equal(on.titleModel, 'google/gemma-4-31b-it:free');
  const commented = loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key', '// titleModel': 'openai/gpt-4.1-nano' }) }).config;
  assert.equal(commented['// titleModel'], undefined, '"//" keys are comments');
  for (const bad of [{ titleModel: 3 }, { titleMaxTokens: 0 }, { titleExtraBody: [] }, { titleSystemPrompt: false }]) {
    assert.throws(() => loadConfig({ rootDir: tempProject({ apiKeyFile: 'test.key', ...bad }) }), ConfigError, JSON.stringify(bad));
  }
});
