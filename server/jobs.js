// In-flight requests, at most one per conversation, independent of any
// WebSocket: a job keeps running when the page that started it is closed or
// navigates away. Listeners (sockets subscribed to the conversation) are
// notified through events.
//
// Events:
//   'start' {conversationId}
//   'end'   {conversationId, status: 'done' | 'error' | 'stopped', result?, error?}
//           (a stopped job has `error` when its task threw)

import { EventEmitter } from 'node:events';

export class JobBusyError extends Error {
  constructor(conversationId) {
    super(`A request is already in progress for conversation ${conversationId}`);
    this.name = 'JobBusyError';
  }
}

export class JobManager extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map(); // conversationId -> {controller, promise, startedAt}
  }

  isPending(conversationId) {
    return this.jobs.has(conversationId);
  }

  /** Date (ISO) the pending job started, or null. */
  startedAt(conversationId) {
    return this.jobs.get(conversationId)?.startedAt ?? null;
  }

  /**
   * Start a job. `task(signal)` performs the work; it must honour the signal.
   * The returned promise resolves with the 'end' event payload (never rejects).
   * @throws {JobBusyError} if a job is already pending for this conversation
   */
  start(conversationId, task) {
    if (this.jobs.has(conversationId)) throw new JobBusyError(conversationId);
    const controller = new AbortController();
    const job = { controller, startedAt: new Date().toISOString(), promise: null };
    this.jobs.set(conversationId, job);
    this.emit('start', { conversationId });

    job.promise = (async () => {
      let end;
      try {
        const result = await task(controller.signal);
        end = controller.signal.aborted
          ? { conversationId, status: 'stopped' }
          : { conversationId, status: 'done', result };
      } catch (error) {
        // A stopped job keeps its error: it may hold a partial answer.
        end = controller.signal.aborted
          ? { conversationId, status: 'stopped', error }
          : { conversationId, status: 'error', error };
      }
      this.jobs.delete(conversationId);
      this.emit('end', end);
      return end;
    })();
    return job.promise;
  }

  /** Abort the pending job of a conversation. Returns false if none. */
  stop(conversationId) {
    const job = this.jobs.get(conversationId);
    if (!job) return false;
    job.controller.abort();
    return true;
  }

  /** Abort everything (server shutdown). */
  stopAll() {
    for (const job of this.jobs.values()) job.controller.abort();
  }
}
