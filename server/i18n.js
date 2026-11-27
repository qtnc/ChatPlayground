// Internationalisation: one flat JSON file per language in locales/
// (adding a language = adding a file). Strings use {placeholder} interpolation.
// Keys starting with "client." are also embedded in pages for public/app.js.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from './config.js';

export const DEFAULT_LOCALE = 'en';
export const LANG_COOKIE = 'lang';
const CLIENT_PREFIX = 'client.';

/**
 * Load all locale files of a directory.
 * @returns {Map<string, Record<string, string>>} locale code -> strings
 */
export function loadLocales(dir = path.join(ROOT_DIR, 'locales')) {
  const locales = new Map();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const code = path.basename(file, '.json');
    const strings = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, ''));
    locales.set(code, strings);
  }
  if (!locales.has(DEFAULT_LOCALE)) throw new Error(`Missing default locale file ${DEFAULT_LOCALE}.json in ${dir}`);
  return locales;
}

/**
 * Parse an Accept-Language header into language codes ordered by preference.
 * "fr-CH, fr;q=0.9, en;q=0.8, *;q=0.5" -> ["fr-ch", "fr", "en", "*"]
 */
export function parseAcceptLanguage(header) {
  if (!header || typeof header !== 'string') return [];
  return header.split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      let q = 1;
      for (const p of params) {
        const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
        if (m) q = Number(m[1]);
      }
      return { tag: tag.trim().toLowerCase(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((e) => e.tag && e.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((e) => e.tag);
}

/** Choose the locale: valid cookie first, then Accept-Language, then default. */
export function detectLocale(supported, { cookie, acceptLanguage } = {}) {
  if (cookie && supported.includes(cookie)) return cookie;
  for (const tag of parseAcceptLanguage(acceptLanguage)) {
    if (tag === '*') return DEFAULT_LOCALE;
    if (supported.includes(tag)) return tag;
    const primary = tag.split('-')[0];
    if (supported.includes(primary)) return primary;
  }
  return DEFAULT_LOCALE;
}

/**
 * Locale used to format dates and numbers: the browser's most preferred
 * regional variant of the interface language (fr + "fr-CH" -> "fr-CH",
 * 27.11.2026), else the interface language itself.
 */
export function detectFormatLocale(locale, acceptLanguage) {
  for (const tag of parseAcceptLanguage(acceptLanguage)) {
    if (tag.split('-')[0] !== locale) continue;
    try {
      const [canonical] = Intl.getCanonicalLocales(tag);
      if (canonical) return canonical;
    } catch { /* invalid tag */ }
  }
  return locale;
}

/** Minimal cookie header parser. */
export function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    let value = part.slice(i + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
    if (name && !(name in cookies)) cookies[name] = value;
  }
  return cookies;
}

export function createI18n(locales = loadLocales()) {
  const supported = [...locales.keys()];
  const fallback = locales.get(DEFAULT_LOCALE);
  const warned = new Set();

  function t(locale, key, params) {
    let str = locales.get(locale)?.[key];
    if (str === undefined) {
      str = fallback[key];
      if (!warned.has(`${locale}:${key}`)) {
        warned.add(`${locale}:${key}`);
        console.warn(`i18n: missing key "${key}" for locale "${locale}"`);
      }
    }
    if (str === undefined) return key;
    if (!params) return str;
    return str.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
  }

  /** Strings needed by public/app.js (keys starting with "client."). */
  function clientStrings(locale) {
    const result = {};
    for (const key of Object.keys(fallback)) {
      if (key.startsWith(CLIENT_PREFIX)) result[key.slice(CLIENT_PREFIX.length)] = t(locale, key);
    }
    return result;
  }

  /** Languages for the language menu, each named in its own language. */
  function languages() {
    return supported.map((code) => ({ code, name: locales.get(code)['language.name'] ?? code }));
  }

  /** Express middleware: sets req.locale, req.formatLocale and req.t(key, params). */
  function middleware(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    req.locale = detectLocale(supported, { cookie: cookies[LANG_COOKIE], acceptLanguage: req.headers['accept-language'] });
    req.formatLocale = detectFormatLocale(req.locale, req.headers['accept-language']);
    req.t = (key, params) => t(req.locale, key, params);
    res.vary('Accept-Language');
    res.vary('Cookie');
    next();
  }

  return { supported, t, clientStrings, languages, middleware };
}
