// Server configuration: loads config.json, applies defaults, validates values
// and reads the API key file. The key is kept out of the config object so it
// can never be serialised, logged or sent to a client by accident.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULTS = Object.freeze({
  host: '127.0.0.1',
  port: 3000,
  baseUrl: 'https://openrouter.ai/api/v1/',
  apiKeyFile: 'openrouter.key',
  defaultModel: 'openrouter/free',
  extraBody: {},
  extraHeaders: {},
  messagesPerPage: 20,
  conversationsPerPage: 25,
  modelsRefreshHours: 24,
  requestTimeoutSeconds: 300,
  dataDir: 'data',
  showReasoning: true,
  focusOnAnswer: 'auto',
  titleWords: 8,
  numberLocale: null,
  // Provider compatibility (defaults: OpenRouter).
  sessionIdField: 'session_id',
  assistantMessages: 'raw',
  maxTokensField: 'max_tokens',
  // File attachments: maximum size of one file (bytes), files per message.
  maxAttachmentSize: 5 * 1024 * 1024,
  maxAttachments: 10,
});

const ASSISTANT_MESSAGE_MODES = ['raw', 'standard'];
const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'];

const FOCUS_MODES = ['always', 'auto', 'never'];

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkPositiveInt(cfg, key, max = Number.MAX_SAFE_INTEGER) {
  const v = cfg[key];
  if (!Number.isInteger(v) || v < 1 || v > max) {
    throw new ConfigError(`"${key}" must be an integer between 1 and ${max} (got ${JSON.stringify(v)}).`);
  }
}

function checkString(cfg, key) {
  if (typeof cfg[key] !== 'string' || cfg[key].trim() === '') {
    throw new ConfigError(`"${key}" must be a non-empty string.`);
  }
}

function validate(cfg) {
  checkString(cfg, 'host');
  checkPositiveInt(cfg, 'port', 65535);
  checkString(cfg, 'baseUrl');
  let url;
  try {
    url = new URL(cfg.baseUrl);
  } catch {
    throw new ConfigError(`"baseUrl" is not a valid URL: ${cfg.baseUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('"baseUrl" must use http or https.');
  }
  if (cfg.apiKeyFile !== null && typeof cfg.apiKeyFile !== 'string') {
    throw new ConfigError('"apiKeyFile" must be a file path, or null/"" when no key is needed (e.g. mock server).');
  }
  checkString(cfg, 'defaultModel');
  if (!isPlainObject(cfg.extraBody)) throw new ConfigError('"extraBody" must be a JSON object.');
  if (!isPlainObject(cfg.extraHeaders) || !Object.values(cfg.extraHeaders).every((v) => typeof v === 'string')) {
    throw new ConfigError('"extraHeaders" must be a JSON object with string values.');
  }
  checkPositiveInt(cfg, 'messagesPerPage', 1000);
  checkPositiveInt(cfg, 'conversationsPerPage', 1000);
  if (typeof cfg.modelsRefreshHours !== 'number' || !(cfg.modelsRefreshHours > 0)) {
    throw new ConfigError('"modelsRefreshHours" must be a positive number.');
  }
  checkPositiveInt(cfg, 'requestTimeoutSeconds', 86400);
  checkString(cfg, 'dataDir');
  if (typeof cfg.showReasoning !== 'boolean') throw new ConfigError('"showReasoning" must be true or false.');
  if (!FOCUS_MODES.includes(cfg.focusOnAnswer)) {
    throw new ConfigError(`"focusOnAnswer" must be one of: ${FOCUS_MODES.join(', ')}.`);
  }
  checkPositiveInt(cfg, 'titleWords', 100);
  if (cfg.numberLocale !== null && cfg.numberLocale !== '') {
    let valid = typeof cfg.numberLocale === 'string';
    try {
      if (valid) Intl.getCanonicalLocales(cfg.numberLocale);
    } catch {
      valid = false;
    }
    if (!valid) throw new ConfigError(`"numberLocale" must be null or a language tag such as "de-CH" (got ${JSON.stringify(cfg.numberLocale)}).`);
  }
  if (cfg.sessionIdField !== null && (typeof cfg.sessionIdField !== 'string' || !/^[A-Za-z_][\w-]*$|^$/.test(cfg.sessionIdField))) {
    throw new ConfigError(`"sessionIdField" must be a field name such as "session_id", or null/"" to send no session id (got ${JSON.stringify(cfg.sessionIdField)}).`);
  }
  if (!ASSISTANT_MESSAGE_MODES.includes(cfg.assistantMessages)) {
    throw new ConfigError(`"assistantMessages" must be one of: ${ASSISTANT_MESSAGE_MODES.join(', ')}.`);
  }
  checkPositiveInt(cfg, 'maxAttachmentSize', 100 * 1024 * 1024);
  checkPositiveInt(cfg, 'maxAttachments', 100);
  if (!MAX_TOKENS_FIELDS.includes(cfg.maxTokensField)) {
    throw new ConfigError(`"maxTokensField" must be one of: ${MAX_TOKENS_FIELDS.join(', ')}.`);
  }
}

function readApiKey(cfg, rootDir) {
  if (!cfg.apiKeyFile) return null;
  const keyPath = path.resolve(rootDir, cfg.apiKeyFile);
  let key;
  try {
    key = fs.readFileSync(keyPath, 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ConfigError(`API key file not found: ${keyPath}\n` +
        'Create it with your API key on a single line, or set "apiKeyFile" to "" if no key is needed.');
    }
    throw new ConfigError(`Cannot read API key file ${keyPath}: ${err.message}`);
  }
  if (!key) throw new ConfigError(`API key file is empty: ${keyPath}`);
  return key;
}

/**
 * Load the configuration.
 * @param {object} [options]
 * @param {string} [options.rootDir] project root, relative paths are resolved against it
 * @param {string} [options.configPath] path of the config file (default: <rootDir>/config.json)
 * @returns {{config: object, getApiKey: () => (string|null)}}
 */
export function loadConfig({ rootDir = ROOT_DIR, configPath } = {}) {
  const file = path.resolve(rootDir, configPath ?? 'config.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ConfigError(`Configuration file not found: ${file}\n` +
        'Copy config.example.json to config.json and adjust it.');
    }
    throw new ConfigError(`Cannot read configuration file ${file}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new ConfigError(`Invalid JSON in ${file}: ${err.message}`);
  }
  if (!isPlainObject(parsed)) throw new ConfigError(`${file} must contain a JSON object.`);

  const unknown = Object.keys(parsed).filter((k) => !(k in DEFAULTS));
  if (unknown.length) {
    console.warn(`Warning: unknown configuration keys ignored: ${unknown.join(', ')}`);
  }

  const cfg = { ...structuredClone(DEFAULTS), ...parsed };
  validate(cfg);
  if (!cfg.baseUrl.endsWith('/')) cfg.baseUrl += '/';
  cfg.dataDir = path.resolve(rootDir, cfg.dataDir);

  const apiKey = readApiKey(cfg, rootDir);
  return {
    config: Object.freeze(cfg),
    getApiKey: () => apiKey,
  };
}
