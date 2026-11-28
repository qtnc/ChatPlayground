// Models list: fetched from {baseUrl}models, cached raw (with its fetch date)
// through the storage interface so it survives a restart, refreshed after
// config.modelsRefreshHours. If a fetch fails, the previous cache (even
// stale) is used. The list is normalised for display and selection.

const FETCH_TIMEOUT_MS = 30_000;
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

/** Absolute http(s) URL of a link of the /models response, or null. */
function absoluteUrl(value, baseUrl) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * One model of the /models response, normalised.
 * @param {object} raw entry of data[]
 * @param {object} [options]
 * @param {string} [options.baseUrl] resolves relative links (links.details)
 * @returns {object|null} null if the entry has no usable id
 */
export function normalizeModel(raw, { baseUrl } = {}) {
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
    // links.details: per-provider details (JSON, OpenRouter endpoints API).
    detailsUrl: baseUrl ? absoluteUrl(raw.links?.details, baseUrl) : null,
    huggingFaceUrl: typeof raw.hugging_face_id === 'string' && raw.hugging_face_id.trim()
      ? `https://huggingface.co/${raw.hugging_face_id.trim().split('/').map(encodeURIComponent).join('/')}`
      : null,
  };
}

/**
 * Normalised list from a raw /models response: models with a text output
 * only, sorted by name (case-insensitive), then id.
 */
export function normalizeModels(response, options = {}) {
  const data = Array.isArray(response?.data) ? response.data : [];
  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  return data
    .map((raw) => normalizeModel(raw, options))
    .filter((m) => m && m.outputModalities.includes('text'))
    .sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.id, b.id));
}

/**
 * @param {object} deps
 * @param {object} deps.config {baseUrl, extraHeaders, modelsRefreshHours}
 * @param {object} deps.storage storage interface (getModelsCache / saveModelsCache)
 * @param {() => string|null} [deps.getApiKey]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {() => number} [deps.now] current time in ms (tests)
 * @returns {{nameOf(id): string, peek(id): object|null, list(): Promise<Array>, get(id): Promise<object|null>, refresh(): Promise<Array>}}
 */
export function createModels({ config, storage, getApiKey = () => null, fetchImpl = fetch, now = Date.now }) {
  const maxAgeMs = (config.modelsRefreshHours ?? 24) * 3600 * 1000;
  let cache = null; // {fetchedAt (ISO), models (normalised), byId}
  let loading = null; // promise of the current load, shared by concurrent callers

  const isFresh = (c) => c && now() - Date.parse(c.fetchedAt) < maxAgeMs;

  function fromRaw(fetchedAt, data) {
    const models = normalizeModels(data, { baseUrl: config.baseUrl });
    return { fetchedAt, models, byId: new Map(models.map((m) => [m.id, m])) };
  }

  async function fetchRemote() {
    const headers = { Accept: 'application/json', ...config.extraHeaders };
    const key = getApiKey();
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetchImpl(new URL('models', config.baseUrl), { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.data)) throw new Error('Unexpected response (no data array)');
    return data;
  }

  async function load(force) {
    if (!force && isFresh(cache)) return cache;
    if (!cache) {
      try {
        const stored = await storage.getModelsCache();
        if (stored?.fetchedAt && stored.data) cache = fromRaw(stored.fetchedAt, stored.data);
      } catch (err) {
        console.warn(`Models: cannot read the cache: ${err.message}`);
      }
      if (!force && isFresh(cache)) return cache;
    }
    try {
      const data = await fetchRemote();
      const fetchedAt = new Date(now()).toISOString();
      cache = fromRaw(fetchedAt, data);
      try {
        await storage.saveModelsCache({ fetchedAt, data });
      } catch (err) {
        console.warn(`Models: cannot save the cache: ${err.message}`);
      }
    } catch (err) {
      if (!cache) throw err;
      console.warn(`Models: fetch failed (${err.message}), using the cache of ${cache.fetchedAt}`);
      // Do not retry on every call: try again after a short delay.
      cache = { ...cache, fetchedAt: new Date(now() - maxAgeMs + 5 * 60 * 1000).toISOString() };
    }
    return cache;
  }

  function ensure(force = false) {
    if (!loading) loading = load(force).finally(() => { loading = null; });
    return loading;
  }

  return {
    /**
     * Display name from the list already in memory, without waiting for a
     * fetch (page rendering must not block on the network); the id if the
     * model is unknown or the list not loaded yet.
     */
    nameOf(id) {
      return cache?.byId.get(id)?.name ?? id;
    },
    /** A model from the list already in memory (no fetch), or null. */
    peek(id) {
      return cache?.byId.get(id) ?? null;
    },
    /** Normalised models (empty array if no list could ever be loaded). */
    async list() {
      try {
        return (await ensure()).models;
      } catch (err) {
        console.warn(`Models: no list available: ${err.message}`);
        return [];
      }
    },
    /** A model by id, or null (unknown or no list). */
    async get(id) {
      try {
        return (await ensure()).byId.get(id) ?? null;
      } catch {
        return null;
      }
    },
    /** Fetch now (throws if the fetch fails and there is no cache). */
    async refresh() {
      return (await ensure(true)).models;
    },
  };
}
