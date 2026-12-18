'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { openStore, newJobId } = require('../src/store');

test('store: settings round-trip JSON values', () => {
  const store = openStore(':memory:');
  store.setSetting('provider', { source: 'ollama', model: 'llama3.2:3b' });
  assert.deepEqual(store.getSetting('provider'), { source: 'ollama', model: 'llama3.2:3b' });
  assert.equal(store.getSetting('missing', 'fallback'), 'fallback');
  store.close();
});

test('store: enqueue + claim moves a job to running exactly once', () => {
  const store = openStore(':memory:');
  const job = store.enqueueJob({ kind: 'daily-run', payload: { runDate: '2026-01-01' } });
  assert.equal(job.status, 'queued');

  const claimed = store.claimNextJob(['daily-run']);
  assert.equal(claimed.id, job.id);
  assert.equal(claimed.status, 'running');
  assert.equal(claimed.attempts, 1);

  // Nothing left to claim.
  assert.equal(store.claimNextJob(['daily-run']), null);
  store.close();
});

test('store: claim filters by kind', () => {
  const store = openStore(':memory:');
  store.enqueueJob({ kind: 'other' });
  assert.equal(store.claimNextJob(['daily-run']), null);
  assert.ok(store.claimNextJob(['other']));
  store.close();
});

test('store: finishJob records result and done status', () => {
  const store = openStore(':memory:');
  const job = store.enqueueJob({ kind: 'daily-run' });
  store.claimNextJob(['daily-run']);
  store.finishJob(job.id, { ok: true });
  const after = store.getJob(job.id);
  assert.equal(after.status, 'done');
  assert.deepEqual(JSON.parse(after.result), { ok: true });
  assert.ok(after.finished_at);
  store.close();
});

test('store: failJob requeues until max attempts, then marks failed', () => {
  const store = openStore(':memory:');
  const job = store.enqueueJob({ kind: 'daily-run', maxAttempts: 2 });

  store.claimNextJob(['daily-run']);
  let after = store.failJob(job.id, new Error('boom'));
  assert.equal(after.status, 'queued', 'first failure goes back to the queue');
  assert.equal(after.error, 'boom');

  store.claimNextJob(['daily-run']);
  after = store.failJob(job.id, new Error('boom again'));
  assert.equal(after.status, 'failed', 'second failure exhausts attempts');
  assert.equal(after.attempts, 2);
  store.close();
});

test('store: recoverRunningJobs requeues rows left mid-flight by a crash', () => {
  const store = openStore(':memory:');
  const job = store.enqueueJob({ kind: 'daily-run' });
  store.claimNextJob(['daily-run']);
  assert.equal(store.getJob(job.id).status, 'running');

  const recovered = store.recoverRunningJobs();
  assert.equal(recovered, 1);
  assert.equal(store.getJob(job.id).status, 'queued');
  assert.equal(store.getJob(job.id).started_at, null);
  store.close();
});

test('store: idempotency key is unique per calendar day', () => {
  const store = openStore(':memory:');
  const a = store.enqueueJob({ kind: 'daily-run', idempotencyKey: 'daily-run:2026-01-01' });
  assert.throws(
    () => store.enqueueJob({ kind: 'daily-run', idempotencyKey: 'daily-run:2026-01-01' }),
    /UNIQUE|constraint/i
  );
  assert.equal(store.jobForDate('2026-01-01').id, a.id);
  assert.equal(store.jobForDate('2026-01-02'), null);
  store.close();
});

test('store: runs are created, finished, listed newest first', () => {
  const store = openStore(':memory:');
  store.createRun({ id: 'r1', jobId: 'j1', runDate: '2026-01-01', status: 'running', startedAt: '2026-01-01T09:00:00Z' });
  store.createRun({ id: 'r2', jobId: 'j2', runDate: '2026-01-02', status: 'running', startedAt: '2026-01-02T09:00:00Z' });
  store.finishRun('r1', { status: 'done', title: 'First', price_usd: 9, artifact: 'outbox/2026-01-01/x.pdf', outbox_dir: 'outbox/2026-01-01' });

  const runs = store.listRuns();
  assert.equal(runs[0].id, 'r2');
  assert.equal(store.runForDate('2026-01-01').title, 'First');
  assert.equal(store.latestSuccess().id, 'r1');
  store.close();
});

test('store: job ids are prefixed and unique', () => {
  const a = newJobId();
  const b = newJobId();
  assert.match(a, /^job_/);
  assert.notEqual(a, b);
});