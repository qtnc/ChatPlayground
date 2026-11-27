// HTTP routes (pages and form endpoints).

import express from 'express';
import { html } from './views/html.js';
import { layout } from './views/layout.js';
import { LANG_COOKIE } from './i18n.js';

const ONE_YEAR_SECONDS = 365 * 24 * 3600;

/** Only allow local redirect targets ("/path", not "//host" or "http://…"). */
export function safeReturnUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value;
}

export function createRouter({ i18n }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const body = html`<h1>${req.t('app.name')}</h1>
<p>${req.t('placeholder.text')}</p>`;
    res.type('html').send(String(layout(req, { title: req.t('app.name'), body, i18n })));
  });

  router.post('/lang', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    const lang = req.body?.lang;
    if (i18n.supported.includes(lang)) {
      res.cookie(LANG_COOKIE, lang, { maxAge: ONE_YEAR_SECONDS * 1000, sameSite: 'lax', httpOnly: true, path: '/' });
    }
    res.redirect(303, safeReturnUrl(req.body?.return));
  });

  return router;
}
