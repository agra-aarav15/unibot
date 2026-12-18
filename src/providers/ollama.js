'use strict';

const { ProviderError } = require('./types');

const DEFAULT_URL = 'http://127.0.0.1:11434';
// Preference order: small models first so a stock laptop stays usable.
const PREFERRED = [
  'llama3.2:3b',
  'llama3.2',
  'qwen2.5:3b',
  'qwen2.5',
  'phi3.5',
  'phi3',
  'mistral',
  'gemma2',
  'llama3.1',
  'llama3'
];

function createOllamaProvider({ url = DEFAULT_URL, model = '', timeoutMs = 180_000, fetchImpl = globalThis.fetch } = {}) {
  let resolvedModel = model || null;

  async function listModels() {
    const res = await fetchImpl(`${url}/api/tags`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new ProviderError(`ollama /api/tags returned ${res.status}`, { provider: 'ollama' });
    const body = await res.json();
    return (body.models || []).map((m) => m.name).filter(Boolean);
  }

  function pickModel(installed) {
    if (model) return model;
    for (const want of PREFERRED) {
      const exact = installed.find((n) => n === want);
      if (exact) return exact;
      const prefix = installed.find((n) => n.startsWith(want + ':') || n.startsWith(want));
      if (prefix) return prefix;
    }
    return installed[0] || null;
  }

  return {
    name: 'ollama',
    get model() {
      return resolvedModel || model || '(auto)';
    },
    url,
    isConfigured() {
      return true; // presence is decided by probe()
    },
    async probe() {
      try {
        const installed = await listModels();
        if (!installed.length) {
          return { ok: false, detail: `Ollama is running at ${url} but no models are pulled.` };
        }
        resolvedModel = pickModel(installed);
        return {
          ok: true,
          detail: `${installed.length} model(s) at ${url}`,
          model: resolvedModel,
          models: installed
        };
      } catch (err) {
        return { ok: false, detail: `Ollama not reachable at ${url} (${err.message}).` };
      }
    },
    async complete({ system = '', prompt, temperature = 0.7, maxTokens = 2_048 }) {
      if (!resolvedModel) {
        const probed = await this.probe();
        if (!probed.ok) throw new ProviderError(probed.detail, { provider: 'ollama' });
      }
      const body = {
        model: resolvedModel,
        prompt,
        system,
        stream: false,
        options: { temperature, num_predict: maxTokens }
      };
      let res;
      try {
        res = await fetchImpl(`${url}/api/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (err) {
        throw new ProviderError(`Ollama request failed: ${err.message}`, { provider: 'ollama', cause: err });
      }
      if (!res.ok) {
        const text = await safeText(res);
        throw new ProviderError(`Ollama returned ${res.status}: ${text.slice(0, 300)}`, { provider: 'ollama' });
      }
      const data = await res.json();
      const text = (data.response || '').trim();
      if (!text) throw new ProviderError('Ollama returned an empty completion', { provider: 'ollama' });
      return text;
    }
  };
}

async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

module.exports = { createOllamaProvider, PREFERRED, DEFAULT_URL };