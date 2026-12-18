'use strict';

/**
 * Calendar-day scheduler.
 *
 * The worker needs exactly one run per local calendar day. Instead of holding a
 * long timer and hoping the process stays up, every tick checks the date and
 * asks the store for the newest job keyed to today; if none exists one is
 * enqueued. A machine that was asleep at 09:00 therefore catches up the first
 * time it is awake, and a restart never double-runs a day.
 */
function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function idempotencyKeyFor(runDate, kind = 'daily-run') {
  return `${kind}:${runDate}`;
}

/**
 * Decide whether a run should be queued now.
 * Returns { shouldRun, reason, runDate }.
 */
function decide({ store, now = new Date(), kind = 'daily-run' }) {
  const runDate = localDateKey(now);
  const existing = store.jobForDate(runDate, kind);
  if (existing) {
    return { shouldRun: false, reason: `already queued (${existing.status})`, runDate, job: existing };
  }
  return { shouldRun: true, reason: 'no run for today', runDate, job: null };
}

function enqueueDailyRun({ store, now = new Date(), kind = 'daily-run', force = false }) {
  const runDate = localDateKey(now);
  const key = idempotencyKeyFor(runDate, kind);
  const existing = store.jobForDate(runDate, kind);
  if (existing && !force) {
    return { queued: false, runDate, job: existing };
  }
  const job = store.enqueueJob({
    kind,
    runDate,
    idempotencyKey: force ? `${key}:${Date.now()}` : key,
    payload: { runDate, manual: force }
  });
  return { queued: true, runDate, job };
}

/**
 * Tick loop: check on an interval (default 60s) whether today's run exists.
 * Cheap enough to leave running for months.
 */
class Scheduler {
  constructor({ store, enqueue = enqueueDailyRun, intervalMs = 60_000, log = console, clock = () => new Date() }) {
    this.store = store;
    this.enqueue = enqueue;
    this.intervalMs = intervalMs;
    this.log = log;
    this.clock = clock;
    this.timer = null;
    this.onQueued = null;
  }

  tick() {
    const decision = decide({ store: this.store, now: this.clock() });
    if (!decision.shouldRun) return decision;
    const out = this.enqueue({ store: this.store, now: this.clock() });
    if (out.queued) {
      this.log.log?.(`[scheduler] queued daily run for ${out.runDate}`);
      this.onQueued?.(out.job);
    }
    return { ...decision, shouldRun: out.queued, queued: out.queued, job: out.job };
  }

  start() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        this.log.error?.(`[scheduler] ${err && err.stack ? err.stack : err}`);
      }
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** True when today's run has already been queued, run, or failed. */
function noteDailyJob({ store, now = new Date(), kind = 'daily-run' }) {
  return Boolean(store.jobForDate(localDateKey(now), kind));
}

module.exports = {
  localDateKey,
  idempotencyKeyFor,
  decide,
  enqueueDailyRun,
  noteDailyJob,
  Scheduler
};