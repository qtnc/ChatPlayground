// Conversation totals near the prompt: a collapsed <details> whose summary
// names the main values ("Totals: 3 answers, $0.0012, context 12 %"), with
// the full list inside. Always rendered (hidden while there is no answer) so
// app.js can update it after each answer: it replaces the summary text
// (#totals-summary) and the content (#totals-content), keeping the
// <details> element, its open state and the focus on its summary.

import { html } from './html.js';
import { formatNumber, formatCost, numberLocale } from './messages.js';

/** Percentage: whole number from 10 %, else 2 significant digits (0.012 %). */
function formatPercent(ctx, ratio) {
  const digits = ratio >= 0.1 ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: 2 };
  return new Intl.NumberFormat(numberLocale(ctx), { style: 'percent', ...digits }).format(ratio);
}

function answersText(ctx, n) {
  return n === 1 ? ctx.t('totals.answersOne') : ctx.t('totals.answersOther', { n: formatNumber(ctx, n) });
}

/** Summary text (after "Totals:"). */
export function totalsSummary(ctx, totals) {
  const parts = [answersText(ctx, totals.answers)];
  if (totals.cost !== null) parts.push(formatCost(ctx, totals.cost));
  if (totals.context) {
    parts.push(totals.context.ratio !== null
      ? ctx.t('totals.contextShort', { percent: formatPercent(ctx, totals.context.ratio) })
      : ctx.t('totals.contextShortTokens', { n: formatNumber(ctx, totals.context.tokens) }));
  }
  return parts.join(', ');
}

/** Lines of the totals list (plain texts) and the models used. */
export function totalsLines(ctx, totals) {
  const lines = [ctx.t('totals.answers', { n: formatNumber(ctx, totals.answers) })];
  // Tool loops: more requests than answers.
  if (totals.requests > totals.answers) lines.push(ctx.t('totals.requests', { n: formatNumber(ctx, totals.requests) }));
  const parts = [];
  if (totals.promptTokens !== null) parts.push(ctx.t('stats.tokensIn', { n: formatNumber(ctx, totals.promptTokens) }));
  if (totals.completionTokens !== null) parts.push(ctx.t('stats.tokensOut', { n: formatNumber(ctx, totals.completionTokens) }));
  if (totals.cachedTokens) parts.push(ctx.t('stats.tokensCached', { n: formatNumber(ctx, totals.cachedTokens) }));
  if (totals.cacheWriteTokens) parts.push(ctx.t('stats.tokensCacheWrite', { n: formatNumber(ctx, totals.cacheWriteTokens) }));
  if (totals.reasoningTokens) parts.push(ctx.t('stats.tokensReasoning', { n: formatNumber(ctx, totals.reasoningTokens) }));
  if (parts.length) lines.push(ctx.t('stats.tokens', { list: parts.join(', ') }));
  if (totals.cost === null) lines.push(ctx.t('totals.costUnknown'));
  else if (totals.costUnknown > 0) lines.push(ctx.t('totals.costPartial', { cost: formatCost(ctx, totals.cost) }));
  else lines.push(ctx.t('stats.cost', { cost: formatCost(ctx, totals.cost) }));
  const title = totals.title;
  if (title) {
    const requests = title.requests === 1 ? ctx.t('totals.titleRequestsOne') : ctx.t('totals.titleRequestsOther', { n: formatNumber(ctx, title.requests) });
    lines.push(title.cost === null
      ? ctx.t('totals.titleNoCost', { requests })
      : ctx.t('totals.title', { requests, cost: formatCost(ctx, title.cost) }));
  }
  const c = totals.context;
  if (c) {
    lines.push(c.limit
      ? ctx.t('totals.context', { n: formatNumber(ctx, c.tokens), limit: formatNumber(ctx, c.limit), percent: formatPercent(ctx, c.ratio) })
      : ctx.t('totals.contextNoLimit', { n: formatNumber(ctx, c.tokens) }));
  }
  const models = totals.models.map(({ model, count }) => (count === 1
    ? ctx.t('totals.modelCountOne', { model })
    : ctx.t('totals.modelCountOther', { model, n: formatNumber(ctx, count) })));
  return { lines, models };
}

/** Inside of #totals-content. */
export function totalsContent(ctx, totals) {
  const { lines, models } = totalsLines(ctx, totals);
  return html`<ul class="totals-list">
${lines.map((line) => html`<li>${line}</li>
`)}${models.length ? html`<li>${ctx.t('totals.models')}
<ul>
${models.map((line) => html`<li>${line}</li>
`)}</ul>
</li>
` : ''}</ul>`;
}

/**
 * The totals block (hidden while the conversation has no answer).
 * @param {object} ctx
 * @param {object|null} totals conversationTotals() result, null on the new
 *   conversation page
 */
export function totalsBlock(ctx, totals) {
  const empty = !totals || totals.answers === 0;
  return html`<div id="conversation-totals" class="conversation-totals"${empty ? html` hidden` : ''}>
<details class="totals">
<summary>${ctx.t('totals.label')} <span id="totals-summary">${empty ? '' : totalsSummary(ctx, totals)}</span></summary>
<div id="totals-content">${empty ? '' : totalsContent(ctx, totals)}</div>
</details>
</div>`;
}
