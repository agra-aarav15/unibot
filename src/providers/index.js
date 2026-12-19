'use strict';

const { createOllamaProvider } = require('./ollama');
const { createGroqProvider } = require('./groq');
const { createGeminiProvider } = require('./gemini');
const { createStubProvider } = require('./stub');
const { assertProviderShape } = require('./types');

/**
 * Resolve the provider the user chose in onboarding.
 *
 * Settings shape (SQLite `settings.provider`):
 *   { source: 'ollama' | 'groq' | 'gemini' | 'stub', model?: string }
 *
 * `auto` is resolved by probeAuto() during onboarding and never stored as-is.
 */
function createProvider(source, { config, model, niche } = {}) {
  const secrets = (config && config.secrets) || {};
  switch (source) {
    case 'ollama':
      return assertProviderShape(
        createOllamaProvider({ url: config?.ollamaUrl, model: model || '' })
      );
    case 'groq':
      return assertProviderShape(createGroqProvider({ apiKey: secrets.groqApiKey, model: model || undefined }));
    case 'gemini':
      return assertProviderShape(createGeminiProvider({ apiKey: secrets.geminiApiKey, model: model || undefined }));
    case 'stub':
      return assertProviderShape(createStubProvider({ niche: niche || '', model: model || 'stub-deterministic' }));
    default:
      throw new Error(`unknown provider source: ${source}`);
  }
}

/**
 * Onboarding detection: if Ollama answers with at least one model, prefer it
 * (local, free, private). Otherwise report what key would be needed.
 */
async function probeAuto({ config, fetchImpl } = {}) {
  const ollama = createOllamaProvider({ url: config?.ollamaUrl, fetchImpl });
  const probed = await ollama.probe();
  if (probed.ok) {
    return { source: 'ollama', model: probed.model, detail: probed.detail, available: ['ollama'] };
  }
  const available = [];
  if (config?.secrets?.groqApiKey) available.push('groq');
  if (config?.secrets?.geminiApiKey) available.push('gemini');
  return {
    source: null,
    model: null,
    detail: probed.detail,
    available
  };
}

/** Probe every source so the dashboard can show honest status. */
async function probeAll({ config } = {}) {
  const out = [];
  const ollama = createOllamaProvider({ url: config?.ollamaUrl });
  out.push({ source: 'ollama', ...(await ollama.probe()) });
  for (const source of ['groq', 'gemini']) {
    const provider = createProvider(source, { config });
    out.push({ source, ...(await provider.probe()) });
  }
  return out;
}

module.exports = { createProvider, probeAuto, probeAll };