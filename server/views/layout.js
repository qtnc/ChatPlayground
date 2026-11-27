// Page layout. Minimal for now; landmarks, sidebar and live region come in step 6.

import { html, jsonForScript } from './html.js';

/** Language menu: works without JavaScript (POST /lang, then redirect back). */
export function languageForm(req, languages) {
  return html`<form method="post" action="/lang" class="language-form">
  <input type="hidden" name="return" value="${req.originalUrl}">
  <label for="language-select">${req.t('language.label')}</label>
  <select id="language-select" name="lang">
    ${languages.map((l) => html`<option value="${l.code}" lang="${l.code}"${l.code === req.locale ? html` selected` : ''}>${l.name}</option>`)}
  </select>
  <button type="submit">${req.t('language.submit')}</button>
</form>`;
}

/**
 * @param {object} req express request (with req.locale, req.t)
 * @param {object} options
 * @param {string} options.title document title
 * @param {*} options.body main content (SafeHtml)
 * @param {object} options.i18n i18n instance (languages, client strings)
 */
export function layout(req, { title, body, i18n }) {
  return html`<!doctype html>
<html lang="${req.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script type="application/json" id="client-strings">${jsonForScript(i18n.clientStrings(req.locale))}</script>
</head>
<body>
<main>
${body}
</main>
<footer>
${languageForm(req, i18n.languages())}
</footer>
</body>
</html>
`;
}
