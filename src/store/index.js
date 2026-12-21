'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 1;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  created_at      TEXT NOT NULL,
  started_at      TEXT,
  finished_at     TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 3,
  run_date        TEXT,
  idempotency_key TEXT UNIQUE,
  payload         TEXT,
  result          TEXT,
  error           TEXT
);

CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_run_date ON jobs (run_date);

CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  job_id      TEXT,
  run_date    TEXT NOT NULL,
  niche       TEXT,
  provider    TEXT,
  model       TEXT,
  title       TEXT,
  format      TEXT,
  price_usd   REAL,
  artifact    TEXT,
  outbox_dir  TEXT,
  status      TEXT NOT NULL,
  error       TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_date ON runs (run_date DESC);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

function openStore(dbFile) {
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(
    'schema_version',
    String(SCHEMA_VERSION)
  );
  return new Store(db);
}

function nowIso() {
  return new Date().toISOString();
}

class Store {
  constructor(db) {
    this.db = db;
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }

  // ---- settings -----------------------------------------------------------
  getSetting(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value);
    } catch {
      return fallback;
    }
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value ?? null));
  }

  allSettings() {
    const out = {};
    for (const row of this.db.prepare('SELECT key, value FROM settings').all()) {
      try {
        out[row.key] = JSON.parse(row.value);
      } catch {
        out[row.key] = row.value;
      }
    }
    return out;
  }

  // ---- jobs ---------------------------------------------------------------
  enqueueJob({ kind, payload = {}, runDate = null, idempotencyKey = null, maxAttempts = 3 }) {
    const id = newJobId();
    this.db
      .prepare(
        `INSERT INTO jobs (id, kind, status, created_at, max_attempts, run_date, idempotency_key, payload)
         VALUES (?, ?, 'queued', ?, ?, ?, ?, ?)`
      )
      .run(id, kind, nowIso(), maxAttempts, runDate, idempotencyKey, JSON.stringify(payload));
    return this.getJob(id);
  }

  getJob(id) {
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) || null;
  }

  claimNextJob(kinds = null) {
    const filter = kinds && kinds.length
      ? `AND kind IN (${kinds.map(() => '?').join(',')})`
      : '';
    const params = kinds && kinds.length ? kinds : [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(
          `SELECT * FROM jobs
            WHERE status = 'queued' ${filter}
            ORDER BY created_at ASC
            LIMIT 1`
        )
        .get(...params);
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      this.db
        .prepare(
          `UPDATE jobs SET status = 'running', started_at = ?, attempts = attempts + 1
            WHERE id = ? AND status = 'queued'`
        )
        .run(nowIso(), row.id);
      this.db.exec('COMMIT');
      return this.getJob(row.id);
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* no active transaction */
      }
      throw err;
    }
  }

  finishJob(id, result) {
    this.db
      .prepare(`UPDATE jobs SET status = 'done', finished_at = ?, result = ? WHERE id = ?`)
      .run(nowIso(), JSON.stringify(result ?? null), id);
  }

  failJob(id, error) {
    const job = this.getJob(id);
    if (!job) return null;
    const message = String((error && error.message) || error || 'unknown error').slice(0, 4000);
    const canRetry = job.attempts < job.max_attempts;
    if (canRetry) {
      this.db
        .prepare(
          `UPDATE jobs SET status = 'queued', finished_at = NULL, error = ? WHERE id = ?`
        )
        .run(message, id);
    } else {
      this.db
        .prepare(`UPDATE jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?`)
        .run(nowIso(), message, id);
    }
    return this.getJob(id);
  }

  recoverRunningJobs() {
    // A process that died mid-run leaves rows stuck in 'running'. Put them back
    // on the queue; the run routine is idempotent per calendar day.
    const stuck = this.db.prepare(`SELECT id FROM jobs WHERE status = 'running'`).all();
    if (!stuck.length) return 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const stmt = this.db.prepare(
        `UPDATE jobs SET status = 'queued', started_at = NULL
          WHERE id = ? AND status = 'running'`
      );
      for (const row of stuck) stmt.run(row.id);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    }
    return stuck.length;
  }

  pendingCount() {
    return this.db.prepare(`SELECT COUNT(*) AS c FROM jobs WHERE status IN ('queued','running')`).get().c;
  }

  jobForDate(runDate, kind = 'daily-run') {
    return (
      this.db
        .prepare(
          `SELECT * FROM jobs WHERE idempotency_key = ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(`${kind}:${runDate}`) || null
    );
  }

  // ---- runs ---------------------------------------------------------------
  createRun(run) {
    this.db
      .prepare(
        `INSERT INTO runs
           (id, job_id, run_date, niche, provider, model, title, format, price_usd,
            artifact, outbox_dir, status, error, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.jobId,
        run.runDate,
        run.niche ?? null,
        run.provider ?? null,
        run.model ?? null,
        run.title ?? null,
        run.format ?? null,
        run.priceUsd ?? null,
        run.artifact ?? null,
        run.outboxDir ?? null,
        run.status || 'running',
        run.error ?? null,
        run.startedAt || nowIso()
      );
    return this.getRun(run.id);
  }

  finishRun(id, patch) {
    const current = this.getRun(id);
    if (!current) return null;
    const merged = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE runs SET niche=?, provider=?, model=?, title=?, format=?, price_usd=?,
           artifact=?, outbox_dir=?, status=?, error=?, finished_at=?
         WHERE id = ?`
      )
      .run(
        merged.niche ?? null,
        merged.provider ?? null,
        merged.model ?? null,
        merged.title ?? null,
        merged.format ?? null,
        merged.price_usd ?? null,
        merged.artifact ?? null,
        merged.outbox_dir ?? null,
        merged.status ?? null,
        merged.error ?? null,
        nowIso(),
        id
      );
    return this.getRun(id);
  }

  getRun(id) {
    return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) || null;
  }

  listRuns(limit = 30) {
    return this.db
      .prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?')
      .all(limit);
  }

  runForDate(runDate) {
    return (
      this.db
        .prepare('SELECT * FROM runs WHERE run_date = ? ORDER BY started_at DESC LIMIT 1')
        .get(runDate) || null
    );
  }

  latestSuccess() {
    return (
      this.db
        .prepare(`SELECT * FROM runs WHERE status = 'done' ORDER BY finished_at DESC LIMIT 1`)
        .get() || null
    );
  }

  // ---- chat messages -------------------------------------------------------
  addMessage(role, content) {
    const who = role === 'assistant' ? 'assistant' : 'user';
    const text = String(content == null ? '' : content).slice(0, 20000);
    const info = this.db
      .prepare('INSERT INTO messages (role, content, created_at) VALUES (?, ?, ?)')
      .run(who, text, nowIso());
    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  listMessages(limit = 100) {
    const rows = this.db
      .prepare('SELECT * FROM messages ORDER BY id DESC LIMIT ?')
      .all(limit);
    return rows.reverse();
  }

  clearMessages() {
    this.db.exec('DELETE FROM messages');
  }
}

function newJobId() {
  return 'job_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function newRunId() {
  return 'run_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

module.exports = {
  SCHEMA_VERSION,
  SCHEMA_SQL,
  openStore,
  Store,
  newJobId,
  newRunId,
  nowIso
};