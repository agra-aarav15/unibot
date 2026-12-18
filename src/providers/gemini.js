'use strict';

const { ProviderError } = require('./types');

const DEFAULT_MODEL = 'gemini-2.0-flash';

function createGeminiProvider({ apiKey = '', model = DEFAULT_MODEL, timeoutMs = 120_000, fetchImpl = globalThis.fetch } = {}) {
  const base = 'https://generativelanguage.googleapis.com/v1beta';

  return {
    name: 'gemini',
    model,
    isConfigured() {
      return Boolean(apiKey);
    },
    async probe() {
      if (!apiKey) return { ok: false, detail: 'No Gemini API key saved.' };
      try {
        const res = await fetchImpl(`${base}/models?key=${encodeURIComponent(apiKey)}`, {
          signal: AbortSignal.timeout(10_000)
        });
        if (res.status === 400 || res.status === 403) {
          return { ok: false, detail: 'Gemini rejected the API key.' };
        }
        if (!res.ok) return { ok: false, detail: `Gemini returned ${res.status}.` };
        return { ok: true, detail: 'Gemini key accepted.', model };
      } catch (err) {
        return { ok: false, detail: `Gemini unreachable: ${err.message}` };
      }
    },
    async complete({ system = '', prompt, temperature = 0.7, maxTokens = 2_048 }) {
      if (!apiKey) throw new ProviderError('No Gemini API key saved', { provider: 'gemini', retryable: false });
      const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens: maxTokens }
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };

      let res;
      try {
        res = await fetchImpl(
          `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
          }
        );
      } catch (err) {
        throw new ProviderError(`Gemini request failed: ${err.message}`, { provider: 'gemini', cause: err });
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const retryable = res.status === 429 || res.status >= 500;
        throw new ProviderError(`Gemini returned ${res.status}: ${text.slice(0, 300)}`, {
          provider: 'gemini',
          retryable
        });
      }
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p.text || '').join('').trim();
      if (!text) throw new ProviderError('Gemini returned an empty completion', { provider: 'gemini' });
      return text;
    }
  };
}

module.exports = { createGeminiProvider, DEFAULT_MODEL };