// Chat Completions client for OpenAI-compatible endpoints (OpenRouter first).
// No streaming. The API key comes from getApiKey() and never appears in
// errors, logs or results.

import { userContentParts } from './attachments.js';

/** Error kinds: http | provider | network | timeout | aborted | invalid_response */
export class LlmError extends Error {
  constructor(kind, message, { status = null, details = null, durationMs = null } = {}) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    this.status = status; // HTTP status when known
    this.details = details; // parsed provider error body, or a text excerpt
    this.durationMs = durationMs;
  }

  toJSON() {
    return { kind: this.kind, message: this.message, status: this.status, details: this.details, durationMs: this.durationMs };
  }
}

/** Fields of a message kept by the "standard" assistant messages mode. */
export const STANDARD_MESSAGE_FIELDS = ['role', 'content', 'name', 'tool_calls', 'tool_call_id'];

function standardMessage(raw) {
  const out = {};
  for (const key of STANDARD_MESSAGE_FIELDS) {
    if (raw[key] !== undefined && raw[key] !== null) out[key] = raw[key];
  }
  // Some providers reject a null content: an empty string is equivalent.
  if (out.content === undefined) out.content = '';
  return out;
}

/**
 * Convert stored messages to upstream messages. Stored assistant (and future
 * tool) messages keep the provider's message in `raw`: re-sent unchanged
 * (mode "raw", needed by OpenRouter for reasoning_details) or reduced to the
 * standard fields (mode "standard", for providers rejecting extra fields
 * such as reasoning or reasoning_content). Other messages are reduced to
 * {role, content}. Our metadata (date, usage, cost, model…) is never sent.
 * A user message with attachments gets an array of content parts (its
 * text, then one part per file, built from `files`: id -> Buffer); they are
 * re-sent on every request, like the text.
 */
export function toUpstreamMessages(messages, systemPrompt, { assistantMessages = 'raw', files = null } = {}) {
  const out = [];
  if (typeof systemPrompt === 'string' && systemPrompt.trim()) out.push({ role: 'system', content: systemPrompt });
  for (const m of messages) {
    if (!m.raw && Array.isArray(m.attachments) && m.attachments.length) {
      out.push({ role: m.role, content: userContentParts(m.content, m.attachments, files) });
    } else if (!m.raw) out.push({ role: m.role, content: m.content });
    else out.push(assistantMessages === 'standard' ? standardMessage(m.raw) : m.raw);
  }
  return out;
}

/**
 * Build the request body.
 * `extraBody` (config) is the base; explicit fields of this request win.
 * settings: {temperature, maxTokens, reasoningEffort} — null/undefined = provider default.
 * compat (config): {sessionIdField, assistantMessages, maxTokensField}, see
 * server/config.js; the defaults are OpenRouter's.
 * files: Map attachment id -> Buffer (attachments of the messages).
 */
export function buildRequestBody({ model, messages, systemPrompt, settings = {}, sessionId, extraBody = {}, compat = {}, files = null }) {
  const { sessionIdField = 'session_id', assistantMessages = 'raw', maxTokensField = 'max_tokens' } = compat;
  const body = { ...structuredClone(extraBody), model, messages: toUpstreamMessages(messages, systemPrompt, { assistantMessages, files }) };
  if (typeof settings.temperature === 'number') body.temperature = settings.temperature;
  if (Number.isInteger(settings.maxTokens) && settings.maxTokens > 0) body[maxTokensField] = settings.maxTokens;
  if (typeof settings.reasoningEffort === 'string' && settings.reasoningEffort) {
    body.reasoning = { ...(body.reasoning ?? {}), effort: settings.reasoningEffort };
  }
  // OpenRouter: sticky routing key for prompt caching (also pins the model
  // for routers). Not sent when sessionIdField is null/"" (strict providers).
  if (sessionId && sessionIdField) body[sessionIdField] = sessionId;
  return body;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Normalise a raw usage object; unknown values are null. */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    promptTokens: num(usage.prompt_tokens),
    completionTokens: num(usage.completion_tokens),
    totalTokens: num(usage.total_tokens),
    cachedTokens: num(usage.prompt_tokens_details?.cached_tokens),
    cacheWriteTokens: num(usage.prompt_tokens_details?.cache_write_tokens),
    reasoningTokens: num(usage.completion_tokens_details?.reasoning_tokens),
    cost: num(usage.cost),
  };
}

/**
 * Cost in USD: `usage.cost` when the provider returns it, otherwise computed
 * from model pricing (USD per token, strings as in OpenRouter /models).
 * Returns null when it cannot be determined.
 */
export function computeCost(usage, pricing) {
  const u = normalizeUsage(usage);
  if (!u) return null;
  if (u.cost !== null) return u.cost;
  if (!pricing || u.promptTokens === null || u.completionTokens === null) return null;
  const price = (key) => {
    const v = Number(pricing[key]);
    return Number.isFinite(v) ? v : null;
  };
  const prompt = price('prompt');
  const completion = price('completion');
  if (prompt === null || completion === null) return null;
  const cached = u.cachedTokens ?? 0;
  const written = u.cacheWriteTokens ?? 0;
  const cacheRead = price('input_cache_read') ?? prompt;
  const cacheWrite = price('input_cache_write') ?? prompt;
  const uncached = Math.max(0, u.promptTokens - cached - written);
  return uncached * prompt + cached * cacheRead + written * cacheWrite + u.completionTokens * completion;
}

function excerpt(text, max = 1000) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function providerMessage(body) {
  const e = body?.error;
  if (!e) return null;
  if (typeof e === 'string') return e;
  return e.message ?? JSON.stringify(e);
}

/**
 * @param {object} options
 * @param {object} options.config   loaded configuration
 * @param {() => string|null} options.getApiKey
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs] default: config.requestTimeoutSeconds
 */
export function createLlmClient({ config, getApiKey, fetchImpl = fetch, timeoutMs }) {
  const timeout = timeoutMs ?? config.requestTimeoutSeconds * 1000;
  const endpoint = new URL('chat/completions', config.baseUrl);

  function headers() {
    const h = { 'Content-Type': 'application/json', Accept: 'application/json', ...config.extraHeaders };
    const key = getApiKey();
    if (key) h.Authorization = `Bearer ${key}`;
    return h;
  }

  /**
   * One non-streaming chat completion.
   * @param {object} request {model, messages (stored format), systemPrompt, settings, sessionId, pricing?, files?}
   * @param {AbortSignal} [signal] aborts the request (stop button)
   * @returns {Promise<{id, model, provider, message, finishReason, usage, cost, durationMs}>}
   * @throws {LlmError}
   */
  async function complete(request, signal) {
    const body = buildRequestBody({
      ...request,
      extraBody: config.extraBody,
      compat: { sessionIdField: config.sessionIdField, assistantMessages: config.assistantMessages, maxTokensField: config.maxTokensField },
    });
    const timeoutSignal = AbortSignal.timeout(timeout);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const started = Date.now();
    const elapsed = () => Date.now() - started;

    let res;
    let text;
    try {
      res = await fetchImpl(endpoint, { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: combined });
      text = await res.text();
    } catch (err) {
      if (signal?.aborted) throw new LlmError('aborted', 'Request stopped', { durationMs: elapsed() });
      if (timeoutSignal.aborted) {
        throw new LlmError('timeout', `No answer after ${Math.round(timeout / 1000)} s`, { durationMs: elapsed() });
      }
      const cause = err.cause?.code || err.cause?.message || err.message;
      throw new LlmError('network', `Network error: ${cause}`, { durationMs: elapsed() });
    }

    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // handled below
    }

    if (!res.ok) {
      const message = providerMessage(json) ?? `HTTP ${res.status} ${res.statusText}`.trim();
      throw new LlmError('http', message, { status: res.status, details: json ?? excerpt(text), durationMs: elapsed() });
    }
    if (json === null) {
      throw new LlmError('invalid_response', 'The response is not valid JSON', { status: res.status, details: excerpt(text), durationMs: elapsed() });
    }
    if (json.error) {
      // OpenRouter can report a provider error inside an HTTP 200 response.
      throw new LlmError('provider', providerMessage(json), { status: json.error.code ?? res.status, details: json, durationMs: elapsed() });
    }
    const choice = json.choices?.[0];
    if (!choice?.message || typeof choice.message !== 'object') {
      throw new LlmError('invalid_response', 'The response contains no message', { status: res.status, details: json, durationMs: elapsed() });
    }

    return {
      id: json.id ?? null,
      model: json.model ?? request.model,
      provider: json.provider ?? null,
      message: choice.message,
      finishReason: choice.finish_reason ?? null,
      usage: json.usage ?? null,
      cost: computeCost(json.usage, request.pricing),
      durationMs: elapsed(),
    };
  }

  return { complete };
}
