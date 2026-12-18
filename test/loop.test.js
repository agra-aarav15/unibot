'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { openStore } = require('../src/store');
const { JobLoop } = require('../src/core/jobLoop');

const quiet = { log: () => {}, error: () => {} };

test('loop: processes a queued job and stores its result', async () => {
  const store = openStore(':memory:');
  const seen = [];
  const loop = new JobLoop({
    store,
    log: quiet,
    handlers: {
      'daily-run': async (job, payload) => {
        seen.push(payload);
        return { ok: true };
      }
    }
  });

  const job = store.enqueueJob({ kind: 'daily-run', payload: { runDate: '2026-01-01' } });
  const out = await loop.processOne();

  assert.equal(out.job.id, job.id);
  assert.equal(out.job.status, 'done');
  assert.deepEqual(seen, [{ runDate: '2026-01-01' }]);
  store.close();
});

test('loop: a throwing handler requeues the job instead of losing it', async () => {
  const store = openStore(':memory:');
  let calls = 0;
  const loop = new JobLoop({
    store,
    log: quiet,
    handlers: {
      'daily-run': async () => {
        calls += 1;
        if (calls === 1) throw new Error('transient');
        return { ok: true };
      }
    }
  });

  const job = store.enqueueJob({ kind: 'daily-run', maxAttempts: 3 });
  const first = await loop.processOne();
  assert.ok(first.error);
  assert.equal(store.getJob(job.id).status, 'queued');

  const second = await loop.processOne();
  assert.equal(second.error, null);
  assert.equal(store.getJob(job.id).status, 'done');
  assert.equal(calls, 2);
  store.close();
});

test('loop: drain empties the queue in order', async () => {
  const store = openStore(':memory:');
  const order = [];
  const loop = new JobLoop({
    store,
    log: quiet,
    handlers: {
      'daily-run': async (job) => {
        order.push(JSON.parse(job.payload).n);
        return true;
      }
    }
  });
  store.enqueueJob({ kind: 'daily-run', payload: { n: 1 } });
  store.enqueueJob({ kind: 'daily-run', payload: { n: 2 } });
  store.enqueueJob({ kind: 'daily-run', payload: { n: 3 } });

  const processed = await loop.drain();
  assert.equal(processed.length, 3);
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(store.pendingCount(), 0);
  store.close();
});

test('loop: unknown kinds stay queued for a future handler', async () => {
  const store = openStore(':memory:');
  const loop = new JobLoop({ store, log: quiet, handlers: { 'daily-run': async () => true } });
  const job = store.enqueueJob({ kind: 'later-feature' });
  const out = await loop.processOne();
  assert.equal(out, null);
  assert.equal(store.getJob(job.id).status, 'queued');
  store.close();
});

test('loop: recover-then-process survives a simulated crash', async () => {
  const store = openStore(':memory:');
  const job = store.enqueueJob({ kind: 'daily-run', maxAttempts: 1 });
  store.claimNextJob(['daily-run']); // process "dies" here

  const loop = new JobLoop({ store, log: quiet, handlers: { 'daily-run': async () => ({ ok: true }) } });
  store.recoverRunningJobs();
  const out = await loop.processOne();

  assert.equal(out.job.id, job.id);
  assert.equal(out.job.status, 'done');
  store.close();
});