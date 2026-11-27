// Page computation shared by the message list and the conversation list.

/**
 * @param {number} total number of items
 * @param {number|string|undefined} requestedPage 1-based page; invalid or
 *        missing -> `defaultPage` ("first" or "last"); out of range -> clamped
 * @param {number} perPage items per page (>= 1)
 * @param {"first"|"last"} [defaultPage]
 * @returns {{page: number, pageCount: number, perPage: number, total: number, start: number, end: number}}
 *          start/end: slice indexes of the items on this page
 */
export function paginate(total, requestedPage, perPage, defaultPage = 'first') {
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  let page = Number.parseInt(requestedPage, 10);
  if (!Number.isFinite(page) || String(requestedPage).trim() !== String(page)) {
    page = defaultPage === 'last' ? pageCount : 1;
  }
  page = Math.min(Math.max(page, 1), pageCount);
  const start = (page - 1) * perPage;
  return { page, pageCount, perPage, total, start, end: Math.min(start + perPage, total) };
}
