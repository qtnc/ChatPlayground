import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseAcceptLanguage, detectLocale, parseCookies, loadLocales, createI18n } from '../server/i18n.js';
import { createApp } from '../server/app.js';
import { safeReturnUrl } from '../server/routes.js';
import { html, raw, jsonForScript } from '../server/views/html.js';
import { tempStorage } from './helpers.js';

test('parseAcceptLanguage orders by q and keeps order on ties', () => {
  assert.deepEqual(parseAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8, *;q=0.5'), ['fr-ch', 'fr', 'en', '*']);
  assert.deepEqual(parseAcceptLanguage('en;q=0.5, de'), ['de', 'en']);
  assert.deepEqual(parseAcceptLanguage('fr;q=0, en'), ['en'], 'q=0 means not acceptable');
  assert.deepEqual(parseAcceptLanguage(''), []);
  assert.deepEqual(parseAcceptLanguage(undefined), []);
});

test('detectLocale', () => {
  const supported = ['en', 'fr'];
  assert.equal(detectLocale(supported, { acceptLanguage: 'fr-CH,fr;q=0.9,en;q=0.8' }), 'fr');
  assert.equal(detectLocale(supported, { acceptLanguage: 'de-DE,de;q=0.9,fr;q=0.5' }), 'fr');
  assert.equal(detectLocale(supported, { acceptLanguage: 'de' }), 'en');
  assert.equal(detectLocale(supported, {}), 'en');
  assert.equal(detectLocale(supported, { cookie: 'fr', acceptLanguage: 'en' }), 'fr', 'cookie wins');
  assert.equal(detectLocale(supported, { cookie: 'xx', acceptLanguage: 'fr' }), 'fr', 'invalid cookie ignored');
});

test('parseCookies', () => {
  assert.deepEqual(parseCookies('a=1; lang=fr; b=%C3%A9'), { a: '1', lang: 'fr', b: 'é' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('all locales have exactly the same keys as English', () => {
  const locales = loadLocales();
  const en = Object.keys(locales.get('en')).sort();
  for (const [code, strings] of locales) {
    assert.deepEqual(Object.keys(strings).sort(), en, `keys of ${code}.json`);
    for (const [k, v] of Object.entries(strings)) assert.equal(typeof v, 'string', `${code}.${k}`);
  }
});

test('t: interpolation and fallback', () => {
  const i18n = createI18n(new Map([
    ['en', { 'language.name': 'English', greet: 'Hello {name}', only: 'only en', 'client.x': 'X' }],
    ['fr', { 'language.name': 'Français', greet: 'Bonjour {name}' }],
  ]));
  assert.equal(i18n.t('fr', 'greet', { name: 'Ana' }), 'Bonjour Ana');
  assert.equal(i18n.t('fr', 'greet'), 'Bonjour {name}');
  assert.equal(i18n.t('fr', 'greet', {}), 'Bonjour {name}', 'unknown placeholder kept');
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(i18n.t('fr', 'only'), 'only en', 'falls back to English');
    assert.equal(i18n.t('fr', 'nope'), 'nope', 'falls back to the key');
    assert.deepEqual(i18n.clientStrings('fr'), { x: 'X' });
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(i18n.languages(), [{ code: 'en', name: 'English' }, { code: 'fr', name: 'Français' }]);
});

test('html escaping helpers', () => {
  assert.equal(String(html`<p>${'<b>&"\''}</p>`), '<p>&lt;b&gt;&amp;&quot;&#39;</p>');
  assert.equal(String(html`<p>${raw('<b>x</b>')}${null}${false}${['a', html`<i>${'<'}</i>`]}</p>`), '<p><b>x</b>a<i>&lt;</i></p>');
  assert.equal(String(jsonForScript({ s: '</script><!--' })), '{"s":"\\u003c/script>\\u003c!--"}');
});

test('safeReturnUrl only allows local paths', () => {
  assert.equal(safeReturnUrl('/c/123?page=2'), '/c/123?page=2');
  for (const bad of ['//evil.com', 'http://evil.com', '/\\evil.com', '', undefined, 'c/1']) {
    assert.equal(safeReturnUrl(bad), '/', String(bad));
  }
});

// ---- HTTP ----

let server;
let base;

before(async () => {
  const { storage } = await tempStorage();
  server = createApp({ config: {}, storage }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('page language follows Accept-Language, then the cookie', async () => {
  const fr = await (await fetch(`${base}/`, { headers: { 'Accept-Language': 'fr-CH,fr;q=0.9' } })).text();
  assert.match(fr, /<html lang="fr">/);
  assert.ok(fr.includes('<h1 id="conversation-title">Nouvelle conversation</h1>'));
  assert.match(fr, /<option value="fr" lang="fr" selected>Français<\/option>/);
  assert.match(fr, /"connectionLost":"Connexion perdue/);

  const en = await (await fetch(`${base}/`, { headers: { 'Accept-Language': 'de' } })).text();
  assert.match(en, /<html lang="en">/);

  const cookie = await (await fetch(`${base}/`, { headers: { 'Accept-Language': 'fr', Cookie: 'lang=en' } })).text();
  assert.match(cookie, /<html lang="en">/);
});

test('POST /lang sets the cookie and redirects back locally', async () => {
  const res = await fetch(`${base}/lang`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'lang=fr&return=%2Fc%2Fabc%3Fpage%3D2',
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/c/abc?page=2');
  assert.match(res.headers.get('set-cookie'), /^lang=fr;.*HttpOnly/);

  const bad = await fetch(`${base}/lang`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'lang=xx&return=%2F%2Fevil.com',
  });
  assert.equal(bad.headers.get('location'), '/');
  assert.equal(bad.headers.get('set-cookie'), null, 'unsupported language not stored');
});
