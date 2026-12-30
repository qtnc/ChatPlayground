// Balance of the account at the providers (page /balance). There is no
// standard for it in OpenAI-compatible APIs: OpenRouter's endpoints are used
// (provider option `balance`), asked again each time the page is opened,
// never cached or stored. Neither request uses any quota.
//   GET {baseUrl}credits  {data: {total_credits, total_usage}}: the account;
//                         refused (403) to some keys, depending on the account
//   GET {baseUrl}key      {data: {limit, limit_remaining, usage,
//                         free_model_daily_requests…}}: the key itself

import { balanceEnabled } from './config.js';

const FETCH_TIMEOUT_MS = 15_000;

const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Account credits (USD) from a /credits response, or null. */
export function normalizeCredits(response) {
  const purchased = number(response?.data?.total_credits);
  const used = number(response?.data?.total_usage);
  if (purchased === null || used === null) return null;
  // toFixed removes floating point noise.
  return { remaining: Number((purchased - used).toFixed(9)), purchased, used };
}

/** Limits and usage of the key from a /key response, or null. */
export function normalizeKeyInfo(response) {
  const data = response?.data;
  if (!data || typeof data !== 'object') return null;
  const free = data.free_model_daily_requests;
  const remaining = number(free?.remaining);
  const limit = number(free?.limit);
  return {
    used: number(data.usage),
    limit: number(data.limit), // null = no limit
    limitRemaining: number(data.limit_remaining),
    freeRequests: remaining !== null && limit !== null ? { remaining, limit } : null,
  };
}

/**
 * @param {object} deps
 * @param {object} deps.config {providers}
 * @param {(provider: string) => string|null} [deps.getApiKey]
 * @param {typeof fetch} [deps.fetchImpl]
 */
export function createBalances({ config, getApiKey = () => null, fetchImpl = fetch }) {
  const providers = config.providers ?? [];

  async function ask(provider, path, normalize) {
    const headers = { Accept: 'application/json', ...provider.extraHeaders };
    const key = getApiKey(provider.name);
    if (key) headers.Authorization = `Bearer ${key}`;
    try {
      const res = await fetchImpl(new URL(path, provider.baseUrl), { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = normalize(await res.json());
      if (!result) throw new Error('Unexpected response');
      return result;
    } catch (err) {
      console.warn(`Balance (${provider.name}): ${path}: ${err.cause?.code ?? err.message}`);
      return null;
    }
  }

  return {
    /** True when at least one provider can give its balance. */
    available: providers.some(balanceEnabled),
    /**
     * One entry per provider. credits / key: null when they could not be
     * read (both null when supported is false).
     * @returns {Promise<Array<{provider: string, supported: boolean, credits: object|null, key: object|null}>>}
     */
    load: () => Promise.all(providers.map(async (provider) => {
      if (!balanceEnabled(provider)) return { provider: provider.name, supported: false, credits: null, key: null };
      const [credits, key] = await Promise.all([ask(provider, 'credits', normalizeCredits), ask(provider, 'key', normalizeKeyInfo)]);
      return { provider: provider.name, supported: true, credits, key };
    })),
  };
}
