// Pagination component shared by the message list and the conversation list.
//
//   <nav class="pagination" aria-label="…">
//     <p>Page X of Y</p>
//     <ul> First page | Previous page | Next page | Last page </ul>
//   </nav>
//
// Nothing is rendered when there is only one page. A link that would lead to
// the current page (first/previous on page 1, next/last on the last page) is
// rendered as plain text, so the layout stays stable and no link is useless.

import { html } from './html.js';

/**
 * URL from a path and query parameters (null/undefined values are omitted,
 * an array gives one parameter per value).
 * @param {string} path
 * @param {Record<string, string|number|null|undefined>} params
 */
export function buildUrl(path, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : [value]) {
      if (v !== null && v !== undefined) query.append(key, String(v));
    }
  }
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * @param {object} ctx {t}
 * @param {object} p paginate() result
 * @param {object} options
 * @param {string} options.label accessible name of the <nav>
 * @param {(page: number) => string} options.hrefFor URL of a page
 * @param {string} [options.className] extra class on the <nav>
 * @param {boolean} [options.inPlace] for a nav updated in place by app.js
 *   (model dialog): every command stays an <a> with data-move, the ones
 *   leading to the current page being unavailable links (no href) that can
 *   keep the focus
 */
export function renderPagination(ctx, p, { label, hrefFor, className = '', inPlace = false }) {
  if (!p || p.pageCount <= 1) return '';
  const moves = { 'pagination.first': 'first', 'pagination.previous': 'previous', 'pagination.next': 'next', 'pagination.last': 'last' };
  const inPlaceItem = (key, target) => (target === p.page
    ? html`<li><a data-move="${moves[key]}" role="link" aria-disabled="true" tabindex="-1">${ctx.t(key)}</a></li>`
    : html`<li><a data-move="${moves[key]}" href="${hrefFor(target)}">${ctx.t(key)}</a></li>`);
  const item = (key, target) => (inPlace ? inPlaceItem(key, target) : target === p.page
    ? html`<li><span class="pagination-current">${ctx.t(key)}</span></li>`
    : html`<li><a href="${hrefFor(target)}">${ctx.t(key)}</a></li>`);
  return html`<nav class="pagination${className ? ` ${className}` : ''}" aria-label="${label}">
<p class="pagination-status">${ctx.t('pagination.status', { page: p.page, count: p.pageCount })}</p>
<ul class="pagination-links">
${item('pagination.first', 1)}
${item('pagination.previous', Math.max(1, p.page - 1))}
${item('pagination.next', Math.min(p.pageCount, p.page + 1))}
${item('pagination.last', p.pageCount)}
</ul>
</nav>`;
}
