'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { openStore } = require('../src/store');
const { createServer } = require('../src/web/server');
const { startTeam } = require('../src/team/team');

const quiet = { log: () => {}, error: () => {} };

function makeEnv({ onboarded = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unibot-http-'));
  const config = {
    root,
    dataDir: path.join(root, 'data'),
    outboxDir: path.join(root, 'data', 'outbox'),
    port: 0,
    host: '127.0.0.1',
    runHour: 9,
    envFile: path.join(root, '.env'),
    savedEnv: {},
    secrets: { groqApiKey: '', geminiApiKey: '' },
    saveEnv(updates) {
      Object.assign(this.savedEnv, updates);
      if (updates.GROQ_API_KEY !== undefined) this.secrets.groqApiKey = updates.GROQ_API_KEY;
      if (updates.GEMINI_API_KEY !== undefined) this.secrets.geminiApiKey = updates.GEMINI_API_KEY;
    }
  };
  fs.mkdirSync(config.outboxDir, { recursive: true });
  const store = openStore(path.join(root, 'data', 'test.db'));
  if (onboarded) {
    store.setSetting('onboardingComplete', true);
    store.setSetting('provider', { source: 'ollama', model: 'llama3.2:3b' });
    store.setSetting('schedule', { hour: 9 });
  }
  return { root, config, store, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function start(env, overrides = {}) {
  const server = createServer({
    store: env.store,
    config: env.config,
    dashboardHtml: '<!doctype html><h1>test dashboard</h1>',
    getStatus: () => ({ running: false, nextRun: 'Next run: tomorrow at 09:00', provider: { label: 'ollama' }, detect: null }),
    onRunNow: async () => 'job_test',
    onSettingsSaved: () => {},
    log: quiet,
    ...overrides
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

function request(port, pathname, { method = 'GET', body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers: {
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* html or binary */
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('server: serves the dashboard page', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.text, /test dashboard/);
    assert.equal(res.headers['cache-control'], 'no-store');
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: /api/state reports onboarding, settings and runs', async () => {
  const env = makeEnv();
  env.store.createRun({ id: 'r1', jobId: 'j1', runDate: '2026-12-18', status: 'running' });
  env.store.finishRun('r1', { status: 'done', title: 'Thing', price_usd: 9 });
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/state');
    assert.equal(res.status, 200);
    assert.equal(res.json.onboardingComplete, true);
    assert.equal(res.json.settings.source, 'ollama');
    assert.equal(res.json.settings.hour, 9);
    assert.equal(res.json.runs.length, 1);
    assert.equal(res.json.latest.title, 'Thing');
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: onboarding requires a key when the source is not ollama', async () => {
  const env = makeEnv({ onboarded: false });
  const { server, port } = await start(env);
  try {
    const missing = await request(port, '/api/onboard', {
      method: 'POST',
      body: { source: 'groq', apiKey: '', niche: 'x', payout: '' }
    });
    assert.equal(missing.status, 400);

    const bad = await request(port, '/api/onboard', { method: 'POST', body: { source: 'telepathy' } });
    assert.equal(bad.status, 400);

    const ok = await request(port, '/api/onboard', {
      method: 'POST',
      body: { source: 'groq', apiKey: 'gsk_test', niche: 'etsy', payout: 'gumroad @me' }
    });
    assert.equal(ok.status, 200);
    assert.equal(env.config.savedEnv.GROQ_API_KEY, 'gsk_test');
    assert.equal(env.store.getSetting('onboardingComplete'), true);
    assert.equal(env.store.getSetting('provider').source, 'groq');
    assert.equal(env.store.getSetting('payout').destination, 'gumroad @me');
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: the offline sample source finishes setup with no key', async () => {
  const env = makeEnv({ onboarded: false });
  const { server, port } = await start(env, { onStartTeam: async () => 'job_stub' });
  try {
    const res = await request(port, '/api/onboard', {
      method: 'POST',
      body: { source: 'stub', apiKey: '', niche: 'etsy', payout: '' }
    });
    assert.equal(res.status, 200);
    assert.equal(env.store.getSetting('onboardingComplete'), true);
    assert.equal(env.store.getSetting('provider').source, 'stub');
    assert.equal(env.config.savedEnv.GROQ_API_KEY, undefined, 'no key is written for the stub');

    // The team can then be started: the setup gate is provider-based, not key-based.
    const team = await request(port, '/api/team/start', { method: 'POST', body: { idea: 'a meal prep planner' } });
    assert.equal(team.status, 200);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: onboarding saves the chosen free source and model', async () => {
  const env = makeEnv({ onboarded: false });
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/onboard', {
      method: 'POST',
      body: { source: 'stub', apiKey: '', model: '  my   offline model ', niche: 'etsy', payout: '' }
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.provider, { source: 'stub', model: 'my offline model' });
    assert.deepEqual(res.json.keysSaved, { groq: false, gemini: false });
    assert.equal(env.config.savedEnv.GROQ_API_KEY, undefined);
    assert.equal(env.config.savedEnv.GEMINI_API_KEY, undefined);
    assert.deepEqual(env.store.getSetting('provider'), { source: 'stub', model: 'my offline model' });

    const state = await request(port, '/api/state');
    assert.equal(state.json.onboardingComplete, true);
    assert.equal(state.json.settings.source, 'stub');
    assert.equal(state.json.settings.model, 'my offline model');
    assert.deepEqual(state.json.settings.keysSaved, { groq: false, gemini: false });
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: onboarding accepts a saved key without making the user paste it again', async () => {
  const env = makeEnv({ onboarded: false });
  env.config.secrets.geminiApiKey = 'gm_saved';
  let saves = 0;
  const originalSave = env.config.saveEnv.bind(env.config);
  env.config.saveEnv = (updates) => {
    saves += 1;
    originalSave(updates);
  };
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/onboard', {
      method: 'POST',
      body: { source: 'gemini', apiKey: '', model: '', niche: 'notion', payout: '' }
    });
    assert.equal(res.status, 200);
    assert.equal(saves, 0, 'no .env write when reusing the saved key');
    assert.deepEqual(env.store.getSetting('provider'), { source: 'gemini', model: '' });

    const state = await request(port, '/api/state');
    assert.deepEqual(state.json.settings.keysSaved, { groq: false, gemini: true });
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: settings saves model and source, and requires a key when switching to a keyed source', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const refused = await request(port, '/api/settings', {
      method: 'POST',
      body: { source: 'groq', apiKey: '', model: 'llama-3.3-70b-versatile', niche: 'etsy', payout: '', hour: 10 }
    });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /API key/);
    assert.deepEqual(env.store.getSetting('provider'), { source: 'ollama', model: 'llama3.2:3b' });

    const saved = await request(port, '/api/settings', {
      method: 'POST',
      body: { source: 'groq', apiKey: 'gsk_new', model: 'llama-3.3-70b-versatile', niche: 'etsy', payout: 'gumroad @me', hour: 10 }
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.provider, { source: 'groq', model: 'llama-3.3-70b-versatile' });
    assert.deepEqual(saved.json.keysSaved, { groq: true, gemini: false });
    assert.equal(env.config.savedEnv.GROQ_API_KEY, 'gsk_new');
    assert.equal(env.store.getSetting('schedule').hour, 10);

    // Later saving without a key keeps the saved key and preserves the model.
    const kept = await request(port, '/api/settings', {
      method: 'POST',
      body: { source: 'groq', apiKey: '', model: 'llama-3.3-70b-versatile', niche: 'etsy', payout: '', hour: 10 }
    });
    assert.equal(kept.status, 200);
    assert.deepEqual(env.store.getSetting('provider'), { source: 'groq', model: 'llama-3.3-70b-versatile' });

    // Switching to the offline sample clears the old provider model.
    const switched = await request(port, '/api/settings', {
      method: 'POST',
      body: { source: 'stub', apiKey: '', model: '', niche: 'etsy', payout: '', hour: 10 }
    });
    assert.equal(switched.status, 200);
    assert.deepEqual(env.store.getSetting('provider'), { source: 'stub', model: '' });

    const state = await request(port, '/api/state');
    assert.equal(state.json.settings.source, 'stub');
    assert.equal(state.json.settings.model, '');
    assert.deepEqual(state.json.settings.keysSaved, { groq: true, gemini: false });
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: cross-origin writes are rejected', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/run-now', {
      method: 'POST',
      body: {},
      headers: { origin: 'https://evil.example' }
    });
    assert.equal(res.status, 403);
    assert.match(res.json.error, /cross-origin/);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: non-loopback Host is refused', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/state', { headers: { host: 'unibot.example.com' } });
    assert.equal(res.status, 403);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: run-now enqueues through the callback', async () => {
  const env = makeEnv();
  let called = 0;
  const { server, port } = await start(env, {
    onRunNow: async () => {
      called += 1;
      return 'job_123';
    }
  });
  try {
    const res = await request(port, '/api/run-now', { method: 'POST', body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.job, 'job_123');
    assert.equal(called, 1);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: /files refuses paths outside data/', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/files/..%2F..%2Fwindows%2Fwin.ini');
    assert.equal(res.status, 404);

    const ok = await request(port, '/files/missing.pdf');
    assert.equal(ok.status, 404);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: unknown route is a 404 json', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/nope');
    assert.equal(res.status, 404);
    assert.equal(res.json.error, 'not found');
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: /api/state carries the six-agent team, all wired', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/state');
    assert.equal(res.status, 200);
    assert.equal(res.json.team.agents.length, 6);
    assert.deepEqual(
      res.json.team.agents.map((a) => a.id),
      ['research', 'coding', 'marketing', 'sales', 'operations', 'finance']
    );
    const by = Object.fromEntries(res.json.team.agents.map((a) => [a.id, a]));
    assert.equal(by.sales.engine, 'wired');
    assert.equal(by.finance.engine, 'wired');
    assert.equal(by.sales.status, 'idle');
    assert.equal(by.finance.status, 'idle');
    assert.match(by.finance.engineNote, /pricing\.csv/);
    assert.match(by.sales.engineNote, /never sends/i);
    assert.equal(by.research.engine, 'wired');
    assert.ok(by.research.task);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: /api/team/start hands the idea to the callback and saves the roster', async () => {
  const env = makeEnv();
  const seen = [];
  const { server, port } = await start(env, {
    onStartTeam: async (idea) => {
      seen.push(idea);
      startTeam(env.store, { idea });
      return 'job_team_1';
    }
  });
  try {
    const tooShort = await request(port, '/api/team/start', { method: 'POST', body: { idea: 'a' } });
    assert.equal(tooShort.status, 400);

    const ok = await request(port, '/api/team/start', {
      method: 'POST',
      body: { idea: '  a meal  prep planner for students ' }
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.job, 'job_team_1');
    assert.deepEqual(seen, ['a meal prep planner for students']);
    assert.equal(ok.json.team.idea, 'a meal prep planner for students');
    assert.equal(ok.json.team.agents.length, 6);

    const state = await request(port, '/api/state');
    assert.equal(state.json.team.idea, 'a meal prep planner for students');
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: /api/team/start needs setup first and rejects a bad body', async () => {
  const env = makeEnv({ onboarded: false });
  const { server, port } = await start(env, { onStartTeam: async () => 'job_x' });
  try {
    const notReady = await request(port, '/api/team/start', { method: 'POST', body: { idea: 'meal prep' } });
    assert.equal(notReady.status, 409);

    env.store.setSetting('provider', { source: 'ollama', model: '' });
    const badBody = await request(port, '/api/team/start', {
      method: 'POST',
      body: 'not json',
      headers: { 'content-type': 'application/json' }
    });
    assert.equal(badBody.status, 400);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});

test('server: team routes are off when no handler is wired', async () => {
  const env = makeEnv();
  const { server, port } = await start(env);
  try {
    const res = await request(port, '/api/team/start', { method: 'POST', body: { idea: 'meal prep' } });
    assert.equal(res.status, 503);
  } finally {
    server.close();
    env.store.close();
    env.cleanup();
  }
});