'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { createConfig, ensureBootFiles } = require('./config');
const { openStore, nowIso } = require('./store');
const { JobLoop } = require('./core/jobLoop');
const { Scheduler, localDateKey, enqueueDailyRun } = require('./core/scheduler');
const { createProvider, probeAuto } = require('./providers');
const { runRoutine } = require('./routines/run');
const { runTeam, updateFinance, updateSalesLeads } = require('./team/team');
const { savePastedLeads } = require('./sales');
const { chatReply } = require('./chat');
const { createServer } = require('./web/server');

const VERSION = '0.1.0';

function parseArgs(argv) {
  const args = { runOnce: false, provider: null, port: null, noBrowser: false, openOnly: false, team: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--run-once') args.runOnce = true;
    else if (a === '--no-browser') args.noBrowser = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--version' || a === '-v') args.version = true;
    else if (a === '--provider') args.provider = argv[++i];
    else if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--team') args.team = argv[++i];
  }
  return args;
}

let embeddedDashboard = null;
try {
  // esbuild inlines this into unibot.exe via --loader:.html=text. Running from
  // source, Node throws on the extension and we fall back to reading the file.
  embeddedDashboard = require('./web/dashboard.html');
} catch {
  embeddedDashboard = null;
}

function loadDashboard(root) {
  if (typeof embeddedDashboard === 'string' && embeddedDashboard.length > 1000) {
    return embeddedDashboard;
  }
  const candidates = [
    path.join(__dirname, 'web', 'dashboard.html'),
    path.join(root, 'src', 'web', 'dashboard.html')
  ];
  for (const candidate of candidates) {
    try {
      return fs.readFileSync(candidate, 'utf8');
    } catch {
      /* try next */
    }
  }
  throw new Error('dashboard.html is missing from this build');
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

function nextRunLabel(hour) {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  const sameDay = next.toDateString() === now.toDateString();
  const time = `${String(hour).padStart(2, '0')}:00`;
  return `Next run: ${sameDay ? 'today' : 'tomorrow'} at ${time}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      [
        'UniBot v' + VERSION,
        '',
        'Usage: unibot [options]',
        '',
        '  --run-once        Run one routine now, print the result, exit',
        '  --team "IDEA"     Run the whole six-agent team for one idea, print what each agent wrote, exit',
        '  --provider NAME   Force a provider: ollama | groq | gemini | stub',
        '  --port N          Override the dashboard port (default 4317)',
        '  --no-browser      Do not open a browser window',
        '  --version, --help',
        ''
      ].join('\n')
    );
    return;
  }
  if (args.version) {
    process.stdout.write(`UniBot v${VERSION}\n`);
    return;
  }

  const config = createConfig();
  if (args.port) config.port = args.port;
  const booted = ensureBootFiles(config);

  const log = {
    log: (...a) => console.log(...a),
    error: (...a) => console.error(...a)
  };

  console.log(`UniBot v${VERSION}`);
  if (booted.includes(config.envFile)) console.log(`First boot: wrote ${config.envFile}`);

  const store = openStore(config.dbFile);

  function resolveProviderSource() {
    if (args.provider) return args.provider;
    const configured = store.getSetting('provider', null);
    if (configured && configured.source) return configured.source;
    return 'stub'; // before onboarding there is nothing to call
  }

  function makeProvider() {
    const settings = store.getSetting('provider', {});
    const niche = store.getSetting('niche', '') || '';
    return createProvider(resolveProviderSource(), { config, model: settings.model || config.modelHint, niche });
  }

  const routineHandler = async (job, payload) => {
    const provider = makeProvider();
    const settings = store.getSetting('niche', '');
    const result = await runRoutine({
      store,
      config,
      provider,
      runDate: payload.runDate || job.run_date || localDateKey(),
      niche: settings || null,
      storefrontLink: store.getSetting('storefrontLink', '') || '',
      log
    });
    return {
      runId: result.run.id,
      artifact: result.run.artifact,
      title: result.run.title,
      priceUsd: result.run.price_usd
    };
  };

  /**
   * A team run. The research -> produce -> listing -> write chain is the same
   * engine as the daily routine; the difference is that every stage is also
   * written onto that agent's dashboard row while it happens.
   */
  const teamHandler = async (job, payload) => {
    const provider = makeProvider();
    const out = await runTeam({
      store,
      config,
      provider,
      idea: payload.idea,
      runDate: payload.runDate || job.run_date || localDateKey(),
      log
    });
    if (out.error) throw new Error(out.error);
    return {
      runId: out.result.run.id,
      title: out.result.run.title,
      artifact: out.result.run.artifact
    };
  };

  const loop = new JobLoop({
    store,
    handlers: { 'daily-run': routineHandler, 'team-run': teamHandler },
    log,
    idleMs: 30_000
  });

  const scheduler = new Scheduler({
    store,
    intervalMs: 60_000,
    log,
    clock: () => new Date(),
    enqueue: ({ store: s, now }) => {
      const settings = s.allSettings();
      if (!settings.onboardingComplete) return { queued: false, job: null };
      return enqueueDailyRun({ store: s, now });
    }
  });
  scheduler.onQueued = () => loop.kick();

  // ---- one-shot mode -------------------------------------------------------
  if (args.team) {
    const out = await runTeam({
      store,
      config,
      provider: makeProvider(),
      idea: args.team,
      runDate: localDateKey(),
      log
    });
    if (out.error) {
      console.error('Team run failed:', out.error);
      store.close();
      process.exitCode = 1;
      return;
    }
    const run = out.result.run;
    console.log('');
    console.log(`Done. ${run.artifact} (${run.format}) for $${Number(run.price_usd).toFixed(2)}`);
    console.log(`Folder: ${out.result.outboxDir}`);
    console.log('');
    for (const agent of out.team.agents) {
      console.log(`  ${agent.status === 'done' ? '✓' : agent.status === 'failed' ? '✗' : '·'} ${agent.id.padEnd(10)} ${agent.status}`);
    }
    console.log('');
    console.log('Files:');
    for (const name of out.result.files.concat([path.basename(out.result.artifactPath)]).sort()) {
      console.log(`  ${path.join(out.result.outboxDir, name)}`);
    }
    store.close();
    return;
  }

  if (args.runOnce) {
    loop.store.recoverRunningJobs();
    if (resolveProviderSource() === 'stub' && !args.provider) {
      console.log('No provider configured yet — using the offline stub so you can see the output.');
    }
    const out = await loop.processOne();
    if (!out) {
      // Nothing queued: run the routine directly for a first look.
      const provider = makeProvider();
      const result = await runRoutine({ store, config, provider, niche: store.getSetting('niche', '') || null, log });
      console.log('');
      console.log(`Done. ${result.run.artifact} (${result.run.format}) for $${Number(result.run.price_usd).toFixed(2)}`);
      console.log(`Folder: ${result.outboxDir}`);
      store.close();
      return;
    }
    if (out.error) {
      console.error('Run failed:', out.error.message);
      store.close();
      process.exitCode = 1;
      return;
    }
    const run = store.latestSuccess();
    console.log('');
    console.log(`Done. ${run.artifact} (${run.format}) for $${Number(run.price_usd).toFixed(2)}`);
    console.log(`Folder: ${path.join(config.dataDir, run.outbox_dir)}`);
    store.close();
    return;
  }

  // ---- server mode ---------------------------------------------------------
  const dashboardHtml = loadDashboard(config.root);
  if (dashboardHtml.length < 2000 || !dashboardHtml.includes('</html>')) {
    throw new Error('dashboard.html did not load correctly; rebuild the app');
  }

  let detectCache = store.getSetting('detectCache', null);
  let running = false;

  const server = createServer({
    store,
    config,
    dashboardHtml,
    getStatus: () => {
      const settings = store.allSettings();
      const providerInfo = settings.provider
        ? { label: `${settings.provider.source}${settings.provider.model ? ' · ' + settings.provider.model : ''}` }
        : null;
      return {
        detect: detectCache,
        provider: providerInfo,
        running,
        nextRun: settings.onboardingComplete
          ? nextRunLabel(settings.schedule?.hour ?? config.runHour)
          : 'Finish setup to start the schedule'
      };
    },
    onRunNow: async () => {
      const today = localDateKey();
      const key = `manual:${today}:${Date.now()}`;
      const job = store.enqueueJob({ kind: 'daily-run', payload: { runDate: today, manual: true }, runDate: today, idempotencyKey: key });
      running = true;
      loop
        .drain()
        .catch((err) => log.error(err))
        .finally(() => {
          running = false;
        });
      return job.id;
    },
    onSettingsSaved: () => {
      scheduler.tick();
      loop.kick();
    },
    onChat: async (message, history) => {
      const provider = makeProvider();
      return chatReply({ provider, message, history });
    },
    onFinanceUpdate: async (overrides) => updateFinance({ store, config, overrides }),
    onSaveLeads: async (text) => {
      const out = savePastedLeads({ dataDir: config.dataDir, text });
      if (out.ok) updateSalesLeads(store, { total: out.total });
      return out;
    },
    onStartTeam: async (idea) => {
      const today = localDateKey();
      const key = `team:${today}:${Date.now()}`;
      const job = store.enqueueJob({
        kind: 'team-run',
        payload: { idea, runDate: today },
        runDate: today,
        idempotencyKey: key
      });
      running = true;
      loop
        .drain()
        .catch((err) => log.error(err))
        .finally(() => {
          running = false;
        });
      return job.id;
    },
    log
  });

  // Kick off a setting-aware detection pass in the background at boot.
  Promise.resolve()
    .then(async () => {
      detectCache = await probeAuto({ config });
      store.setSetting('detectCache', detectCache);
    })
    .catch(() => {});

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      const url = `http://${config.host}:${config.port}`;
      console.log(`Dashboard: ${url}`);
      console.log(`Data:      ${config.dataDir}`);
      console.log('Close this window to stop UniBot.');
      if (config.openBrowser && !args.noBrowser) openBrowser(url);
      resolve();
    });
  });

  scheduler.start();
  loop.start().catch((err) => log.error(err));

  const shutdown = () => {
    console.log('\nStopping UniBot…');
    scheduler.stop();
    loop.stop();
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => {
      store.close();
      process.exit(0);
    }, 1_500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  void nowIso;
}

if (require.main === module) {
  main().catch((err) => {
    console.error('UniBot failed to start:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs, nextRunLabel };