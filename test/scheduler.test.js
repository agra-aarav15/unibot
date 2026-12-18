'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { openStore } = require('../src/store');
const {
  localDateKey,
  decide,
  enqueueDailyRun,
  noteDailyJob
} = require('../src/core/scheduler');

test('scheduler: localDateKey is the local calendar day', () => {
  const d = new Date(2026, 0, 5, 23, 59, 0);
  assert.equal(localDateKey(d), '2026-01-05');
  const early = new Date(2026, 0, 6, 0, 1, 0);
  assert.equal(localDateKey(early), '2026-01-06');
});

test('scheduler: first check of the day wants a run', () => {
  const store = openStore(':memory:');
  const out = decide({ store, now: new Date('2026-03-01T08:00:00') });
  assert.equal(out.shouldRun, true);
  assert.equal(out.runDate, '2026-03-01');
  store.close();
});

test('scheduler: enqueueDailyRun is idempotent for the same day', () => {
  const store = openStore(':memory:');
  const now = new Date(2026, 2, 1, 8, 0, 0);
  const first = enqueueDailyRun({ store, now });
  assert.equal(first.queued, true);

  const second = enqueueDailyRun({ store, now });
  assert.equal(second.queued, false);
  assert.equal(second.job.id, first.job.id);

  const third = decide({ store, now });
  assert.equal(third.shouldRun, false);
  store.close();
});

test('scheduler: a new day queues a new job', () => {
  const store = openStore(':memory:');
  enqueueDailyRun({ store, now: new Date(2026, 2, 1, 8, 0, 0) });
  const next = enqueueDailyRun({ store, now: new Date(2026, 2, 2, 8, 0, 0) });
  assert.equal(next.queued, true);
  assert.equal(store.pendingCount(), 2);
  store.close();
});

test('scheduler: force enqueues a second run on an already-run day', () => {
  const store = openStore(':memory:');
  const now = new Date(2026, 2, 1, 8, 0, 0);
  enqueueDailyRun({ store, now });
  const forced = enqueueDailyRun({ store, now, force: true });
  assert.equal(forced.queued, true);
  store.close();
});

test('scheduler: a sleeping laptop catches up on first tick of the day', () => {
  const store = openStore(':memory:');
  // Yesterday ran; nothing today.
  enqueueDailyRun({ store, now: new Date(2026, 4, 10, 9, 0, 0) });
  const morning = decide({ store, now: new Date(2026, 4, 11, 14, 30, 0) });
  assert.equal(morning.shouldRun, true);
  assert.equal(morning.runDate, '2026-05-11');
  store.close();
});

test('scheduler: noteDailyJob is a cheap same-day check', () => {
  const store = openStore(':memory:');
  const now = new Date(2026, 6, 1, 9, 0, 0);
  assert.equal(noteDailyJob({ store, now }), false);
  enqueueDailyRun({ store, now });
  assert.equal(noteDailyJob({ store, now }), true);
  store.close();
});