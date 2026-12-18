'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  UNIBOT_HOST: '127.0.0.1',
  UNIBOT_PORT: '4317',
  UNIBOT_PROVIDER: 'auto',
  UNIBOT_MODEL: '',
  UNIBOT_RUN_HOUR: '9',
  UNIBOT_TELEMETRY: 'off',
  UNIBOT_OPEN_BROWSER: 'on',
  GROQ_API_KEY: '',
  GEMINI_API_KEY: '',
  OLLAMA_URL: 'http://127.0.0.1:11434'
};

// Keys that are secrets and therefore live only in .env, never in SQLite.
const SECRET_KEYS = new Set(['GROQ_API_KEY', 'GEMINI_API_KEY']);

function appRoot() {
  // Packaged as a Node SEA: the executable sits beside data/ and .env.
  const exe = path.basename(process.execPath).toLowerCase();
  if (exe === 'node.exe' || exe === 'node') {
    return path.resolve(__dirname, '..');
  }
  return path.dirname(process.execPath);
}

function parseEnv(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

function serializeEnv(values, header) {
  const lines = [];
  if (header) for (const h of header.split('\n')) lines.push(`# ${h}`);
  for (const [key, value] of Object.entries(values)) {
    const safe = String(value ?? '');
    lines.push(`${key}=${safe}`);
  }
  return lines.join('\n') + '\n';
}

function writeEnvFile(file, updates) {
  let existing = {};
  if (fs.existsSync(file)) existing = parseEnv(fs.readFileSync(file, 'utf8'));
  const merged = { ...existing, ...updates };
  const header = fs.existsSync(file)
    ? 'UniBot local settings. Safe to edit by hand. Keep this file beside the app.'
    : 'UniBot created this file on first boot with safe defaults. Safe to edit by hand.';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeEnv(merged, header), 'utf8');
  return merged;
}

function createConfig(overrides = {}) {
  const root = overrides.root || appRoot();
  const dataDir = overrides.dataDir || process.env.UNIBOT_DATA_DIR || path.join(root, 'data');
  const envFile = path.join(root, '.env');

  let fileEnv = {};
  if (!overrides.skipEnvFile && fs.existsSync(envFile)) {
    fileEnv = parseEnv(fs.readFileSync(envFile, 'utf8'));
  }

  const env = { ...DEFAULTS, ...fileEnv, ...overrides.env };
  for (const key of Object.keys(DEFAULTS)) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }

  const port = Number.parseInt(env.UNIBOT_PORT, 10);
  const runHour = Number.parseInt(env.UNIBOT_RUN_HOUR, 10);

  return {
    root,
    dataDir,
    envFile,
    dbFile: path.join(dataDir, 'unibot.db'),
    outboxDir: path.join(dataDir, 'outbox'),
    host: env.UNIBOT_HOST,
    port: Number.isFinite(port) ? port : 4317,
    openBrowser: String(env.UNIBOT_OPEN_BROWSER).toLowerCase() !== 'off',
    env,
    secrets: {
      groqApiKey: env.GROQ_API_KEY || '',
      geminiApiKey: env.GEMINI_API_KEY || ''
    },
    runHour: Number.isFinite(runHour) && runHour >= 0 && runHour <= 23 ? runHour : 9,
    ollamaUrl: env.OLLAMA_URL || DEFAULTS.OLLAMA_URL,
    modelHint: env.UNIBOT_MODEL || '',
    saveEnv(updates) {
      writeEnvFile(envFile, updates);
      Object.assign(env, updates);
      if (updates.GROQ_API_KEY !== undefined) this.secrets.groqApiKey = updates.GROQ_API_KEY;
      if (updates.GEMINI_API_KEY !== undefined) this.secrets.geminiApiKey = updates.GEMINI_API_KEY;
    }
  };
}

function ensureBootFiles(config) {
  const created = [];
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.outboxDir, { recursive: true });
  created.push(config.dataDir);
  if (!fs.existsSync(config.envFile)) {
    writeEnvFile(config.envFile, DEFAULTS);
    created.push(config.envFile);
  }
  return created;
}

module.exports = {
  DEFAULTS,
  SECRET_KEYS,
  appRoot,
  parseEnv,
  serializeEnv,
  writeEnvFile,
  createConfig,
  ensureBootFiles
};