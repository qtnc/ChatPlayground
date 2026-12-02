// Generation parameters (temperature, max tokens, reasoning effort): which
// ones a model accepts, parsing of the parameters form, and the settings
// actually sent upstream.
//
// A parameter is offered when the model accepts it (its supported_parameters
// from /models). When the model is unknown (list not loaded, or no
// supported_parameters), temperature and max tokens are offered, reasoning
// effort is not. Values stored for a parameter the current model does not
// accept are kept (they apply again after switching back to a model that
// accepts it) but are not sent.
//
// Access (step 25): workspaceAccess none | read | write, offered only for a
// model supporting tools; with another model no tool is sent (the stored
// value is kept, like the parameters).
// Step 27: webAccess and conversationsAccess (booleans), also only for a
// model supporting tools; web access also needs OpenRouter server tools
// (features.serverTools, config serverTools).

import { WORKSPACE_ACCESS } from './tools.js';

/** Known reasoning efforts, from the lowest to the highest. */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** Efforts offered when a model supports reasoning without listing its efforts. */
const DEFAULT_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

export const TEMPERATURE_MIN = 0;
export const TEMPERATURE_MAX = 2;
/** Upper bound of max tokens when the model does not give its maximum output. */
export const MAX_TOKENS_LIMIT = 10_000_000;
/** Suggestions shown when the model gives no default. */
export const SUGGESTED_TEMPERATURE = 0.7;
export const SUGGESTED_MAX_TOKENS = 4096;

const effortRank = (e) => {
  const i = REASONING_EFFORTS.indexOf(e);
  return i === -1 ? REASONING_EFFORTS.length : i;
};

/**
 * Parameters offered for a model.
 * @param {object|null} model normalised model (models.js), null if unknown
 * @param {object} [features] {serverTools: boolean}
 * @returns {{temperature: boolean, maxTokens: boolean, tools: boolean, web: boolean,
 *   reasoning: null|{efforts: string[], defaultEffort: string|null},
 *   defaultTemperature: number|null, maxOutput: number|null}}
 */
export function availableParameters(model, features = {}) {
  const supported = model?.supportedParameters ?? [];
  const known = supported.length > 0;
  let reasoning = null;
  if (known && (supported.includes('reasoning') || supported.includes('reasoning_effort'))) {
    const listed = Array.isArray(model.reasoning?.supported_efforts)
      ? model.reasoning.supported_efforts.filter((e) => typeof e === 'string' && /^[a-z]+$/.test(e))
      : [];
    let efforts = listed.length ? [...new Set(listed)] : [...DEFAULT_EFFORTS];
    if (model.reasoning?.mandatory === true) efforts = efforts.filter((e) => e !== 'none');
    efforts.sort((a, b) => effortRank(a) - effortRank(b));
    const defaultEffort = typeof model.reasoning?.default_effort === 'string' ? model.reasoning.default_effort : null;
    reasoning = { efforts, defaultEffort };
  }
  const defaultTemperature = model?.defaultParameters?.temperature;
  return {
    temperature: !known || supported.includes('temperature'),
    tools: model?.tools === true,
    web: model?.tools === true && features.serverTools === true,
    maxTokens: !known || supported.includes('max_tokens') || supported.includes('max_completion_tokens'),
    reasoning,
    defaultTemperature: typeof defaultTemperature === 'number' && Number.isFinite(defaultTemperature) ? defaultTemperature : null,
    maxOutput: model?.maxCompletionTokens ?? null,
  };
}

/**
 * Settings sent upstream: parameters the model does not accept are left
 * out (provider default). Other settings (model…) are unchanged.
 */
export function effectiveSettings(settings, model, features = {}) {
  const available = availableParameters(model, features);
  const out = { ...settings };
  if (!available.temperature) out.temperature = null;
  if (!available.maxTokens) out.maxTokens = null;
  if (!available.reasoning || !available.reasoning.efforts.includes(settings?.reasoningEffort)) out.reasoningEffort = null;
  out.workspaceAccess = available.tools && WORKSPACE_ACCESS.includes(settings?.workspaceAccess) ? settings.workspaceAccess : 'none';
  out.webAccess = available.web && settings?.webAccess === true;
  out.conversationsAccess = available.tools && settings?.conversationsAccess === true;
  return out;
}

// Digit group separators accepted in whole numbers: white space (incl. the
// narrow no-break space of French), apostrophes (Swiss), underscore.
const RIGHT_QUOTE = String.fromCharCode(0x2019);
const GROUP_SEPARATORS = new RegExp(`[\\s'${RIGHT_QUOTE}_]`, 'g');

/** Decimal number typed by the user ("0,7" or "0.7"), or NaN. */
export function parseDecimal(text) {
  const clean = String(text).trim().replace(',', '.');
  return /^[+]?(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : NaN;
}

/** Whole number typed by the user, digit group separators allowed ("4 096", "4'096"), or NaN. */
export function parseWholeNumber(text) {
  const clean = String(text).trim().replace(GROUP_SEPARATORS, '');
  return /^\d+$/.test(clean) ? Number(clean) : NaN;
}

/**
 * Parse the parameters form. Only the parameters offered for the model are
 * read; the others are not part of the patch (stored values are kept).
 * An empty field (or the "default" choice) means provider default (null).
 * @param {object} body form fields {temperature, maxTokens, reasoningEffort,
 *   workspaceAccess, webAccess, conversationsAccess ("yes" / "no")}
 * @param {object|null} model normalised model
 * @param {object} [features] {serverTools}
 * @returns {{patch: object, errors: object, values: object}}
 *   errors: field -> error code (temperature_range, max_tokens_range,
 *   invalid_effort, invalid_access); values: the typed texts, to show the form again
 */
export function parseParametersForm(body, model, features = {}) {
  const available = availableParameters(model, features);
  const patch = {};
  const errors = {};
  const values = {};
  const field = (name) => (typeof body?.[name] === 'string' ? body[name] : '');

  if (available.temperature) {
    const text = field('temperature');
    values.temperature = text;
    if (!text.trim()) patch.temperature = null;
    else {
      const n = parseDecimal(text);
      if (Number.isFinite(n) && n >= TEMPERATURE_MIN && n <= TEMPERATURE_MAX) patch.temperature = n;
      else errors.temperature = 'temperature_range';
    }
  }
  if (available.maxTokens) {
    const text = field('maxTokens');
    values.maxTokens = text;
    const limit = available.maxOutput ?? MAX_TOKENS_LIMIT;
    if (!text.trim()) patch.maxTokens = null;
    else {
      const n = parseWholeNumber(text);
      if (Number.isSafeInteger(n) && n >= 1 && n <= limit) patch.maxTokens = n;
      else errors.maxTokens = 'max_tokens_range';
    }
  }
  if (available.reasoning) {
    const value = field('reasoningEffort');
    values.reasoningEffort = value;
    if (!value) patch.reasoningEffort = null;
    else if (available.reasoning.efforts.includes(value)) patch.reasoningEffort = value;
    else errors.reasoningEffort = 'invalid_effort';
  }
  if (available.tools) {
    const value = field('workspaceAccess');
    values.workspaceAccess = value;
    if (!value) patch.workspaceAccess = 'none';
    else if (WORKSPACE_ACCESS.includes(value)) patch.workspaceAccess = value;
    else errors.workspaceAccess = 'invalid_access';
    const yesNo = (name, offered) => {
      if (!offered) return;
      const v = field(name);
      values[name] = v;
      if (!v || v === 'no') patch[name] = false;
      else if (v === 'yes') patch[name] = true;
      else errors[name] = 'invalid_access';
    };
    yesNo('webAccess', available.web);
    yesNo('conversationsAccess', true);
  }
  return { patch, errors, values };
}
