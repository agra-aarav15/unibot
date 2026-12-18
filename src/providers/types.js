'use strict';

/**
 * Provider contract.
 *
 * Every provider exposes the same two-method shape so the rest of UniBot never
 * branches on vendor:
 *
 *   name          -> 'ollama' | 'groq' | 'gemini' | 'stub'
 *   model         -> concrete model id currently in use
 *   isConfigured()-> boolean, cheap, no network
 *   probe()       -> Promise<{ ok, detail }>, may touch the network
 *   complete({ system, prompt, temperature, maxTokens }) -> Promise<string>
 *
 * `complete` returns plain text. Callers that need JSON ask for JSON in the
 * prompt and parse it with `parseJsonLoose` from ./json.js.
 */
class ProviderError extends Error {
  constructor(message, { provider, retryable = true, cause } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.retryable = retryable;
    if (cause) this.cause = cause;
  }
}

function assertProviderShape(provider) {
  for (const method of ['complete', 'isConfigured', 'probe']) {
    if (typeof provider[method] !== 'function') {
      throw new TypeError(`provider ${provider && provider.name} is missing ${method}()`);
    }
  }
  if (!provider.name) throw new TypeError('provider is missing a name');
  return provider;
}

module.exports = { ProviderError, assertProviderShape };