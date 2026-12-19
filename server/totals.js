// Conversation totals, computed from the stored messages (so they are the
// same live and after reloading the page): tokens, cost, models used, and
// the context size of the last request.

import { normalizeUsage } from './llm.js';

const TOKEN_FIELDS = ['promptTokens', 'completionTokens', 'cachedTokens', 'cacheWriteTokens', 'reasoningTokens'];

/**
 * @param {Array} messages stored messages of a conversation
 * @param {object} [options]
 * @param {number|null} [options.contextLength] context length of the model
 *   (tokens), or null when unknown
 * @param {object|null} [options.titleUsage] conversation.titleUsage (title
 *   generation requests): its cost is added to the cost, nothing else
 * @returns {{
 *   answers: number, requests: number (upstream requests: tool rounds count),
 *   promptTokens: number|null, completionTokens: number|null,
 *   cachedTokens: number|null, cacheWriteTokens: number|null,
 *   reasoningTokens: number|null,
 *   cost: number|null, costUnknown: number,
 *   models: Array<{model: string, count: number}>,
 *   context: {tokens: number, limit: number|null, ratio: number|null}|null,
 *   title: {requests: number, cost: number|null}|null,
 * }}
 *   Token sums are null when no answer reported that value. cost is the sum
 *   of known costs (null if none is known); costUnknown counts the requests
 *   without a cost (+1 when a title request cost is unknown). title: title
 *   generation requests and their cost (included in cost), null if none. models: in order of first use. context: prompt +
 *   completion tokens of the last answer reporting usage (what the next
 *   request starts from), compared with contextLength.
 */
export function conversationTotals(messages, { contextLength = null, titleUsage = null } = {}) {
  const totals = {
    answers: 0,
    requests: 0,
    promptTokens: null,
    completionTokens: null,
    cachedTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    cost: null,
    costUnknown: 0,
    models: [],
    context: null,
    title: null,
  };
  const byModel = new Map();
  let last = null;
  let previousRole = null;
  let answerModels = new Set(); // models of the current answer (counted once per answer)
  for (const message of messages ?? []) {
    const role = message?.role;
    const startsAnswer = role !== 'user' && (previousRole === null || previousRole === 'user');
    previousRole = role;
    // Displayed answers: an answer and its tool rounds count once (step 25).
    if (startsAnswer) {
      totals.answers++;
      answerModels = new Set();
    }
    if (role !== 'assistant') continue;
    totals.requests++;
    const u = normalizeUsage(message.usage);
    if (u) {
      for (const field of TOKEN_FIELDS) {
        if (u[field] !== null) totals[field] = (totals[field] ?? 0) + u[field];
      }
      const tokens = u.promptTokens !== null || u.completionTokens !== null
        ? (u.promptTokens ?? 0) + (u.completionTokens ?? 0)
        : u.totalTokens;
      if (tokens !== null) last = tokens;
    }
    const cost = typeof message.cost === 'number' && Number.isFinite(message.cost) ? message.cost : u?.cost ?? null;
    if (cost === null) totals.costUnknown++;
    else totals.cost = (totals.cost ?? 0) + cost;
    // "id, provider": the same model id may come from several providers.
    const model = message.providerName && message.model ? `${message.model}, ${message.providerName}` : message.model;
    if (typeof model === 'string' && model && !answerModels.has(model)) {
      answerModels.add(model);
      const entry = byModel.get(model);
      if (entry) entry.count++;
      else {
        const created = { model, count: 1 };
        byModel.set(model, created);
        totals.models.push(created);
      }
    }
  }
  if (titleUsage && Number.isInteger(titleUsage.requests) && titleUsage.requests > 0) {
    const cost = typeof titleUsage.cost === 'number' && Number.isFinite(titleUsage.cost) ? titleUsage.cost : null;
    totals.title = { requests: titleUsage.requests, cost };
    if (cost !== null) totals.cost = (totals.cost ?? 0) + cost;
    if (cost === null || titleUsage.costUnknown > 0) totals.costUnknown++;
  }
  if (last !== null) {
    const limit = Number.isFinite(contextLength) && contextLength > 0 ? contextLength : null;
    totals.context = { tokens: last, limit, ratio: limit ? last / limit : null };
  }
  return totals;
}

/**
 * Context length to compare with: the selected model's (the next request
 * uses it), else the one of the model that gave the last answer (e.g. the
 * model actually chosen by a router).
 * @param {object} conversation
 * @param {{peek(ref): object|null}|null} models
 */
export function contextLengthFor(conversation, models) {
  if (!models) return null;
  const selected = models.peek(conversation?.settings)?.contextLength ?? null;
  if (selected) return selected;
  const lastModel = [...(conversation?.messages ?? [])].reverse().find((m) => m.role === 'assistant' && m.model);
  return lastModel ? models.peek({ provider: lastModel.providerName, model: lastModel.model })?.contextLength ?? null : null;
}
