'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openStore } = require('../src/store');
const { runRoutine, slugify, clampPrice, normalizeTags, ensureIdea, ensureProduct, ensureListing } = require('../src/routines/run');
const { createStubProvider } = require('../src/providers/stub');

const quiet = { log: () => {}, error: () => {} };

function tmpConfig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unibot-test-'));
  const dataDir = path.join(root, 'data');
  return {
    root,
    dataDir,
    outboxDir: path.join(dataDir, 'outbox'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

test('routine: full research -> produce -> listing cycle writes a pdf outbox', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const result = await runRoutine({
      store,
      config,
      provider: createStubProvider({ niche: 'freelance bookkeeping' }),
      runDate: '2026-12-18',
      niche: 'freelance bookkeeping',
      log: quiet
    });

    assert.equal(result.run.status, 'done');
    assert.equal(result.run.format, 'pdf');
    assert.ok(result.run.price_usd >= 3);

    const dir = path.join(config.outboxDir, '2026-12-18');
    const files = fs.readdirSync(dir).sort();
    assert.ok(files.some((f) => f.endsWith('.pdf')), 'artifact pdf exists');
    assert.ok(files.includes('listing.json'));
    assert.ok(files.includes('listing.md'));

    const pdf = fs.readFileSync(path.join(dir, files.find((f) => f.endsWith('.pdf'))));
    assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');

    const listing = JSON.parse(fs.readFileSync(path.join(dir, 'listing.json'), 'utf8'));
    assert.equal(listing.marketplace, 'gumroad');
    assert.equal(listing.fallbackMarketplace, 'itch.io');
    assert.ok(listing.listing.title);
    assert.ok(Array.isArray(listing.listing.tags));

    const markdown = fs.readFileSync(path.join(dir, 'listing.md'), 'utf8');
    assert.match(markdown, /## Description/);
    assert.match(markdown, /## Gumroad fields/);

    // Stored run points at the artifact, relative to data/.
    const stored = store.getRun(result.run.id);
    assert.equal(stored.artifact, `outbox/2026-12-18/${files.find((f) => f.endsWith('.pdf'))}`);
    assert.equal(stored.outbox_dir, 'outbox/2026-12-18');
    assert.ok(store.getSetting('lastRun'));
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: re-running the same date overwrites rather than duplicating', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const provider = createStubProvider({ niche: 'notion for students' });
    const args = { store, config, provider, runDate: '2026-12-18', niche: 'notion for students', log: quiet };
    await runRoutine(args);
    await runRoutine(args);

    const dir = path.join(config.outboxDir, '2026-12-18');
    const files = fs.readdirSync(dir);
    assert.equal(files.filter((f) => f.endsWith('.pdf')).length, 1);
    assert.equal(files.filter((f) => f === 'listing.json').length, 1);
    assert.equal(store.listRuns().length, 2, 'two attempts recorded, one folder');
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: a failing provider records a failed run and rethrows', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const broken = {
      name: 'broken',
      model: 'none',
      isConfigured: () => true,
      probe: async () => ({ ok: false, detail: 'nope' }),
      complete: async () => {
        throw new Error('model went away');
      }
    };
    await assert.rejects(
      () => runRoutine({ store, config, provider: broken, runDate: '2026-12-18', log: quiet }),
      /model went away/
    );
    const run = store.runForDate('2026-12-18');
    assert.equal(run.status, 'failed');
    assert.match(run.error, /model went away/);
    assert.equal(store.latestSuccess(), null);
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: a zip idea produces a real archive with readme and checklist', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const zipOnly = {
      name: 'zip-stub',
      model: 'stub',
      isConfigured: () => true,
      probe: async () => ({ ok: true, detail: 'ok' }),
      complete: async ({ system }) => {
        if (system.includes('task:research')) {
          return JSON.stringify({
            niche: 'etsy sellers',
            buyer: 'new Etsy sellers',
            painPoint: 'listings get no clicks',
            angle: 'a listing audit pack',
            format: 'zip',
            priceUsd: 12,
            outline: ['Audit', 'Rewrite', 'Publish']
          });
        }
        if (system.includes('task:produce')) {
          return JSON.stringify({
            title: 'Etsy Listing Audit Pack',
            subtitle: 'Score and rewrite any listing',
            sections: [{ heading: 'Audit', body: '- Score the title\n- Score the first image\n- Score the price' }]
          });
        }
        return JSON.stringify({ title: 'Etsy Listing Audit Pack', description: 'A pack.', tags: ['etsy'], priceUsd: 12 });
      }
    };

    const result = await runRoutine({ store, config, provider: zipOnly, runDate: '2026-12-18', log: quiet });
    assert.equal(result.run.format, 'zip');
    const zipPath = path.join(config.outboxDir, '2026-12-18', `${slugify('Etsy Listing Audit Pack')}.zip`);
    assert.ok(fs.existsSync(zipPath));
    const buf = fs.readFileSync(zipPath);
    assert.equal(buf.readUInt32LE(0), 0x04034b50);
    for (const name of ['README.md', 'guide.md', 'checklist.md', 'template.csv', 'outline.json']) {
      assert.ok(buf.includes(Buffer.from(name)), `${name} present in archive`);
    }
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: the same run also writes sales and finance files into the outbox', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const result = await runRoutine({
      store,
      config,
      provider: createStubProvider({ niche: 'etsy digital sellers' }),
      runDate: '2026-12-20',
      niche: 'etsy digital sellers',
      storefrontLink: 'https://aarav.gumroad.com/l/etsy-audit',
      log: quiet
    });

    const dir = path.join(config.outboxDir, '2026-12-20');
    for (const name of ['outreach.md', 'outreach.csv', 'pricing.csv', 'forecast.csv', 'finance.md']) {
      assert.ok(fs.existsSync(path.join(dir, name)), `${name} written`);
    }

    const outreach = fs.readFileSync(path.join(dir, 'outreach.md'), 'utf8');
    assert.match(outreach, /first outreach/);
    assert.match(outreach, /aarav\.gumroad\.com/);

    const pricing = fs.readFileSync(path.join(dir, 'pricing.csv'), 'utf8');
    assert.match(pricing, /price_usd/);

    assert.ok(result.finance.marginUsd > 0);
    assert.ok(result.outreach.followUps.length >= 3);
    assert.ok(result.files.includes('finance.md'));

    // The manifest names every file so the dashboard link and a human both work.
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'listing.json'), 'utf8'));
    assert.ok(manifest.outreach.subject);
    assert.ok(manifest.finance.priceUsd > 0);
    assert.ok(manifest.files.includes('pricing.csv'));
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: payout note from settings reaches the listing file', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    store.setSetting('payout', { destination: 'gumroad @aarav' });
    await runRoutine({
      store,
      config,
      provider: createStubProvider({ niche: 'solo consultants' }),
      runDate: '2026-12-18',
      niche: 'solo consultants',
      log: quiet
    });
    const md = fs.readFileSync(path.join(config.outboxDir, '2026-12-18', 'listing.md'), 'utf8');
    assert.match(md, /gumroad @aarav/);
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: clean stub run stays on one niche across research, produce, and listing', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const provider = createStubProvider();
    const result = await runRoutine({ store, config, provider, runDate: '2026-12-19', niche: null, log: quiet });
    const slug = slugify(result.product.title);
    assert.equal(result.idea.niche, 'freelance bookkeeping');
    assert.equal(result.product.title, 'Freelance Bookkeeping Playbook');
    assert.match(result.listing.title, /^Freelance Bookkeeping Playbook/);
    assert.equal(path.basename(result.artifactPath), `${slug}.pdf`);

    const listingJson = JSON.parse(fs.readFileSync(path.join(result.outboxDir, 'listing.json'), 'utf8'));
    assert.equal(listingJson.idea.niche, 'freelance bookkeeping');
    assert.equal(listingJson.product.title, 'Freelance Bookkeeping Playbook');
    assert.match(listingJson.listing.title, /^Freelance Bookkeeping Playbook/);
    assert.match(listingJson.listing.gumroad.name, /^Freelance Bookkeeping Playbook/);
    assert.match(listingJson.listing.itch.title, /^Freelance Bookkeeping Playbook/);
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: clean stub run respects requested niche even when stub has no niche option', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const provider = createStubProvider();
    const result = await runRoutine({
      store,
      config,
      provider,
      runDate: '2026-12-19',
      niche: 'etsy digital sellers',
      log: quiet
    });
    assert.equal(result.idea.niche, 'etsy digital sellers');
    assert.equal(result.product.title, 'Etsy Digital Sellers Playbook');
    assert.match(result.listing.title, /^Etsy Digital Sellers Playbook/);
    assert.match(result.listing.description, /Etsy sellers/i);
  } finally {
    store.close();
    config.cleanup();
  }
});

test('routine: helpers clamp junk from a weak model', () => {
  assert.equal(slugify('  The Etsy (Audit) Pack!! '), 'the-etsy-audit-pack');
  assert.equal(slugify(''), 'product');
  assert.equal(clampPrice('a lot'), 9);
  assert.equal(clampPrice(-4), 3);
  assert.equal(clampPrice(999), 49);
  assert.deepEqual(normalizeTags(['#Etsy ', 'etsy', ''], ['template']), ['etsy', 'template']);

  const idea = ensureIdea({}, 'fallback niche');
  assert.equal(idea.niche, 'fallback niche');
  assert.ok(idea.outline.length >= 4);
  assert.equal(idea.format, 'pdf');

  const product = ensureProduct({}, idea);
  assert.ok(product.sections.length >= 4, 'outline is used when the model returns no sections');

  const listing = ensureListing(null, { product, idea });
  assert.equal(listing.gumroad.currency, 'usd');
  assert.equal(listing.notes.fallbackMarketplace, 'itch.io');
});