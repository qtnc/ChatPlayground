// Generation parameters: the link near the prompt naming the parameters in
// effect, the parameters form (page without JavaScript, or fragment loaded
// into the parameters dialog by app.js) and the dialog shell.

import { html } from './html.js';
import { formatNumber, numberLocale } from './messages.js';
import { availableParameters, effectiveSettings, SUGGESTED_TEMPERATURE, SUGGESTED_MAX_TOKENS, MAX_TOKENS_LIMIT } from '../parameters.js';
import { WORKSPACE_ACCESS } from '../tools.js';

/** Localised name of a reasoning effort (the raw value if unknown). */
export function effortName(ctx, effort) {
  const key = `parameters.effort.${effort}`;
  const text = ctx.t(key);
  return text === key ? effort : text;
}

/**
 * Parameters in effect for the model, as a short text:
 * "provider defaults" or "temperature 0.7, max tokens 2,000, reasoning high".
 */
export function parametersSummary(ctx, settings, model, features = {}) {
  const s = effectiveSettings(settings ?? {}, model, features);
  const parts = [];
  if (typeof s.temperature === 'number') parts.push(ctx.t('parameters.summary.temperature', { value: formatNumber(ctx, s.temperature) }));
  if (Number.isInteger(s.maxTokens)) parts.push(ctx.t('parameters.summary.maxTokens', { value: formatNumber(ctx, s.maxTokens) }));
  if (s.reasoningEffort) parts.push(ctx.t('parameters.summary.reasoning', { effort: effortName(ctx, s.reasoningEffort) }));
  const text = parts.length ? parts.join(', ') : ctx.t('parameters.default');
  // Accesses given (step 25): named after the parameters.
  const access = s.workspaceAccess !== 'none' ? [ctx.t(`parameters.summary.workspace.${s.workspaceAccess}`)] : [];
  if (s.webAccess) access.push(ctx.t('parameters.summary.web'));
  if (s.conversationsAccess) access.push(ctx.t('parameters.summary.conversations'));
  return access.length ? ctx.t('parameters.summary.withAccess', { parameters: text, access: access.join(', ') }) : text;
}

/** Link near the prompt: "Parameters: summary"; opens the parameters dialog (page without JavaScript). */
export function parametersLine(ctx, { summary, href }) {
  return html`<p class="parameters-line"><a id="parameters-link" role="button" href="${href}">${ctx.t('parameters.line')} <span id="current-parameters">${summary}</span></a></p>`;
}

/** Error text of a field. */
function errorText(ctx, field, available) {
  if (field === 'temperature') return ctx.t('parameters.error.temperature');
  if (field === 'workspaceAccess') return ctx.t('parameters.error.access');
  if (field === 'webAccess' || field === 'conversationsAccess') return ctx.t('parameters.error.yesNo');
  if (field === 'maxTokens') return ctx.t('parameters.error.maxTokens', { max: formatNumber(ctx, available.maxOutput ?? MAX_TOKENS_LIMIT) });
  return ctx.t('parameters.error.effort');
}

/** Text field with its help and, after a failed save, its error. */
function textField(ctx, { name, label, value, help, error, inputmode }) {
  const id = `param-${name}`;
  const describedBy = error ? `${id}-error ${id}-help` : `${id}-help`;
  return html`<div class="field">
<label for="${id}">${label}</label>
<input type="text" inputmode="${inputmode}" id="${id}" name="${name}" value="${value}" autocomplete="off" aria-describedby="${describedBy}"${error ? html` aria-invalid="true"` : ''}>
${error ? html`<p id="${id}-error" class="field-error">${error}</p>
` : ''}<p id="${id}-help" class="help">${help}</p>
</div>
`;
}

/**
 * The parameters form. Only the parameters the model accepts are shown;
 * the others are listed as not accepted (their stored values are kept but
 * not sent).
 * @param {object} ctx {t, locale, numberLocale…}
 * @param {object} options
 * @param {object} options.settings stored settings
 * @param {object|null} options.model normalised model (null if unknown)
 * @param {string} options.modelName
 * @param {string} options.action URL the form posts to
 * @param {string} options.returnUrl page to go back to (without JavaScript)
 * @param {object} [options.values] texts typed by the user (form shown again)
 * @param {object} [options.errors] field -> error code (parseParametersForm)
 * @param {object} [options.features] {serverTools} (web access offered)
 * @param {boolean} [options.dialog] rendered in the dialog: Cancel button
 *   instead of a link back, no error summary (focus goes to the first
 *   invalid field)
 */
/**
 * One access as a group of radio buttons No / Yes (step 27), with its help.
 * @param {string} name webAccess | conversationsAccess (field name)
 * @param {string} key locale key prefix: web | conversations
 */
function yesNoFieldset(ctx, { name, key, settings, values, errors, available }) {
  const current = values && name in values ? values[name] : (settings[name] === true ? 'yes' : 'no');
  const checked = current === 'yes' ? 'yes' : 'no';
  const error = errors[name] ? errorText(ctx, name, available) : null;
  const id = `param-${key}`;
  return html`<fieldset class="field ${key}-access" aria-describedby="${error ? `${id}-error ` : ''}${id}-help">
<legend>${ctx.t(`parameters.${key}`)}</legend>
${error ? html`<p id="${id}-error" class="field-error">${error}</p>
` : ''}${['no', 'yes'].map((value, i) => html`<div class="radio"><input type="radio" id="${id}-${i}" name="${name}" value="${value}"${value === checked ? html` checked` : ''}${error && i === 0 ? html` aria-invalid="true"` : ''}> <label for="${id}-${i}">${ctx.t(`parameters.${key}Access.${value}`)}</label></div>
`)}<p id="${id}-help" class="help">${ctx.t(`parameters.${key}Help`)}</p>
</fieldset>
`;
}

export function parametersForm(ctx, { settings = {}, model, modelName, action, returnUrl, values = null, errors = {}, dialog = false, features = {} }) {
  const available = availableParameters(model, features);
  const shown = (name, stored, format) => (values && name in values ? values[name] : (stored === null || stored === undefined ? '' : format(stored)));
  // Field value: every decimal kept, no digit grouping.
  const plain = (n) => new Intl.NumberFormat(numberLocale(ctx), { maximumFractionDigits: 20, useGrouping: false }).format(n);
  const errorFor = (field) => (errors[field] ? errorText(ctx, field, available) : null);
  const hasErrors = Object.keys(errors).length > 0;

  const unsupported = [];
  if (model?.supportedParameters?.length) {
    if (!available.temperature) unsupported.push(ctx.t('parameters.temperature'));
    if (!available.maxTokens) unsupported.push(ctx.t('parameters.maxTokens'));
    if (!available.reasoning) unsupported.push(ctx.t('parameters.reasoning'));
  }
  if (!available.tools && settings.workspaceAccess && settings.workspaceAccess !== 'none') unsupported.push(ctx.t('parameters.workspace'));
  if (!available.web && settings.webAccess === true) unsupported.push(ctx.t('parameters.web'));
  if (!available.tools && settings.conversationsAccess === true) unsupported.push(ctx.t('parameters.conversations'));

  // Access (step 25; step 27: web, only with server tools, and
  // conversations): one group of radio buttons per access, inside a
  // fieldset "Access".
  let accessFieldset = '';
  if (available.tools) {
    const current = values && 'workspaceAccess' in values ? values.workspaceAccess : (settings.workspaceAccess ?? 'none');
    const checked = WORKSPACE_ACCESS.includes(current) ? current : 'none';
    const error = errors.workspaceAccess ? errorText(ctx, 'workspaceAccess', available) : null;
    accessFieldset = html`<fieldset class="field access-field">
<legend>${ctx.t('parameters.access')}</legend>
<fieldset class="field workspace-access" aria-describedby="${error ? 'param-workspace-error ' : ''}param-workspace-help">
<legend>${ctx.t('parameters.workspace')}</legend>
${error ? html`<p id="param-workspace-error" class="field-error">${error}</p>
` : ''}${WORKSPACE_ACCESS.map((value, i) => html`<div class="radio"><input type="radio" id="param-workspace-${i}" name="workspaceAccess" value="${value}"${value === checked ? html` checked` : ''}${error && i === 0 ? html` aria-invalid="true"` : ''}> <label for="param-workspace-${i}">${ctx.t(`parameters.workspaceAccess.${value}`)}</label></div>
`)}<p id="param-workspace-help" class="help">${ctx.t('parameters.workspaceHelp')}</p>
</fieldset>
${available.web ? yesNoFieldset(ctx, { name: 'webAccess', key: 'web', settings, values, errors, available }) : ''}${yesNoFieldset(ctx, { name: 'conversationsAccess', key: 'conversations', settings, values, errors, available })}</fieldset>
`;
  }

  let effortFieldset = '';
  if (available.reasoning) {
    const current = values && 'reasoningEffort' in values ? values.reasoningEffort : (settings.reasoningEffort ?? '');
    const checked = available.reasoning.efforts.includes(current) ? current : '';
    const defaultLabel = available.reasoning.defaultEffort
      ? ctx.t('parameters.effortDefaultNamed', { effort: effortName(ctx, available.reasoning.defaultEffort) })
      : ctx.t('parameters.effortDefault');
    const error = errorFor('reasoningEffort');
    const options = [{ value: '', label: defaultLabel }, ...available.reasoning.efforts.map((e) => ({ value: e, label: effortName(ctx, e) }))];
    effortFieldset = html`<fieldset class="field effort-field"${error ? html` aria-describedby="param-reasoningEffort-error"` : ''}>
<legend>${ctx.t('parameters.reasoning')}</legend>
${error ? html`<p id="param-reasoningEffort-error" class="field-error">${error}</p>
` : ''}${options.map((o, i) => html`<div class="radio"><input type="radio" id="param-effort-${i}" name="reasoningEffort" value="${o.value}"${o.value === checked ? html` checked` : ''}${error && i === 0 ? html` aria-invalid="true"` : ''}> <label for="param-effort-${i}">${o.label}</label></div>
`)}</fieldset>
`;
  }

  const temperatureHelp = available.defaultTemperature !== null
    ? ctx.t('parameters.temperatureHelpDefault', { value: formatNumber(ctx, available.defaultTemperature) })
    : ctx.t('parameters.temperatureHelp', { value: formatNumber(ctx, SUGGESTED_TEMPERATURE) });
  const maxTokensHelp = available.maxOutput
    ? ctx.t('parameters.maxTokensHelpLimit', { max: formatNumber(ctx, available.maxOutput) })
    : ctx.t('parameters.maxTokensHelp', { value: formatNumber(ctx, SUGGESTED_MAX_TOKENS) });

  return html`<form id="parameters-form" class="parameters-form" method="post" action="${action}" novalidate>
<input type="hidden" name="return" value="${returnUrl}">
<p class="parameters-model">${ctx.t('parameters.forModel', { name: modelName })}</p>
${hasErrors && !dialog ? html`<p class="field-error error-summary">${ctx.t('parameters.errorSummary')}</p>
` : ''}${available.temperature ? textField(ctx, {
    name: 'temperature', label: ctx.t('parameters.temperature'), value: shown('temperature', settings.temperature, plain),
    help: temperatureHelp, error: errorFor('temperature'), inputmode: 'decimal',
  }) : ''}${available.maxTokens ? textField(ctx, {
    name: 'maxTokens', label: ctx.t('parameters.maxTokens'), value: shown('maxTokens', settings.maxTokens, plain),
    help: maxTokensHelp, error: errorFor('maxTokens'), inputmode: 'numeric',
  }) : ''}${effortFieldset}${accessFieldset}${unsupported.length ? html`<p class="help parameters-unsupported">${ctx.t('parameters.notSupported', { list: unsupported.join(', ') })}</p>
` : ''}<div class="dialog-actions">
<button type="submit">${ctx.t('parameters.save')}</button>
${dialog ? html`<button type="button" class="dialog-cancel">${ctx.t('parameters.cancel')}</button>` : html`<a href="${returnUrl}">${ctx.t('parameters.back')}</a>`}
</div>
</form>`;
}

/** Parameters page (without JavaScript). */
export function parametersPageBody(ctx, options) {
  return html`<h1>${ctx.t('parameters.title')}</h1>
${parametersForm(ctx, { ...options, dialog: false })}`;
}

/**
 * Dialog shell, filled by app.js with the form fragment each time it opens.
 * Its title is an H1 (modal: the page behind is inert); loading and save
 * failures are reported by the dialog's own alert element.
 */
export function parametersDialog(ctx) {
  return html`<dialog id="parameters-dialog" class="parameters-dialog" aria-labelledby="parameters-dialog-heading">
<h1 id="parameters-dialog-heading">${ctx.t('parameters.title')}</h1>
<p id="parameters-status" role="alert"></p>
<div id="parameters-dialog-content"></div>
</dialog>`;
}
