// Streamed chat completions (step 22): Server-Sent Events parsing and
// reassembly of the chunks' deltas into one message of the same shape as a
// non-streamed `choices[0].message`, so storage, re-sending, display and
// totals do not depend on streaming. Pure functions, no I/O.

const LF = String.fromCharCode(10);
const CR = String.fromCharCode(13);

/**
 * Incremental SSE parser. feed() takes decoded text (any split, even in the
 * middle of a line) and returns the complete events found so far.
 * Events: {type: 'data', data} (data lines of one event joined with LF) or
 * {type: 'comment', text} (lines starting with ":", e.g. OpenRouter's
 * ": OPENROUTER PROCESSING" keep-alive). Other fields (event, id, retry)
 * are ignored.
 */
export class SseParser {
  constructor() {
    this.buffer = '';
    this.data = null; // data lines of the current event
  }

  feed(text) {
    this.buffer += text;
    const events = [];
    let start = 0;
    for (;;) {
      const lf = this.buffer.indexOf(LF, start);
      const cr = this.buffer.indexOf(CR, start);
      let end;
      let next;
      if (cr !== -1 && (lf === -1 || cr < lf)) {
        // CR or CRLF; a CR at the very end may be followed by LF later.
        if (cr === this.buffer.length - 1) break;
        end = cr;
        next = this.buffer[cr + 1] === LF ? cr + 2 : cr + 1;
      } else if (lf !== -1) {
        end = lf;
        next = lf + 1;
      } else break;
      this.line(this.buffer.slice(start, end), events);
      start = next;
    }
    this.buffer = this.buffer.slice(start);
    return events;
  }

  /** End of the stream: an unterminated last line / event is processed. */
  end() {
    const events = [];
    if (this.buffer) this.line(this.buffer.endsWith(CR) ? this.buffer.slice(0, -1) : this.buffer, events);
    this.buffer = '';
    this.line('', events);
    return events;
  }

  line(line, events) {
    if (line === '') {
      if (this.data !== null) events.push({ type: 'data', data: this.data.join(LF) });
      this.data = null;
      return;
    }
    if (line.startsWith(':')) {
      events.push({ type: 'comment', text: line.slice(1).trim() });
      return;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') (this.data ??= []).push(value);
  }
}

// Delta fields that only exist in streams and are not part of a message
// (Groq sends "channel": "analysis" with reasoning deltas).
const STREAM_ONLY_FIELDS = new Set(['channel']);

// Indexed arrays merged item by item; the listed string fields are
// concatenated, other values: last non-null value wins.
const INDEXED = {
  tool_calls: new Set(['arguments']),
  reasoning_details: new Set(['text', 'summary']),
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function mergeObject(target, patch, concat) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) continue;
    if (isObject(value)) target[key] = mergeObject(isObject(target[key]) ? target[key] : {}, value, concat);
    else if (typeof value === 'string' && concat.has(key) && typeof target[key] === 'string') target[key] += value;
    else target[key] = structuredClone(value);
  }
  return target;
}

function mergeIndexed(list, items, concat) {
  for (const item of items) {
    if (!isObject(item)) continue;
    const existing = Number.isInteger(item.index) ? list.find((x) => x.index === item.index) : null;
    if (existing) mergeObject(existing, item, concat);
    else list.push(mergeObject({}, item, concat));
  }
  return list;
}

/** Merge one delta into the message being built (mutated). */
export function mergeDelta(message, delta) {
  if (!isObject(delta)) return message;
  for (const [key, value] of Object.entries(delta)) {
    if (value === null || value === undefined || STREAM_ONLY_FIELDS.has(key)) continue;
    if (key === 'role') message.role = value;
    else if (INDEXED[key] && Array.isArray(value)) message[key] = mergeIndexed(message[key] ?? [], value, INDEXED[key]);
    else if (key === 'audio' && isObject(value)) message.audio = mergeObject(message.audio ?? {}, value, new Set(['data', 'transcript']));
    else if (typeof value === 'string') message[key] = (typeof message[key] === 'string' ? message[key] : '') + value;
    else if (Array.isArray(value)) message[key] = [...(Array.isArray(message[key]) ? message[key] : []), ...structuredClone(value)];
    else if (isObject(value)) message[key] = mergeObject(isObject(message[key]) ? message[key] : {}, value, new Set());
    else message[key] = value;
  }
  return message;
}

const nonEmpty = (v) => typeof v === 'string' && v.length > 0;

/** True when a delta carries model output (time to first token). */
export function hasOutput(delta) {
  if (!isObject(delta)) return false;
  return nonEmpty(delta.content) || nonEmpty(delta.reasoning) || nonEmpty(delta.reasoning_content)
    || (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0)
    || (Array.isArray(delta.images) && delta.images.length > 0)
    || (Array.isArray(delta.reasoning_details) && delta.reasoning_details.some((d) => nonEmpty(d?.text) || nonEmpty(d?.summary) || nonEmpty(d?.data)))
    || (isObject(delta.audio) && (nonEmpty(delta.audio.data) || nonEmpty(delta.audio.transcript)));
}

/**
 * Collects the chunks of one streamed completion.
 * add(chunk, now) for each parsed `data` JSON (except [DONE]); result()
 * returns {id, model, provider, message, finishReason, usage} like a
 * non-streamed response; firstOutputAt = `now` of the first chunk with
 * output (null if none yet).
 */
export class StreamAccumulator {
  constructor() {
    this.id = null;
    this.model = null;
    this.provider = null;
    this.message = {};
    this.finishReason = null;
    this.usage = null;
    this.firstOutputAt = null;
    this.chunks = 0;
  }

  add(chunk, now = Date.now()) {
    if (!isObject(chunk)) return;
    this.chunks++;
    this.id ??= typeof chunk.id === 'string' ? chunk.id : null;
    this.model ??= typeof chunk.model === 'string' ? chunk.model : null;
    this.provider ??= typeof chunk.provider === 'string' ? chunk.provider : null;
    if (isObject(chunk.usage)) this.usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) ? chunk.choices.find((c) => (c?.index ?? 0) === 0) : null;
    if (!choice) return;
    if (choice.finish_reason) this.finishReason = choice.finish_reason;
    const delta = choice.delta ?? choice.message;
    if (this.firstOutputAt === null && hasOutput(delta)) this.firstOutputAt = now;
    mergeDelta(this.message, delta);
  }

  /** True when some output (content, reasoning, files, tool calls) arrived. */
  hasOutput() {
    return this.firstOutputAt !== null;
  }

  result() {
    const message = structuredClone(this.message);
    message.role ??= 'assistant';
    if (message.content === undefined) message.content = '';
    // Non-streamed tool calls have no index (some providers reject it).
    if (Array.isArray(message.tool_calls)) message.tool_calls = message.tool_calls.map(({ index, ...call }) => call);
    return { id: this.id, model: this.model, provider: this.provider, message, finishReason: this.finishReason, usage: this.usage };
  }
}
