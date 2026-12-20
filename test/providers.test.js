'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createStubProvider } = require('../src/providers/stub');
const { createOllamaProvider } = require('../src/providers/ollama');
const { createGroqProvider } = require('../src/providers/groq');
const { createGeminiProvider } = require('../src/providers/gemini');
const { createProvider } = require('../src/providers');
const { assertProviderShape, ProviderError } = require('../src/providers/types');
const prompts = require('../src/routines/prompts');

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  fn.calls = calls;
  return fn;
}

test('providers: every implementation satisfies the shared interface', () => {
  const all = [
    createStubProvider(),
    createOllamaProvider(),
    createGroqProvider({ apiKey: 'x' }),
    createGeminiProvider({ apiKey: 'x' })
  ];
  for (const p of all) {
    assert.doesNotThrow(() => assertProviderShape(p));
    assert.ok(p.name);
    assert.ok(p.model);
  }
});

test('providers: createProvider routes by source name', () => {
  const config = { secrets: { groqApiKey: 'g', geminiApiKey: 'm' }, ollamaUrl: 'http://127.0.0.1:11434' };
  assert.equal(createProvider('ollama', { config }).name, 'ollama');
  assert.equal(createProvider('groq', { config }).name, 'groq');
  assert.equal(createProvider('gemini', { config }).name, 'gemini');
  assert.equal(createProvider('stub', { config }).name, 'stub');
  assert.throws(() => createProvider('nope', { config }), /unknown provider/);
});

test('stub: answers each of the three routine prompts with parseable JSON', async () => {
  const stub = createStubProvider({ niche: 'freelance bookkeeping' });

  const research = JSON.parse(
    await stub.complete({ system: prompts.RESEARCH_SYSTEM, prompt: prompts.researchPrompt({ niche: 'freelance bookkeeping', runDate: '2026-12-18' }) })
  );
  assert.ok(research.painPoint && research.angle);
  assert.ok(['pdf', 'zip'].includes(research.format));

  const product = JSON.parse(
    await stub.complete({ system: prompts.PRODUCE_SYSTEM, prompt: prompts.producePrompt({ idea: research }) })
  );
  assert.ok(product.title);
  assert.ok(product.sections.length >= 4);

  const sales = JSON.parse(
    await stub.complete({ system: prompts.SALES_SYSTEM, prompt: prompts.salesPrompt({ product, idea: research, listing: { priceUsd: 9 } }) })
  );
  assert.equal(sales.channel, 'email');
  assert.ok(sales.message.length > 40);
  assert.match(sales.message, /brand new|no reviews/i);
  assert.equal(sales.followUps.length, 3);
  assert.ok(Array.isArray(sales.personalize));

  const listing = JSON.parse(
    await stub.complete({ system: prompts.LISTING_SYSTEM, prompt: prompts.listingPrompt({ product, idea: research, format: 'pdf' }) })
  );
  assert.ok(listing.title && listing.description);
  assert.ok(Array.isArray(listing.tags));
  assert.ok(listing.gumroad && listing.itch);
});

test('stub: is deterministic for the same niche', async () => {
  const a = createStubProvider({ niche: 'etsy digital sellers' });
  const b = createStubProvider({ niche: 'etsy digital sellers' });
  const args = { system: prompts.RESEARCH_SYSTEM, prompt: prompts.researchPrompt({ niche: 'etsy digital sellers', runDate: '2026-12-18' }) };
  assert.equal(await a.complete(args), await b.complete(args));
});

test('ollama: probe reports failure when nothing listens', async () => {
  const p = createOllamaProvider({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    }
  });
  const probed = await p.probe();
  assert.equal(probed.ok, false);
  assert.match(probed.detail, /not reachable/i);
});

test('ollama: probe picks a preferred installed model', async () => {
  const p = createOllamaProvider({
    fetchImpl: fakeFetch(async () => ({
      ok: true,
      json: async () => ({ models: [{ name: 'llama3:latest' }, { name: 'llama3.2:3b' }] })
    }))
  });
  const probed = await p.probe();
  assert.equal(probed.ok, true);
  assert.equal(probed.model, 'llama3.2:3b');
});

test('ollama: complete posts to /api/generate and returns the response text', async () => {
  const ff = fakeFetch(async (url) => {
    if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'llama3.2:3b' }] }) };
    return { ok: true, json: async () => ({ response: '  hello from ollama  ' }) };
  });
  const p = createOllamaProvider({ fetchImpl: ff });
  const text = await p.complete({ prompt: 'hi' });
  assert.equal(text, 'hello from ollama');
  const generate = ff.calls.find((c) => c.url.endsWith('/api/generate'));
  assert.ok(generate);
  assert.equal(JSON.parse(generate.init.body).model, 'llama3.2:3b');
});

test('ollama: empty completion is an error, not a silent empty product', async () => {
  const p = createOllamaProvider({
    model: 'llama3.2:3b',
    fetchImpl: fakeFetch(async () => ({ ok: true, json: async () => ({ response: '   ' }) }))
  });
  await assert.rejects(() => p.complete({ prompt: 'hi' }), /empty completion/);
});

test('groq: without a key it reports unconfigured and refuses to call', async () => {
  const p = createGroqProvider({ apiKey: '' });
  assert.equal(p.isConfigured(), false);
  assert.equal((await p.probe()).ok, false);
  await assert.rejects(() => p.complete({ prompt: 'x' }), /No Groq API key/);
});

test('groq: complete sends the key and reads choices[0].message.content', async () => {
  const ff = fakeFetch(async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: 'groq says hi' } }] })
  }));
  const p = createGroqProvider({ apiKey: 'secret-key', fetchImpl: ff });
  assert.equal(await p.complete({ system: 's', prompt: 'p' }), 'groq says hi');
  const call = ff.calls[0];
  assert.equal(call.init.headers.authorization, 'Bearer secret-key');
  const body = JSON.parse(call.init.body);
  assert.equal(body.messages[0].content, 's');
  assert.equal(body.messages[1].content, 'p');
});

test('groq: 401 is surfaced with the provider name', async () => {
  const p = createGroqProvider({
    apiKey: 'bad',
    fetchImpl: fakeFetch(async () => ({ ok: false, status: 401, text: async () => 'bad key' }))
  });
  await assert.rejects(
    () => p.complete({ prompt: 'x' }),
    (err) => err instanceof ProviderError && err.provider === 'groq' && err.retryable === false
  );
});

test('gemini: complete reads candidates[0].content.parts text', async () => {
  const ff = fakeFetch(async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: 'gem' }, { text: 'ini' }] } }] })
  }));
  const p = createGeminiProvider({ apiKey: 'k', fetchImpl: ff });
  assert.equal(await p.complete({ system: 'sys', prompt: 'p' }), 'gemini');
  const body = JSON.parse(ff.calls[0].init.body);
  assert.equal(body.systemInstruction.parts[0].text, 'sys');
  assert.equal(body.contents[0].parts[0].text, 'p');
});

test('gemini: missing key refuses before touching the network', async () => {
  const ff = fakeFetch(async () => {
    throw new Error('should not be called');
  });
  const p = createGeminiProvider({ apiKey: '', fetchImpl: ff });
  await assert.rejects(() => p.complete({ prompt: 'x' }), /No Gemini API key/);
  assert.equal(ff.calls.length, 0);
});