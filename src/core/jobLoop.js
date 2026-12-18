'use strict';

/**
 * Durable job loop.
 *
 * Jobs live in SQLite, so a crash or a closed laptop never loses work: whatever
 * was `running` is put back on the queue at boot and picked up again. Handlers
 * are registered per job kind and must be safe to run more than once.
 */
class JobLoop {
  constructor({ store, handlers, log = console, idleMs = 30_000, clock = () => new Date() }) {
    this.store = store;
    this.handlers = handlers || {};
    this.log = log;
    this.idleMs = idleMs;
    this.clock = clock;
    this.running = false;
    this.stopping = false;
    this.wake = null;
    this.currentJobId = null;
  }

  register(kind, handler) {
    this.handlers[kind] = handler;
    return this;
  }

  /** Signal the loop that new work arrived. */
  kick() {
    if (this.wake) {
      const resolve = this.wake;
      this.wake = null;
      resolve();
    }
  }

  async processOne() {
    const job = this.store.claimNextJob(Object.keys(this.handlers));
    if (!job) return null;
    this.currentJobId = job.id;
    const handler = this.handlers[job.kind];
    try {
      const result = await handler(job, JSON.parse(job.payload || '{}'));
      this.store.finishJob(job.id, result);
      return { job: this.store.getJob(job.id), result, error: null };
    } catch (err) {
      const failed = this.store.failJob(job.id, err);
      this.log.error?.(`[job] ${job.kind} ${job.id} failed: ${err && err.message}`);
      return { job: failed, result: null, error: err };
    } finally {
      this.currentJobId = null;
    }
  }

  async drain() {
    const processed = [];
    for (;;) {
      const out = await this.processOne();
      if (!out) break;
      processed.push(out);
      if (this.stopping) break;
    }
    return processed;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.store.recoverRunningJobs();

    while (!this.stopping) {
      try {
        const out = await this.processOne();
        if (out) continue;
      } catch (err) {
        this.log.error?.(`[loop] ${err && err.stack ? err.stack : err}`);
      }
      if (this.stopping) break;
      await this.waitForWork();
    }
    this.running = false;
  }

  /** Sleep until kicked, or until the idle interval elapses. */
  waitForWork() {
    const { promise, resolve } = Promise.withResolvers();
    this.wake = resolve;
    const timer = setTimeout(() => resolve(), this.idleMs);
    timer.unref?.();
    return promise.finally(() => {
      clearTimeout(timer);
      if (this.wake === resolve) this.wake = null;
    });
  }

  stop() {
    this.stopping = true;
    this.kick();
  }
}

module.exports = { JobLoop };