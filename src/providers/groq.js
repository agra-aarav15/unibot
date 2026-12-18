'use strict';

const { ProviderError } = require('./types');

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = 'llama-3.3-70b-versatile';

function createGroqProvider({ apiKey = '', model = DEFAULT_MODEL, timeoutMs = 120_000, fetchImpl = globalThis.fetch } = {}) {
  return {
    name: 'groq',
    model,
    isConfigured() {
      return Boolean(apiKey);
    },
    async probe() {
      if (!apiKey) return { ok: false, detail: 'No Groq API key saved.' };
      try {
        const res = await fetchImpl('https://api.groq.com/openai/v1/models', {
          headers: { authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000)
        });
        if (res.status === 401) return { ok: false, detail: 'Groq rejected the API key (401).' };
        if (!res.ok) return { ok: false, detail: `Groq returned ${res.status}.` };
        return { ok: true, detail: 'Groq key accepted.', model };
      } catch (err) {
        return { ok: false, detail: `Groq unreachable: ${err.message}` };
      }
    },
    async complete({ system = '', prompt, temperature = 0.7, maxTokens = 2_048 }) {
      if (!apiKey) throw new ProviderError('No Groq API key saved', { provider: 'groq', retryable: false });
      const messages = [];
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: prompt });

      let res;
      try {
        res = await fetchImpl(ENDPOINT, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (err) {
        throw new ProviderError(`Groq request failed: ${err.message}`, { provider: 'groq', cause: err });
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const retryable = res.status === 429 || res.status >= 500;
        throw new ProviderError(`Groq returned ${res.status}: ${text.slice(0, 300)}`, {
          provider: 'groq',
          retryable
        });
      }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content?.trim();
      if (!text) throw new ProviderError('Groq returned an empty completion', { provider: 'groq' });
      return text;
    }
  };
}

module.exports = { createGroqProvider, DEFAULT_MODEL, ENDPOINT };