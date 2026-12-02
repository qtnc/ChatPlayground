// Model choice: list of models (one H2 per model holding the button that
// selects it, then its description, details and links), used in the model
// page (no JavaScript) and loaded into the model dialog by app.js
// (fragment). In both cases the models are H2: the dialog is modal (the
// rest of the page is inert), so its own title is the H1.

import { html, raw } from './html.js';
import { formatCost, formatNumber } from './messages.js';
import { renderMarkdown } from '../markdown.js';
import { MODEL_INPUT_FILTERS, MODEL_OUTPUT_FILTERS, MODEL_SORTS, modelPrice } from '../models.js';
import { buildUrl } from './pagination.js';

const KNOWN_MODALITIES = new Set(['text', 'image', 'audio', 'video', 'file']);

function modalityNames(ctx, list) {
  return list.map((m) => (KNOWN_MODALITIES.has(m) ? ctx.t(`modality.${m}`) : m));
}

/** Pricing line of a model (per million tokens), or null if unknown. */
export function pricingText(ctx, model) {
  if (model.variablePricing) return ctx.t('model.priceVariable');
  const p = model.pricing;
  if (p.input === null && p.output === null) return null;
  if (p.input === 0 && p.output === 0 && !p.cacheRead && !p.cacheWrite) return ctx.t('model.free');
  const parts = [];
  for (const [key, value] of [['input', p.input], ['output', p.output], ['cacheRead', p.cacheRead], ['cacheWrite', p.cacheWrite]]) {
    if (value !== null) parts.push(ctx.t(`model.price.${key}`, { price: formatCost(ctx, value) }));
  }
  return ctx.t('model.prices', { list: parts.join(', ') });
}

/**
 * Detail lines of a model (plain texts, escaped when rendered).
 * Capabilities: input = modalities; output = modalities + tool calls.
 */
export function modelDetails(ctx, model) {
  const lines = [ctx.t('model.id', { id: model.id })];
  const input = modalityNames(ctx, model.inputModalities);
  if (input.length) lines.push(ctx.t('model.inputCapabilities', { list: input.join(', ') }));
  const output = modalityNames(ctx, model.outputModalities);
  if (model.tools) output.push(ctx.t('model.toolCalls'));
  if (output.length) lines.push(ctx.t('model.outputCapabilities', { list: output.join(', ') }));
  const pricing = pricingText(ctx, model);
  if (pricing) lines.push(pricing);
  if (model.contextLength) lines.push(ctx.t('model.context', { n: formatNumber(ctx, model.contextLength) }));
  if (model.maxCompletionTokens) lines.push(ctx.t('model.maxOutput', { n: formatNumber(ctx, model.maxCompletionTokens) }));
  if (model.supportedParameters.length) lines.push(ctx.t('model.parameters', { list: model.supportedParameters.join(', ') }));
  return lines;
}

/** Links of a model ({href, text}), when the /models entry provides them. */
export function modelLinks(ctx, model) {
  const links = [];
  if (model.detailsUrl) links.push({ href: model.detailsUrl, text: ctx.t('model.detailsLink') });
  if (model.huggingFaceUrl) links.push({ href: model.huggingFaceUrl, text: ctx.t('model.huggingFaceLink') });
  return links;
}

/**
 * The model list as one form: each model is an H2 containing a submit
 * button (name="model", value = id), then its description (Markdown, as
 * given by the provider), details and links.
 * @param {object} ctx {t, locale, formatLocale, numberLocale}
 * @param {object} options
 * @param {Array} options.models normalised models
 * @param {string} options.currentId model currently selected
 * @param {string} options.action URL the form posts to
 * @param {string} options.returnUrl page to go back to (without JavaScript)
 */
export function modelList(ctx, { models, currentId, action, returnUrl, emptyText = null }) {
  if (!models.length) return html`<p class="model-list-empty">${emptyText ?? ctx.t('model.unavailable')}</p>`;
  return html`<form id="model-list-form" class="model-list" method="post" action="${action}">
<input type="hidden" name="return" value="${returnUrl}">
${models.map((m, i) => {
    const current = m.id === currentId;
    const links = modelLinks(ctx, m);
    // Data for the filters and sort of the dialog (app.js): capabilities,
    // price (empty = unknown) and the position in the name order.
    const price = modelPrice(m);
    const output = [...m.outputModalities, ...(m.tools ? ['tools'] : [])];
    return html`<div class="model-item${current ? ' is-current' : ''}" data-search="${`${m.name} ${m.id}`.toLowerCase()}" data-input="${m.inputModalities.join(',')}" data-output="${output.join(',')}" data-price="${price === null ? '' : String(price)}" data-order="${i}">
<h2><button type="submit" name="model" value="${m.id}" class="model-select">${m.name}</button>${current ? html` <span class="model-current">${ctx.t('model.currentTag')}</span>` : ''}</h2>
${m.description ? html`<div class="model-description markdown">${raw(renderMarkdown(m.description))}</div>
` : ''}<ul class="model-details">
${modelDetails(ctx, m).map((line) => html`<li>${line}</li>
`)}</ul>
${links.length ? html`<ul class="model-links">
${links.map((l) => html`<li><a href="${l.href}" rel="noopener noreferrer">${l.text}</a></li>
`)}</ul>
` : ''}</div>
`;
  })}</form>`;
}

/**
 * Link near the prompt naming the current model ("Model: name"); it opens
 * the model dialog (model page without JavaScript).
 */
export function modelLine(ctx, { modelName, href }) {
  return html`<p class="model-line"><a id="change-model-link" href="${href}">${ctx.t('model.currentLine')} <span id="current-model-name">${modelName}</span></a></p>`;
}

/** Text of a sort order ("by price, lowest first"). */
const sortText = (ctx, sort) => ctx.t({ name: 'client.modelSortName', price: 'client.modelSortPrice', 'price-desc': 'client.modelSortPriceDesc' }[sort] ?? 'client.modelSortName');

/** Summary of the filters block: "Filters and sort: 2 filters, by price, lowest first". */
export function modelFiltersSummary(ctx, { input = [], output = [], sort = 'name' } = {}) {
  const n = input.length + output.length;
  const key = n === 0 ? 'client.modelFiltersNone' : n === 1 ? 'client.modelFiltersOne' : 'client.modelFiltersOther';
  return ctx.t('client.modelFilters', { state: ctx.t(key, { n: formatNumber(ctx, n), sort: sortText(ctx, sort) }) });
}

/** "12 models" / "1 model" / "No model matches". */
export function modelCountText(ctx, n) {
  if (n === 0) return ctx.t('client.modelCountZero');
  if (n === 1) return ctx.t('client.modelCountOne');
  return ctx.t('client.modelCountOther', { n: formatNumber(ctx, n) });
}

/**
 * Filters and sort of the model list: a collapsed <details> whose summary
 * names the current state, holding check boxes (input capabilities,
 * output capabilities + tool calls: a model must have every checked one)
 * and the sort order (radio buttons). Used in the dialog (applied at once
 * by app.js) and in the page form (GET, without JavaScript).
 * @param {object} filters parseModelFilters()
 * @param {string} prefix id prefix (dialog and page differ)
 */
export function modelFilters(ctx, filters, prefix) {
  const box = (name, value, label, checked) => html`<div class="checkbox"><input type="checkbox" id="${prefix}-${name}-${value}" name="${name}" value="${value}"${checked ? html` checked` : ''}> <label for="${prefix}-${name}-${value}">${label}</label></div>
`;
  const active = filters.input.length + filters.output.length > 0 || filters.sort !== 'name';
  return html`<details class="model-filters" id="${prefix}-filters"${active ? html` open` : ''}>
<summary>${modelFiltersSummary(ctx, filters)}</summary>
<p id="${prefix}-filters-help" class="help">${ctx.t('model.filtersHelp')}</p>
<fieldset class="model-filter-input" aria-describedby="${prefix}-filters-help">
<legend>${ctx.t('model.filtersInput')}</legend>
${MODEL_INPUT_FILTERS.map((m) => box('in', m, ctx.t(`model.filterInput.${m}`), filters.input.includes(m)))}</fieldset>
<fieldset class="model-filter-output">
<legend>${ctx.t('model.filtersOutput')}</legend>
${MODEL_OUTPUT_FILTERS.map((m) => box('out', m, ctx.t(`model.filterOutput.${m}`), filters.output.includes(m)))}</fieldset>
<fieldset class="model-sort">
<legend>${ctx.t('model.sort')}</legend>
${MODEL_SORTS.map((s) => html`<div class="radio"><input type="radio" id="${prefix}-sort-${s}" name="sort" value="${s}"${filters.sort === s ? html` checked` : ''}> <label for="${prefix}-sort-${s}">${ctx.t(`model.sortOption.${s}`)}</label></div>
`)}</fieldset>
</details>
`;
}

/**
 * Model page (without JavaScript): a GET form (name filter, filters and
 * sort, Apply) above the filtered list.
 * @param {object} options.filters parseModelFilters() of the query
 * @param {string} options.pagePath path of this page (/model or /c/<id>/model)
 * @param {number} options.total models before filtering
 */
export function modelPageBody(ctx, { models, currentId, currentName, action, returnUrl, filters, pagePath, total }) {
  return html`<h1>${ctx.t('model.title')}</h1>
<p>${ctx.t('model.currentLine')} <strong>${currentName}</strong></p>
<p><a href="${returnUrl}">${ctx.t('model.back')}</a></p>
${total ? html`<form class="model-filter-form" method="get" action="${pagePath}">
<input type="hidden" name="return" value="${returnUrl}">
<div class="field">
<label for="models-page-filter">${ctx.t('model.filter')}</label>
<input type="search" id="models-page-filter" name="q" value="${filters.text}" autocomplete="off">
</div>
${modelFilters(ctx, filters, 'models-page')}<p><button type="submit">${ctx.t('model.filterApply')}</button> <a href="${buildUrl(pagePath, { return: returnUrl })}">${ctx.t('model.filterReset')}</a></p>
</form>
<p class="model-count">${modelCountText(ctx, models.length)}</p>
` : ''}${modelList(ctx, { models, currentId, action, returnUrl, emptyText: total ? ctx.t('client.modelCountZero') : null })}`;
}

/**
 * Dialog shell (filled by app.js with the list fragment). Its title is an
 * H1 (modal: the page behind is inert). The result count is announced by a
 * status element inside the dialog, for the same reason.
 */
export function modelDialog(ctx) {
  return html`<dialog id="model-dialog" class="model-dialog" aria-labelledby="model-dialog-heading">
<h1 id="model-dialog-heading">${ctx.t('model.title')}</h1>
<label for="model-filter">${ctx.t('model.filter')}</label>
<input type="search" id="model-filter" autocomplete="off">
${modelFilters(ctx, { input: [], output: [], sort: 'name' }, 'model-dialog')}<p id="model-count" role="status"></p>
<p><button type="button" class="dialog-cancel">${ctx.t('model.cancel')}</button></p>
<div id="model-dialog-list"></div>
</dialog>`;
}
