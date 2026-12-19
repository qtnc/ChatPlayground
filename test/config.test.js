import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ConfigError } from '../server/config.js';

/** Configuration with one provider "P"; its options are given in `provider`. */
const withProvider = (provider = {}, rest = {}) => ({
  providers: [{ name: 'P', baseUrl: 'http://127.0.0.1:3001/v1', ...provider }], defaultModel: { provider: 'P', model: 'm' }, ...rest,
});

function tempProject(config, key = 'test-key') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpg-'));
  if (config !== undefined) {
    fs.writeFileSync(path.join(dir, 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  }
  if (key !== null) fs.writeFileSync(path.join(dir, 'test.key'), `${key}\n`);
  return dir;
}

test('loads config with defaults and keeps the key out of the config object', () => {
  const dir = tempProject(withProvider({ apiKeyFile: 'test.key' }));
  const { config, getApiKey } = loadConfig({ rootDir: dir });
  assert.equal(config.port, 3000);
  assert.equal(config.messagesPerPage, 20);
  assert.equal(config.providers[0].baseUrl, 'http://127.0.0.1:3001/v1/', 'trailing slash added');
  assert.equal(config.dataDir, path.join(dir, 'data'));
  assert.equal(getApiKey('P'), 'test-key');
  assert.equal(getApiKey('Other'), null);
  assert.ok(!JSON.stringify(config).includes('test-key'));
  assert.ok(Object.isFrozen(config));
});

test('accepts a UTF-8 BOM', () => {
  const dir = tempProject(`\uFEFF${JSON.stringify(withProvider())}`);
  assert.equal(loadConfig({ rootDir: dir }).config.port, 3000);
});

test('no key configured: provider used without a key (llama.cpp…)', () => {
  for (const provider of [{}, { apiKeyFile: '' }, { apiKeyFile: null, apiKeyEnvVar: '' }]) {
    const { config, getApiKey } = loadConfig({ rootDir: tempProject(withProvider(provider), null) });
    assert.equal(getApiKey('P'), null);
    assert.equal(config.providers.length, 1);
  }
});

test('clear errors', () => {
  const cases = [
    [undefined, /Configuration file not found/],
    ['{not json', /Invalid JSON/],
    [withProvider({ apiKeyFile: 'missing.key' }), /No usable provider[^]*API key file not found/],
    [withProvider({ apiKeyEnvVar: 'CHATPG_TEST_UNSET' }), /environment variable CHATPG_TEST_UNSET not set/],
    [{ baseUrl: 'http://x/', apiKeyFile: 'test.key' }, /belong to an entry of "providers": baseUrl, apiKeyFile/],
    [{ defaultModel: { provider: 'P', model: 'm' } }, /"providers" must be a list/],
    [withProvider({ name: ' ' }), /"name"/],
    [withProvider({ apiKeyEnvVar: 3 }), /"apiKeyEnvVar"/],
    [withProvider({ serverTools: 'yes' }), /"serverTools"/],
    [withProvider({}, { defaultModel: 'm' }), /"defaultModel" must be/],
    [withProvider({}, { defaultModel: { provider: 'Q', model: 'm' } }), /no provider is named "Q"/],
    [withProvider({}, { titleModel: 'm' }), /"titleModel" must be/],
    [{ ...withProvider(), providers: [{ name: 'P', baseUrl: 'http://x/' }, { name: 'p', baseUrl: 'http://y/' }] }, /used twice/],
    [withProvider({}, { port: 70000 }), /"port"/],
    [withProvider({ baseUrl: 'ftp://x' }), /http or https/],
    [withProvider({}, { focusOnAnswer: 'sometimes' }), /"focusOnAnswer"/],
    [withProvider({ extraBody: [] }), /"extraBody"/],
    [withProvider({}, { numberLocale: 'not a locale!' }), /"numberLocale"/],
    [withProvider({}, { numberLocale: 12 }), /"numberLocale"/],
    [withProvider({ sessionIdField: 'bad name' }), /"sessionIdField"/],
    [withProvider({ sessionIdField: false }), /"sessionIdField"/],
    [withProvider({ assistantMessages: 'clean' }), /"assistantMessages"/],
    [withProvider({ maxTokensField: 'maxTokens' }), /"maxTokensField"/],
    [withProvider({}, { maxSystemPromptLength: 0 }), /"maxSystemPromptLength"/],
    [withProvider({}, { maxMessageLength: '1000' }), /"maxMessageLength"/],
    [withProvider({}, { maxTitleLength: 5000 }), /"maxTitleLength"/],
    [withProvider({}, { maxAttachmentsTotalSize: 1.5 }), /"maxAttachmentsTotalSize"/],
    [withProvider({}, { stream: 'yes' }), /"stream"/],
    [withProvider({ streamUsage: 1 }), /"streamUsage"/],
    [withProvider({}, { keepPartialAnswer: null }), /"keepPartialAnswer"/],
    [withProvider({}, { maxRequestSeconds: -1 }), /"maxRequestSeconds"/],
    [withProvider({}, { audioVoice: '' }), /"audioVoice"/],
    [withProvider({}, { audioFormat: 'pcm' }), /"audioFormat"/],
    [withProvider({}, { streamToBrowser: 'on' }), /"streamToBrowser"/],
    [withProvider({}, { streamToBrowserIntervalMs: 0 }), /"streamToBrowserIntervalMs"/],
  ];
  for (const [config, pattern] of cases) {
    const dir = tempProject(config);
    assert.throws(() => loadConfig({ rootDir: dir }), (err) => err instanceof ConfigError && pattern.test(err.message));
  }
});

test('numberLocale: null by default, a language tag when set', () => {
  assert.equal(loadConfig({ rootDir: tempProject(withProvider()) }).config.numberLocale, null);
  assert.equal(loadConfig({ rootDir: tempProject(withProvider({}, { numberLocale: 'de-CH' })) }).config.numberLocale, 'de-CH');
});

test('compatibility options: OpenRouter defaults, other values accepted', () => {
  const providerOf = (options) => loadConfig({ rootDir: tempProject(withProvider(options)) }).config.providers[0];
  const defaults = providerOf({});
  assert.equal(defaults.sessionIdField, 'session_id');
  assert.equal(defaults.assistantMessages, 'raw');
  assert.equal(defaults.maxTokensField, 'max_tokens');
  const strict = providerOf({ sessionIdField: null, assistantMessages: 'standard', maxTokensField: 'max_completion_tokens' });
  assert.equal(strict.sessionIdField, null);
  assert.equal(strict.assistantMessages, 'standard');
  assert.equal(strict.maxTokensField, 'max_completion_tokens');
  assert.equal(providerOf({ sessionIdField: '' }).sessionIdField, '');
});

test('empty key file is an error', () => {
  const dir = tempProject(withProvider({ apiKeyFile: 'test.key' }), '   ');
  assert.throws(() => loadConfig({ rootDir: dir }), /API key file is empty/);
});

test('config.example.json is valid', () => {
  const example = JSON.parse(fs.readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  const dir = tempProject(example);
  const { config } = loadConfig({ rootDir: dir, env: Object.fromEntries(example.providers.map((p) => [p.apiKeyEnvVar, 'k'])) });
  assert.deepEqual(config.providers.map((p) => p.name), ['OpenRouter', 'Groq']);
});

test('API keys: the environment variable wins over the file; a provider without its key is ignored', () => {
  const config = withProvider({ apiKeyEnvVar: 'KEY_P', apiKeyFile: 'test.key' });
  config.providers.push({ name: 'Lost', baseUrl: 'http://y.test/', apiKeyEnvVar: 'KEY_LOST' }, { name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1/' });
  const warnings = [];
  const warn = console.warn;
  console.warn = (text) => warnings.push(text);
  try {
    const dir = tempProject(config);
    const env = loadConfig({ rootDir: dir, env: { KEY_P: ' from-env ' } });
    assert.equal(env.getApiKey('P'), 'from-env');
    assert.deepEqual(env.config.providers.map((p) => p.name), ['P', 'Local']);
    assert.match(warnings[0], /provider ignored - Lost: environment variable KEY_LOST not set/);
    assert.equal(loadConfig({ rootDir: dir, env: { KEY_P: '' } }).getApiKey('P'), 'test-key', 'empty variable: the file');
    // The first provider ignored: still the one old conversations belong to.
    config.providers[0].apiKeyFile = null;
    const without = loadConfig({ rootDir: tempProject(config), env: {} }).config;
    assert.equal(without.fallbackProvider, 'P');
    assert.deepEqual(without.providers.map((p) => p.name), ['Local']);
    assert.ok(!warnings.join().includes('from-env'));
  } finally {
    console.warn = warn;
  }
});

test('generated titles: off by default, options validated', () => {
  const defaults = loadConfig({ rootDir: tempProject(withProvider()) }).config;
  assert.equal(defaults.titleModel, null);
  assert.equal(defaults.titleMaxTokens, 60);
  assert.deepEqual(defaults.titleExtraBody, {});
  assert.equal(defaults.titleSystemPrompt, null);
  const on = loadConfig({ rootDir: tempProject(withProvider({}, {
    titleModel: { provider: 'P', model: 'google/gemma-4-31b-it:free' }, titleExtraBody: { reasoning: { enabled: false } }, titleSystemPrompt: 'Title in {words} words',
  })) }).config;
  assert.equal(on.titleModel.model, 'google/gemma-4-31b-it:free');
  const commented = loadConfig({ rootDir: tempProject(withProvider({}, { '// titleModel': 'openai/gpt-4.1-nano' })) }).config;
  assert.equal(commented['// titleModel'], undefined, '"//" keys are comments');
  for (const bad of [{ titleModel: 3 }, { titleMaxTokens: 0 }, { titleExtraBody: [] }, { titleSystemPrompt: false }]) {
    assert.throws(() => loadConfig({ rootDir: tempProject(withProvider({}, bad)) }), ConfigError, JSON.stringify(bad));
  }
});
