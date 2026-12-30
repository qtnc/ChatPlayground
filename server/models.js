// Models list of every provider: fetched from {baseUrl}models, cached raw (with its fetch date)
// through the storage interface so it survives a restart, refreshed after
// config.modelsRefreshHours. If a fetch fails, the previous cache (even
// stale) is used. The list is normalised for display and selection.

import { fallbackProvider } from './providers.js';

const FETCH_TIMEOUT_MS = 30_000;
const RETRY_DELAY_MS = 60_000; // after a failed fetch without any cache
const PER_MILLION = 1_000_000;

/**
 * Price per million tokens from an OpenRouter price string (USD per token).
 * @returns {number|null} null when missing, invalid or negative (OpenRouter
 *   uses "-1" for routers whose price depends on the model chosen)
 */
export function pricePerMillion(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  // toPrecision removes floating point noise (0.000003 * 1e6 = 2.9999999999999996).
  return Number((n * PER_MILLION).toPrecision(12));
}

/**
 * Pricing of a normalised model in the per-token form of computeCost()
 * (server/llm.js), used when the provider returns no usage.cost (Groq…).
 * null when the model is unknown or its price varies (routers).
 */
export function tokenPricing(model) {
  if (!model?.pricing || model.variablePricing) return null;
  const perToken = (v) => (typeof v === 'number' ? v / PER_MILLION : undefined);
  const p = model.pricing;
  return { prompt: perToken(p.input), completion: perToken(p.output), input_cache_read: perToken(p.cacheRead), input_cache_write: perToken(p.cacheWrite) };
}

const stringList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const positiveInt = (v) => (Number.isInteger(v) && v > 0 ? v : null);

/**
 * Web page of a model on openrouter.ai (full description: the API gives it
 * cut), or null when the models do not come from openrouter.ai. The
 * /models response holds no such link: the URL is built from the id, as
 * the site does (https://openrouter.ai/<author>/<slug>; variants such as
 * ":free" and aliases such as "~author/x-latest" included).
 */
function openRouterPageUrl(id, baseUrl) {
  let host;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return null;
  }
  if (host !== 'openrouter.ai') return null;
  return `https://openrouter.ai/${id.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * One model of the /models response, normalised.
 * @param {object} raw entry of data[]
 * @param {object} [options]
 * @param {string} [options.baseUrl] provider base URL (openrouter.ai: model web page)
 * @param {string} [options.provider] name of the provider, kept in the model
 * @returns {object|null} null if the entry has no usable id
 */
export function normalizeModel(raw, { baseUrl, provider = null } = {}) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const arch = raw.architecture ?? {};
  const pricing = raw.pricing ?? {};
  // Groq: modalities at the top level, sampling parameters and features
  // ("tools", "reasoning"…) in two lists. Reasoning is not mapped: Groq
  // lists no efforts and expects reasoning_effort, not reasoning.effort.
  const inputModalities = arch.input_modalities ?? raw.input_modalities;
  const outputModalities = arch.output_modalities ?? raw.output_modalities;
  const supportedParameters = Array.isArray(raw.supported_parameters)
    ? stringList(raw.supported_parameters)
    : [...stringList(raw.supported_sampling_parameters), ...stringList(raw.supported_features).filter((f) => f === 'tools')];
  const prices = {
    input: pricePerMillion(pricing.prompt),
    output: pricePerMillion(pricing.completion),
    cacheRead: pricePerMillion(pricing.input_cache_read),
    cacheWrite: pricePerMillion(pricing.input_cache_write),
  };
  return {
    provider,
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.id,
    description: typeof raw.description === 'string' ? raw.description : '',
    inputModalities: stringList(inputModalities),
    // No modality information: assume a text model.
    outputModalities: Array.isArray(outputModalities) ? stringList(outputModalities) : ['text'],
    tools: supportedParameters.includes('tools'),
    pricing: prices,
    variablePricing: [pricing.prompt, pricing.completion].some((v) => v !== undefined && Number(v) < 0),
    contextLength: positiveInt(raw.context_length) ?? positiveInt(raw.top_provider?.context_length) ?? positiveInt(raw.context_window),
    maxCompletionTokens: positiveInt(raw.top_provider?.max_completion_tokens) ?? positiveInt(raw.max_completion_tokens),
    supportedParameters,
    defaultParameters: raw.default_parameters && typeof raw.default_parameters === 'object' ? raw.default_parameters : {},
    reasoning: raw.reasoning && typeof raw.reasoning === 'object' ? raw.reasoning : null,
    pageUrl: baseUrl ? openRouterPageUrl(raw.id, baseUrl) : null,
    huggingFaceUrl: typeof raw.hugging_face_id === 'string' && raw.hugging_face_id.trim()
      ? `https://huggingface.co/${raw.hugging_face_id.trim().split('/').map(encodeURIComponent).join('/')}`
      : null,
  };
}

/** Outputs the app can show (Chat Completions): text, generated images and audio. */
export const CHAT_OUTPUTS = Object.freeze(['text', 'image', 'audio']);

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const byName = (a, b) => collator.compare(a.name, b.name) || collator.compare(a.id, b.id);

/**
 * Normalised list from a raw /models response: models with at least one
 * output the app can show (text, image, audio; e.g. Groq's
 * "transcription" and "speech" models are left out: they do not use Chat
 * Completions), sorted by name (case-insensitive), then id.
 */
export function normalizeModels(response, options = {}) {
  const data = Array.isArray(response?.data) ? response.data : [];
  return data
    .map((raw) => normalizeModel(raw, options))
    .filter((m) => m && m.outputModalities.some((o) => CHAT_OUTPUTS.includes(o)))
    .sort(byName);
}

/**
 * Models of one provider (see createModels).
 * @returns {{cached(): object|null, ensure(force?: boolean): Promise<{models: Array, byId: Map}>}}
 */
function createProviderModels(provider, { config, storage, getApiKey, fetchImpl, now }) {
  const maxAgeMs = (config.modelsRefreshHours ?? 24) * 3600 * 1000;
  const label = `Models (${provider.name})`;
  let cache = null; // {fetchedAt (ISO), models (normalised), byId}
  let loading = null; // promise of the current load, shared by concurrent callers
  let failure = null; // {at, error}: last failed load without any cache

  const isFresh = (c) => c && now() - Date.parse(c.fetchedAt) < maxAgeMs;

  function fromRaw(fetchedAt, data) {
    const models = normalizeModels(data, { baseUrl: provider.baseUrl, provider: provider.name });
    return { fetchedAt, models, byId: new Map(models.map((m) => [m.id, m])) };
  }

  async function fetchRemote() {
    const headers = { Accept: 'application/json', ...provider.extraHeaders };
    const key = getApiKey(provider.name);
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetchImpl(new URL('models', provider.baseUrl), { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.data)) throw new Error('Unexpected response (no data array)');
    return data;
  }

  async function load(force) {
    if (!force && isFresh(cache)) return cache;
    if (!cache) {
      try {
        const stored = await storage.getModelsCache(provider.name);
        // Another baseUrl under the same name: not the same list.
        if (stored?.fetchedAt && stored.data && stored.baseUrl === provider.baseUrl) cache = fromRaw(stored.fetchedAt, stored.data);
      } catch (err) {
        console.warn(`${label}: cannot read the cache: ${err.message}`);
      }
      if (!force && isFresh(cache)) return cache;
    }
    if (!force && !cache && failure && now() - failure.at < RETRY_DELAY_MS) throw failure.error;
    try {
      const data = await fetchRemote();
      const fetchedAt = new Date(now()).toISOString();
      cache = fromRaw(fetchedAt, data);
      failure = null;
      try {
        await storage.saveModelsCache(provider.name, { provider: provider.name, baseUrl: provider.baseUrl, fetchedAt, data });
      } catch (err) {
        console.warn(`${label}: cannot save the cache: ${err.message}`);
      }
    } catch (err) {
      if (!cache) {
        console.warn(`${label}: no list available: ${err.cause?.code ?? err.message}`);
        failure = { at: now(), error: err };
        throw err;
      }
      console.warn(`${label}: fetch failed (${err.message}), using the cache of ${cache.fetchedAt}`);
      // Do not retry on every call: try again after a short delay.
      cache = { ...cache, fetchedAt: new Date(now() - maxAgeMs + 5 * 60 * 1000).toISOString() };
    }
    return cache;
  }

  return {
    cached: () => cache,
    ensure(force = false) {
      if (!loading) loading = load(force).finally(() => { loading = null; });
      return loading;
    },
  };
}

/**
 * Models of all the providers. A model is designated by a reference
 * {provider: name, model: id} (conversation settings can be given as is);
 * without a provider name, the first configured provider is meant.
 * @param {object} deps
 * @param {object} deps.config {providers, fallbackProvider, modelsRefreshHours}
 * @param {object} deps.storage storage interface (getModelsCache / saveModelsCache)
 * @param {(provider: string) => string|null} [deps.getApiKey]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {() => number} [deps.now] current time in ms (tests)
 */
export function createModels({ config, storage, getApiKey = () => null, fetchImpl = fetch, now = Date.now }) {
  const sources = new Map((config.providers ?? []).map((p) => [p.name, createProviderModels(p, { config, storage, getApiKey, fetchImpl, now })]));
  const sourceOf = (ref) => sources.get(ref?.provider ?? fallbackProvider(config)) ?? null;

  /** A model from the lists already in memory (no fetch), or null. */
  const peek = (ref) => sourceOf(ref)?.cached()?.byId.get(ref?.model) ?? null;

  /**
   * Display name from the list already in memory, without waiting for a
   * fetch (page rendering must not block on the network); the id if the
   * model is unknown or the list not loaded yet.
   */
  const nameOf = (ref) => peek(ref)?.name ?? ref?.model ?? '';

  /**
   * Models of every provider, sorted by name. A provider whose list could
   * not be loaded does not hide the others.
   * @returns {Promise<{models: Array, unavailable: string[]}>} unavailable:
   *   names of the providers without a list
   */
  async function load(force = false) {
    const names = [...sources.keys()];
    const results = await Promise.allSettled(names.map((name) => sources.get(name).ensure(force)));
    return {
      models: results.flatMap((r) => (r.status === 'fulfilled' ? r.value.models : [])).sort(byName),
      unavailable: names.filter((name, i) => results[i].status === 'rejected'),
    };
  }

  return {
    peek,
    nameOf,
    /** Display name with the provider: "GPT OSS 120B (Groq)". */
    labelOf(ref) {
      const provider = ref?.provider ?? fallbackProvider(config);
      return provider ? `${nameOf(ref)} (${provider})` : nameOf(ref);
    },
    load,
    /** Normalised models (empty array if no list could ever be loaded). */
    async list() {
      return (await load()).models;
    },
    /** A model by reference, or null (unknown or no list). */
    async get(ref) {
      try {
        return (await sourceOf(ref)?.ensure())?.byId.get(ref?.model) ?? null;
      } catch {
        return null;
      }
    },
    /** Fetch every list now. */
    refresh: () => load(true),
  };
}

// ---- Filters and sort of the model list (model dialog and page) ----

/** Input capabilities a model can be filtered by. */
export const MODEL_INPUT_FILTERS = Object.freeze(['text', 'image', 'audio', 'video', 'file']);
/** Output capabilities and tool calls. */
export const MODEL_OUTPUT_FILTERS = Object.freeze(['text', 'image', 'audio', 'tools']);
/** Sort orders: name (A to Z), price lowest first, price highest first. */
export const MODEL_SORTS = Object.freeze(['name', 'price', 'price-desc']);

/**
 * Filters of a query (?q=&in=image&in=audio&out=tools&sort=price); unknown
 * values are ignored.
 * @param {string[]} [providers] names of the providers (?provider=)
 * @returns {{text: string, providers: string[], input: string[], output: string[], sort: string}}
 */
export function parseModelFilters(query = {}, providers = []) {
  const list = (v, allowed) => [...new Set([].concat(v ?? []).filter((x) => typeof x === 'string' && allowed.includes(x)))];
  return {
    text: typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '',
    providers: list(query.provider, providers),
    input: list(query.in, MODEL_INPUT_FILTERS),
    output: list(query.out, MODEL_OUTPUT_FILTERS),
    sort: MODEL_SORTS.includes(query.sort) ? query.sort : 'name',
  };
}

/**
 * Price used to sort: input + output per million tokens; null when unknown
 * or variable (sorted last whatever the direction).
 */
export function modelPrice(model) {
  if (model.variablePricing) return null;
  const { input, output } = model.pricing ?? {};
  if ((input ?? null) === null && (output ?? null) === null) return null;
  return (input ?? 0) + (output ?? 0);
}

/**
 * True when the model has every capability asked for, belongs to one of the
 * providers (none given = any) and its name and id contain every word
 * of the text, in any order ("gemini latest" finds "Gemini Flash Latest").
 */
export function modelMatches(model, { text = '', providers = [], input = [], output = [] } = {}) {
  if (providers.length && !providers.includes(model.provider)) return false;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const searched = `${model.name} ${model.id}`.toLowerCase();
  if (!words.every((word) => searched.includes(word))) return false;
  if (!input.every((m) => model.inputModalities.includes(m))) return false;
  return output.every((m) => (m === 'tools' ? model.tools : model.outputModalities.includes(m)));
}

/** Models sorted (a new array; the list is sorted by name already). */
export function sortModels(list, sort = 'name') {
  if (sort !== 'price' && sort !== 'price-desc') return [...list];
  const sign = sort === 'price' ? 1 : -1;
  return list
    .map((m, i) => ({ m, i, p: modelPrice(m) }))
    .sort((a, b) => {
      if (a.p === null || b.p === null) return (a.p === null) - (b.p === null) || a.i - b.i;
      return sign * (a.p - b.p) || a.i - b.i;
    })
    .map((x) => x.m);
}

/** Filtered and sorted list. */
export function filterModels(list, filters) {
  return sortModels(list.filter((m) => modelMatches(m, filters)), filters.sort);
}
