// Balance page (/balance): one H2 per provider, then its amounts.

import { html } from './html.js';
import { formatNumber, formatCost, numberLocale } from './messages.js';

/** Amount in USD with cents; more digits below one cent. */
function formatAmount(ctx, amount) {
  if (amount !== 0 && Math.abs(amount) < 0.01) return formatCost(ctx, amount);
  return new Intl.NumberFormat(numberLocale(ctx), { style: 'currency', currency: 'USD' }).format(amount);
}

/** Lines (plain texts) of a provider whose balance is supported. */
export function balanceLines(ctx, { credits, key }) {
  const lines = [];
  const amount = (name, value) => lines.push(ctx.t(`balance.${name}`, { amount: formatAmount(ctx, value) }));
  if (credits) {
    amount('remaining', credits.remaining);
    amount('purchased', credits.purchased);
    amount('used', credits.used);
  }
  if (key) {
    if (key.limit !== null && key.limitRemaining !== null) {
      lines.push(ctx.t('balance.keyLimit', { amount: formatAmount(ctx, key.limitRemaining), limit: formatAmount(ctx, key.limit) }));
    }
    if (!credits && key.used !== null) amount('keyUsed', key.used);
    if (key.freeRequests) {
      lines.push(ctx.t('balance.freeRequests', { n: formatNumber(ctx, key.freeRequests.remaining), limit: formatNumber(ctx, key.freeRequests.limit) }));
    }
  }
  return lines;
}

/** @param {Array} balances createBalances().load() result */
export function balanceBody(ctx, balances) {
  return html`<h1>${ctx.t('balance.title')}</h1>
${balances.map((b) => {
    const lines = b.supported ? balanceLines(ctx, b) : [];
    const problem = !b.supported ? 'balance.unsupported' : !b.credits ? 'balance.unavailable' : null;
    return html`<h2>${b.provider}</h2>
${problem ? html`<p>${ctx.t(problem)}</p>
` : ''}${lines.length ? html`<ul>
${lines.map((line) => html`<li>${line}</li>
`)}</ul>
` : ''}`;
  })}`;
}
