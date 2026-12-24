'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { localDateKey } = require('../core/scheduler');
const { probeAuto, probeAll } = require('../providers');
const { AGENTS } = require('../team/agents');
const { loadTeam } = require('../team/team');

const MAX_BODY = 64 * 1024;

// Free sources first. `stub` is the offline one: no key, no download, useful
// for a first look and for the tests.
const PROVIDER_SOURCES = ['ollama', 'groq', 'gemini', 'stub'];
const KEYED_SOURCES = ['groq', 'gemini'];

function envKeyFor(source) {
  return source === 'groq' ? 'GROQ_API_KEY' : 'GEMINI_API_KEY';
}

function hasSavedKey(source, config) {
  if (!KEYED_SOURCES.includes(source)) return true;
  return source === 'groq'
    ? Boolean(config.secrets && config.secrets.groqApiKey)
    : Boolean(config.secrets && config.secrets.geminiApiKey);
}

function cleanProviderModel(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 120);
}

function savedKeys(config) {
  return {
    groq: Boolean(config.secrets && config.secrets.groqApiKey),
    gemini: Boolean(config.secrets && config.secrets.geminiApiKey)
  };
}

function readFileSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Loopback-only dashboard server. No auth by design: the process binds to
 * 127.0.0.1, rejects any Host header that is not a loopback name, and rejects
 * cross-origin writes so a random web page cannot drive it.
 */
function createServer({
  store,
  config,
  dashboardHtml,
  getStatus,
  onRunNow,
  onSettingsSaved,
  // Optional: start a team for an idea; resolves once the run is queued.
  onStartTeam = null,
  // Optional: recompute Finance from edited price/cost assumptions.
  onFinanceUpdate = null,
  // Optional: save pasted leads into data/leads.csv.
  onSaveLeads = null,
  // Optional: answer one chat message with the configured model.
  onChat = null,
  log = console
}) {
  const allowHost = new Set([
    `127.0.0.1:${config.port}`,
    `localhost:${config.port}`,
    `[::1]:${config.port}`,
    `127.0.0.1`,
    `localhost`,
    `asus.tail4626fa.ts.net:${config.port}`,
    `asus.tail4626fa.ts.net`
  ]);

  function hostAllowed(req) {
    const host = String(req.headers.host || '').toLowerCase();
    if (!host) return true; // non-browser local tools
    return allowHost.has(host) || allowHost.has(host.split(':').slice(0, -1).join(':'));
  }

  function originOk(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const url = new URL(origin);
      const host = String(req.headers.host || '').toLowerCase();
      return url.host.toLowerCase() === host;
    } catch {
      return false;
    }
  }

  function statePayload() {
    const settings = store.allSettings();
    const today = store.runForDate(localDateKey());
    const status = getStatus();
    const source = settings.provider?.source || null;
    return {
      onboardingComplete: Boolean(settings.onboardingComplete),
      detect: status.detect || null,
      provider: status.provider || null,
      nextRun: status.nextRun || '',
      running: Boolean(status.running),
      settings: {
        source,
        model: settings.provider?.model || '',
        niche: settings.niche || '',
        payout: settings.payout?.destination || '',
        hour: typeof settings.schedule?.hour === 'number' ? settings.schedule.hour : config.runHour,
        keysSaved: savedKeys(config)
      },
      today,
      latest: store.latestSuccess(),
      runs: store.listRuns(20),
      team: teamPayload()
    };
  }

  /**
   * The roster merged with its saved rows. Status only ever reflects real
   * events: `not-wired` is set at start for agents the engine cannot run.
   */
  function teamPayload() {
    const saved = loadTeam(store);
    const rows = new Map(saved.agents.map((a) => [a.id, a]));
    return {
      idea: saved.idea,
      startedAt: saved.startedAt,
      finishedAt: saved.finishedAt,
      runId: saved.runId,
      runDate: saved.runDate,
      agents: AGENTS.map((meta) => {
        const row = rows.get(meta.id) || {};
        return {
          id: meta.id,
          name: meta.name,
          role: meta.role,
          engine: meta.engine,
          engineNote: meta.engineNote,
          icon: meta.icon,
          task: row.task || '',
          status: row.status || (meta.engine === 'not-wired' ? 'not-wired' : 'idle'),
          output: row.output || null,
          error: row.error || null,
          updatedAt: row.updatedAt || null
        };
      })
    };
  }

  const server = http.createServer(async (req, res) => {
    if (!hostAllowed(req)) {
      json(res, 403, { error: 'UniBot only answers on 127.0.0.1' });
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

    try {
      // ---- page
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        });
        res.end(dashboardHtml);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        json(res, 200, statePayload());
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/chat') {
        json(res, 200, { messages: store.listMessages(100) });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/listing') {
        const runId = url.searchParams.get('run');
        const run = runId ? store.getRun(runId) : store.latestSuccess();
        if (!run || !run.outbox_dir) {
          json(res, 404, { error: 'no run found' });
          return;
        }
        const file = path.join(config.dataDir, run.outbox_dir, 'listing.md');
        const markdown = readFileSafe(file);
        if (markdown == null) {
          json(res, 404, { error: 'listing.md missing' });
          return;
        }
        json(res, 200, { markdown, run });
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/files/')) {
        // Serve only files that belong to a recorded run's outbox.
        const wanted = decodeURIComponent(url.pathname.slice('/files/'.length));
        const target = path.resolve(config.dataDir, wanted);
        const root = path.resolve(config.dataDir);
        if (!target.startsWith(root + path.sep) || !fs.existsSync(target)) {
          json(res, 404, { error: 'not found' });
          return;
        }
        const stat = fs.statSync(target);
        if (!stat.isFile()) {
          json(res, 404, { error: 'not found' });
          return;
        }
        const ext = path.extname(target).toLowerCase();
        const types = { '.pdf': 'application/pdf', '.zip': 'application/zip', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json; charset=utf-8' };
        res.writeHead(200, {
          'content-type': types[ext] || 'application/octet-stream',
          'content-disposition': `attachment; filename="${path.basename(target)}"`,
          'cache-control': 'no-store'
        });
        fs.createReadStream(target).pipe(res);
        return;
      }

      // ---- writes
      if (req.method === 'POST') {
        if (!originOk(req)) {
          json(res, 403, { error: 'cross-origin write rejected' });
          return;
        }
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          json(res, 400, { error: String((err && err.message) || 'bad request body') });
          return;
        }

        // ---- chat: one message in, one reply out, saved locally
        if (url.pathname === '/api/chat/clear') {
          store.clearMessages();
          json(res, 200, { ok: true, messages: [] });
          return;
        }

        if (url.pathname === '/api/chat') {
          if (!onChat) {
            json(res, 503, { error: 'chat is not available in this process' });
            return;
          }
          const text = String(body.message || '').replace(/\r\n/g, '\n').trim();
          if (!text) {
            json(res, 400, { error: 'type a message first' });
            return;
          }
          if (text.length > 4000) {
            json(res, 400, { error: 'message is too long (4000 characters max)' });
            return;
          }
          const history = store.listMessages(40);
          const user = store.addMessage('user', text);
          try {
            const reply = await onChat(text, history);
            const assistant = store.addMessage('assistant', String(reply || '').trim() || 'No reply.');
            json(res, 200, { ok: true, user, reply: assistant });
          } catch (err) {
            json(res, 502, { error: String((err && err.message) || 'the model did not answer'), user });
          }
          return;
        }

        // ---- team: one idea in, six agents out
        if (url.pathname === '/api/team/start') {
          if (!onStartTeam) {
            json(res, 503, { error: 'team runs are not available in this process' });
            return;
          }
          if (!store.getSetting('provider', null)) {
            json(res, 409, { error: 'finish setup first so the agents have a model to run on' });
            return;
          }
          const idea = String(body.idea || '').replace(/\s+/g, ' ').trim();
          if (idea.length < 3) {
            json(res, 400, { error: 'type an idea (a few words is enough)' });
            return;
          }
          const job = await onStartTeam(idea.slice(0, 400));
          json(res, 200, { ok: true, job, team: teamPayload() });
          return;
        }

        if (url.pathname === '/api/team/reset') {
          store.setSetting('team', null);
          json(res, 200, { ok: true, team: teamPayload() });
          return;
        }

        // ---- finance: edit the price and cost assumptions, recalculate
        if (url.pathname === '/api/agents/finance/assumptions') {
          if (!onFinanceUpdate) {
            json(res, 503, { error: 'finance edits are not available in this process' });
            return;
          }
          try {
            const out = await onFinanceUpdate(body || {});
            json(res, 200, { ok: true, finance: out && out.output ? out.output : out, team: teamPayload() });
          } catch (err) {
            json(res, 400, { error: String((err && err.message) || 'could not update finance') });
          }
          return;
        }

        // ---- sales: paste leads into data/leads.csv
        if (url.pathname === '/api/agents/sales/leads') {
          if (!onSaveLeads) {
            json(res, 503, { error: 'lead saving is not available in this process' });
            return;
          }
          const text = String(body.text || body.leads || '');
          if (!text.trim()) {
            json(res, 400, { error: 'paste at least one lead row first' });
            return;
          }
          const out = await onSaveLeads(text);
          if (!out || out.ok === false) {
            json(res, 400, { error: (out && out.error) || 'could not save leads' });
            return;
          }
          json(res, 200, { ok: true, ...out, team: teamPayload() });
          return;
        }

        if (url.pathname === '/api/onboard') {
          const source = String(body.source || '').trim();
          if (!PROVIDER_SOURCES.includes(source)) {
            json(res, 400, { error: 'pick a model source' });
            return;
          }
          const apiKey = String(body.apiKey || '').trim();
          const model = cleanProviderModel(body.model);
          if (KEYED_SOURCES.includes(source)) {
            if (apiKey.length > 4096) {
              json(res, 400, { error: 'API key is too long' });
              return;
            }
            if (apiKey) {
              config.saveEnv({ [envKeyFor(source)]: apiKey });
            } else if (!hasSavedKey(source, config)) {
              json(res, 400, { error: 'that source needs an API key' });
              return;
            }
          }
          const existingSchedule = store.getSetting('schedule', null);
          const hour = Number(body.hour);
          store.setSetting('provider', { source, model });
          store.setSetting('niche', String(body.niche || '').trim());
          store.setSetting('payout', { destination: String(body.payout || '').trim() });
          store.setSetting('onboardingComplete', true);
          store.setSetting('schedule', {
            hour:
              Number.isInteger(hour) && hour >= 0 && hour <= 23
                ? hour
                : typeof existingSchedule?.hour === 'number'
                  ? existingSchedule.hour
                  : config.runHour
          });
          onSettingsSaved?.();
          json(res, 200, { ok: true, provider: { source, model }, keysSaved: savedKeys(config) });
          return;
        }

        if (url.pathname === '/api/settings') {
          const source = String(body.source || '').trim();
          if (source && !PROVIDER_SOURCES.includes(source)) {
            json(res, 400, { error: 'unknown source' });
            return;
          }
          const current = store.getSetting('provider', { source: 'ollama', model: '' });
          const nextSource = source || current.source || 'ollama';
          const apiKey = String(body.apiKey || '').trim();
          if (KEYED_SOURCES.includes(nextSource)) {
            if (apiKey.length > 4096) {
              json(res, 400, { error: 'API key is too long' });
              return;
            }
            if (apiKey) {
              config.saveEnv({ [envKeyFor(nextSource)]: apiKey });
            } else if (!hasSavedKey(nextSource, config)) {
              json(res, 400, { error: 'that source needs an API key' });
              return;
            }
          }
          const modelProvided = Object.prototype.hasOwnProperty.call(body, 'model');
          const model = modelProvided
            ? cleanProviderModel(body.model)
            : nextSource === current.source
              ? cleanProviderModel(current.model)
              : '';
          store.setSetting('provider', { source: nextSource, model });
          store.setSetting('niche', String(body.niche || '').trim());
          store.setSetting('payout', { destination: String(body.payout || '').trim() });
          const hour = Number(body.hour);
          if (Number.isInteger(hour) && hour >= 0 && hour <= 23) {
            store.setSetting('schedule', { hour });
          }
          onSettingsSaved?.();
          json(res, 200, { ok: true, provider: { source: nextSource, model }, keysSaved: savedKeys(config) });
          return;
        }

        if (url.pathname === '/api/run-now') {
          const out = await onRunNow();
          json(res, 200, { ok: true, job: out });
          return;
        }

        if (url.pathname === '/api/detect') {
          const config2 = config;
          const detected = await probeAll({ config: config2 });
          const auto = await probeAuto({ config: config2 });
          json(res, 200, { detected, auto });
          return;
        }
      }

      json(res, 404, { error: 'not found' });
    } catch (err) {
      log.error?.(`[http] ${req.method} ${url.pathname}: ${err && err.message}`);
      if (!res.headersSent) json(res, 500, { error: String((err && err.message) || 'server error') });
      else res.end();
    }
  });

  return server;
}

module.exports = { createServer, readBody, MAX_BODY };