// Web citations (step 27): OpenRouter returns the pages found by its web
// search as `message.annotations` items of type "url_citation" ({url,
// title, content, start_index, end_index}; streamed as `delta.annotations`,
// concatenated by stream.js). They are taken out of the stored raw message
// (the excerpts are large and never needed upstream again) and kept as
// `citations: [{url, title}]`, shown after the content as "Sources".
// Other annotation types (e.g. OpenRouter's "file" annotations of parsed
// PDFs, worth re-sending) stay in raw.

const MAX_TITLE = 300;
const MAX_URL = 2000;

/** True for an http(s) URL. */
function isWebUrl(text) {
  if (typeof text !== 'string' || text.length > MAX_URL) return false;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Runs of white space (line breaks included) as one space. */
const oneLine = (text) => text.split(/\s+/).filter(Boolean).join(' ');

/**
 * @param {object} raw assistant message as returned (not changed)
 * @returns {{raw: object, citations: Array<{url, title}>}} raw without the
 *   url_citation annotations (the field removed when nothing is left);
 *   citations without duplicates (same URL), in their order
 */
export function extractCitations(raw) {
  if (!raw || !Array.isArray(raw.annotations)) return { raw, citations: [] };
  const citations = [];
  const seen = new Set();
  const others = [];
  for (const a of raw.annotations) {
    if (a?.type !== 'url_citation') {
      others.push(a);
      continue;
    }
    const c = a.url_citation ?? a; // some providers put the fields at the top level
    if (!isWebUrl(c.url) || seen.has(c.url)) continue;
    seen.add(c.url);
    const title = typeof c.title === 'string' ? oneLine(c.title).slice(0, MAX_TITLE) : '';
    citations.push({ url: c.url, title });
  }
  const out = { ...raw };
  if (others.length) out.annotations = others;
  else delete out.annotations;
  return { raw: out, citations };
}
