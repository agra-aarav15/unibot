'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { buildPdf } = require('../artifacts/pdf');
const { buildZip } = require('../artifacts/zip');
const { parseJsonLoose } = require('../providers/json');
const {
  normalizeOutreach,
  loadLeads,
  buildLeadDrafts,
  renderOutreachMarkdown,
  renderOutreachCsv
} = require('../sales');
const { buildFinancePackage, writeFinanceFiles, loadInvoices } = require('../finance');
const prompts = require('./prompts');
const { localDateKey } = require('../core/scheduler');
const { newRunId, nowIso } = require('../store');

const PRODUCT_NAME = 'UniBot';

// ---------------------------------------------------------------- helpers

function slugify(text) {
  return String(text || 'product')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60)
    .replace(/^-|-$/g, '') || 'product';
}

function clampPrice(value, fallback = 9) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(49, Math.max(3, Math.round(n * 100) / 100));
}

function normalizeTags(tags, fallback = []) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(',');
  const clean = list
    .map((t) => String(t).trim().toLowerCase().replace(/^#/, ''))
    .filter((t) => t.length > 0 && t.length <= 30);
  return [...new Set([...clean, ...fallback])].slice(0, 10);
}

function ensureIdea(parsed, fallbackNiche) {
  if (!parsed || typeof parsed !== 'object') throw new Error('research step returned no usable JSON');
  const outline = Array.isArray(parsed.outline) && parsed.outline.length
    ? parsed.outline.map((s) => String(s)).slice(0, 6)
    : ['Why this matters', 'The core workflow', 'A worked example', 'Checklist', 'Common mistakes'];
  return {
    niche: String(parsed.niche || fallbackNiche || 'small business productivity').slice(0, 80),
    buyer: String(parsed.buyer || 'solo operators who repeat this task every month').slice(0, 240),
    painPoint: String(parsed.painPoint || 'the task restarts from scratch every cycle').slice(0, 400),
    angle: String(parsed.angle || 'a reusable workflow with a checklist').slice(0, 400),
    format: parsed.format === 'zip' ? 'zip' : 'pdf',
    priceUsd: clampPrice(parsed.priceUsd, 9),
    outline
  };
}

function ensureProduct(parsed, idea) {
  if (!parsed || typeof parsed !== 'object') throw new Error('produce step returned no usable JSON');
  let sections = Array.isArray(parsed.sections) ? parsed.sections : [];
  sections = sections
    .filter((s) => s && (s.heading || s.body))
    .map((s) => ({
      heading: String(s.heading || 'Section').slice(0, 120),
      body: String(s.body || '').slice(0, 8000)
    }))
    .slice(0, 8);
  if (!sections.length) {
    sections = idea.outline.map((heading) => ({
      heading,
      body: 'This section is intentionally short in v0.1. Regenerate with a stronger model for fuller prose.'
    }));
  }
  return {
    title: String(parsed.title || `${idea.niche} Playbook`).slice(0, 140),
    subtitle: String(parsed.subtitle || idea.angle).slice(0, 240),
    sections
  };
}

function ensureListing(parsed, { product, idea }) {
  const base = parsed && typeof parsed === 'object' ? parsed : {};
  const price = clampPrice(base.priceUsd, idea.priceUsd);
  const tags = normalizeTags(base.tags, [idea.niche.toLowerCase(), 'template', 'digital-product']);
  const title = String(base.title || product.title).slice(0, 120);
  return {
    title,
    description: String(base.description || `${product.subtitle}\n\nIncludes the full workflow and a reusable checklist.`).slice(0, 8000),
    tags,
    priceUsd: price,
    gumroad: {
      name: String(base.gumroad?.name || title).slice(0, 120),
      price,
      currency: 'usd',
      tags: normalizeTags(base.gumroad?.tags, tags).slice(0, 5),
      callToAction: String(base.gumroad?.callToAction || 'I want this').slice(0, 40)
    },
    itch: {
      title: String(base.itch?.title || title).slice(0, 120),
      classification: ['tool', 'book', 'resource'].includes(base.itch?.classification)
        ? base.itch.classification
        : 'tool',
      kindOfAsset: String(base.itch?.kindOfAsset || (idea.format === 'zip' ? 'templates' : 'guide')).slice(0, 40),
      tags: normalizeTags(base.itch?.tags, tags).slice(0, 8)
    },
    notes: {
      marketplace: 'gumroad',
      fallbackMarketplace: 'itch.io',
      sellerAccount: 'yours — UniBot never logs in or publishes for you'
    }
  };
}

// ---------------------------------------------------------------- writing

function pdfSections(product) {
  return product.sections.map((section) => ({
    heading: section.heading,
    blocks: String(section.body)
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((text) => {
        const bulletLines = text.split(/\n/).filter((l) => /^[-*]\s+/.test(l.trim()));
        if (bulletLines.length >= 2 && bulletLines.length === text.split(/\n/).filter(Boolean).length) {
          return { type: 'bullets', items: bulletLines.map((l) => l.replace(/^\s*[-*]\s+/, '')) };
        }
        return { type: 'p', text };
      })
  }));
}

function renderPdf({ product, idea, runDate, author }) {
  return buildPdf({
    title: product.title,
    subtitle: product.subtitle,
    author,
    generatedAt: runDate,
    footerNote:
      'Made with UniBot. This file is yours to edit, rebrand and sell. ' +
      'UniBot does not promise sales; it prepares the product and the listing.',
    sections: pdfSections(product)
  });
}

function renderZip({ product, idea, listing, runDate }) {
  const files = [];
  const readme = [
    `# ${product.title}`,
    '',
    product.subtitle,
    '',
    `Prepared ${runDate} with UniBot.`,
    '',
    '## What is in this pack',
    '',
    '- `README.md` — this file',
    '- `guide.md` — the full written guide',
    '- `checklist.md` — a reusable checklist',
    '- `template.csv` — the tracking sheet to open in Excel or Google Sheets',
    '- `outline.json` — structured content if you want to rebrand it',
    ''
  ].join('\n');

  const guide = product.sections
    .map((s) => `## ${s.heading}\n\n${s.body}`)
    .join('\n\n');

  const checklistItems = product.sections.flatMap((s) => {
    const lines = String(s.body)
      .split(/\n/)
      .map((l) => l.trim())
      .filter((l) => /^[-*]\s+/.test(l))
      .map((l) => l.replace(/^\s*[-*]\s+/, ''));
    return lines.length ? lines : [s.heading];
  });

  const checklist = [
    `# ${product.title} — checklist`,
    '',
    ...checklistItems.slice(0, 40).map((item) => `- [ ] ${item}`),
    ''
  ].join('\n');

  const csvRows = [
    'step,owner,due_date,status,notes',
    ...(product.sections.map((s, i) => `${csvEscape(s.heading)},me,,todo,`)),
    ''
  ].join('\n');

  files.push({ name: 'README.md', data: readme });
  files.push({ name: 'guide.md', data: `# ${product.title}\n\n${product.subtitle}\n\n${guide}\n` });
  files.push({ name: 'checklist.md', data: checklist });
  files.push({ name: 'template.csv', data: csvRows });
  files.push({
    name: 'outline.json',
    data: JSON.stringify({ title: product.title, subtitle: product.subtitle, idea, sections: product.sections, tags: listing.tags }, null, 2)
  });
  files.push({
    name: 'listing.md',
    data: renderListingMarkdown({ listing, product, idea, runDate })
  });

  return buildZip(files, { date: new Date(`${runDate}T12:00:00Z`) });
}

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function renderListingMarkdown({ listing, product, idea, runDate, payoutNote }) {
  return [
    `# ${listing.title}`,
    '',
    `Price: $${listing.priceUsd.toFixed(2)} USD`,
    `Format: ${idea.format.toUpperCase()}`,
    `Prepared: ${runDate} by UniBot`,
    '',
    '## Description (paste into the listing body)',
    '',
    listing.description,
    '',
    '## Tags',
    '',
    listing.tags.join(', '),
    '',
    '## Gumroad fields',
    '',
    `- Name: ${listing.gumroad.name}`,
    `- Price: ${listing.gumroad.price} ${listing.gumroad.currency.toUpperCase()}`,
    `- Call to action: ${listing.gumroad.callToAction}`,
    `- Tags: ${listing.gumroad.tags.join(', ')}`,
    '',
    '## itch.io fallback fields',
    '',
    `- Title: ${listing.itch.title}`,
    `- Classification: ${listing.itch.classification}`,
    `- Kind of asset: ${listing.itch.kindOfAsset}`,
    `- Tags: ${listing.itch.tags.join(', ')}`,
    '',
    '## Before you publish',
    '',
    '- Upload the artifact next to this file.',
    '- Set the price above; adjust it if you know your audience better.',
    '- Payouts go to your own seller account' + (payoutNote ? ` (${payoutNote})` : '') + '.',
    ''
  ].join('\n');
}

// ---------------------------------------------------------------- routine

/**
 * Run one full research -> produce -> list cycle and write the outbox.
 *
 * Idempotent per calendar day: re-running the same date reuses the same folder
 * and overwrites its files, so a crash mid-write never leaves half a product.
 */
async function runRoutine({
  store,
  config,
  provider,
  runDate = localDateKey(),
  niche = null,
  log = console,
  author = 'UniBot',
  // A team run hands in the brief Market Research already produced, so the
  // build step does not research the same idea twice.
  idea: givenIdea = null,
  // Called at each stage with the data finished so far, so a caller can save
  // partial output while the later steps are still thinking.
  onStage = () => {},
  // The seller's storefront URL, if they have one. Only ever printed into the
  // outreach draft; UniBot never opens it.
  storefrontLink = ''
}) {
  const runId = newRunId();
  // createRun records the attempt up front so the dashboard can show in-flight work.
  store.createRun({
    id: runId,
    jobId: store.jobForDate(runDate)?.id || null,
    runDate,
    niche,
    provider: provider.name,
    model: provider.model,
    status: 'running'
  });

  try {
    let idea;
    if (givenIdea && typeof givenIdea === 'object') {
      onStage('research', { idea: givenIdea, reused: true });
      idea = ensureIdea(givenIdea, niche);
    } else {
      onStage('research');
      const recent = store.listRuns(8).map((r) => r.title).filter(Boolean);
      const researchRaw = await provider.complete({
        system: prompts.RESEARCH_SYSTEM,
        prompt: prompts.researchPrompt({ niche, recentTitles: recent, runDate }),
        temperature: 0.8,
        maxTokens: 1_200
      });
      idea = ensureIdea(parseJsonLoose(researchRaw), niche);
    }
    log.log?.(`[run ${runDate}] idea: ${idea.angle}`);
    onStage('research:done', { idea });

    onStage('produce');
    // ZIP packs and PDFs share the same prose; the pack adds templates on top.
    const produceRaw = await provider.complete({
      system: prompts.PRODUCE_SYSTEM,
      prompt: prompts.producePrompt({ idea }),
      temperature: 0.7,
      maxTokens: 3_000
    });
    const product = ensureProduct(parseJsonLoose(produceRaw), idea);
    onStage('produce:done', { idea, product });

    onStage('listing');
    const listingRaw = await provider.complete({
      system: prompts.LISTING_SYSTEM,
      prompt: prompts.listingPrompt({ product, idea, format: idea.format }),
      temperature: 0.6,
      maxTokens: 1_500
    });
    const listing = ensureListing(parseJsonLoose(listingRaw), { product, idea });
    onStage('listing:done', { idea, product, listing });

    onStage('write');
    const slug = slugify(product.title);
    const outboxDir = path.join(config.outboxDir, runDate);
    fs.mkdirSync(outboxDir, { recursive: true });
    // The folder is the deliverable, so it always reflects the latest attempt:
    // clear yesterday's leftovers from a re-run rather than stacking products.
    for (const entry of fs.readdirSync(outboxDir)) {
      fs.rmSync(path.join(outboxDir, entry), { recursive: true, force: true });
    }

    const payout = store.getSetting('payout', null);
    const payoutNote = payout?.destination ? String(payout.destination).slice(0, 120) : '';
    const listingMd = renderListingMarkdown({ listing, product, idea, runDate, payoutNote });

    const artifactName = `${slug}.${idea.format}`;
    const artifactPath = path.join(outboxDir, artifactName);
    const bytes =
      idea.format === 'zip'
        ? renderZip({ product, idea, listing, runDate })
        : renderPdf({ product, idea, runDate, author });
    fs.writeFileSync(artifactPath, bytes);

    const listingJson = {
      preparedAt: nowIso(),
      runDate,
      marketplace: 'gumroad',
      fallbackMarketplace: 'itch.io',
      artifact: artifactName,
      idea,
      product: { title: product.title, subtitle: product.subtitle, sectionCount: product.sections.length },
      listing,
      payoutReference: payoutNote || null,
      generatedBy: `${PRODUCT_NAME} v0.1 (${provider.name}/${provider.model})`
    };
    fs.writeFileSync(path.join(outboxDir, 'listing.md'), listingMd, 'utf8');

    // ---- sales: read the seller's leads, draft one message each, never send.
    onStage('sales');
    const leadBook = loadLeads({ dataDir: config.dataDir });
    const salesRaw = await provider.complete({
      system: prompts.SALES_SYSTEM,
      prompt: prompts.salesPrompt({ product, idea, listing, link: storefrontLink }),
      temperature: 0.6,
      maxTokens: 1_200
    });
    const outreach = normalizeOutreach(parseJsonLoose(salesRaw), { product, idea, listing });
    const leadDrafts = buildLeadDrafts({ outreach, leads: leadBook.leads, runDate });
    outreach.drafts = leadDrafts;
    outreach.leadCount = leadDrafts.length;
    outreach.skippedLeads = leadBook.skipped;
    outreach.leadsFile = leadBook.file;
    outreach.leadsCreated = leadBook.created;
    fs.writeFileSync(
      path.join(outboxDir, 'outreach.md'),
      renderOutreachMarkdown({
        outreach,
        product,
        listing,
        storefrontLink,
        leads: leadBook.leads,
        drafts: leadDrafts,
        runDate,
        sourceFile: leadBook.file
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(outboxDir, 'outreach.csv'),
      renderOutreachCsv({ outreach, drafts: leadDrafts, runDate }),
      'utf8'
    );
    onStage('sales:done', { idea, product, listing, outreach });

    // ---- finance: real arithmetic over prices and the recorded invoice ledger.
    onStage('finance');
    const invoiceBook = loadInvoices({ dataDir: config.dataDir });
    const finance = buildFinancePackage({
      product,
      listing,
      invoices: invoiceBook.invoices,
      assumptions: store.getSetting('financeAssumptions', null) || {}
    });
    finance.record.skippedInvoices = invoiceBook.skipped;
    const financeFiles = writeFinanceFiles(outboxDir, finance.files);
    onStage('finance:done', {
      idea,
      product,
      listing,
      finance: finance.record,
      financeFiles,
      invoiceRows: finance.invoiceRows
    });

    // The manifest is written last so it names the sales and finance files.
    listingJson.outreach = outreach;
    listingJson.finance = finance.record;
    listingJson.files = [artifactName, 'listing.md', 'outreach.md', 'outreach.csv', ...financeFiles];
    fs.writeFileSync(path.join(outboxDir, 'listing.json'), JSON.stringify(listingJson, null, 2), 'utf8');

    const relArtifact = path.relative(config.dataDir, artifactPath).split(path.sep).join('/');
    const relOutbox = path.relative(config.dataDir, outboxDir).split(path.sep).join('/');

    const finished = store.finishRun(runId, {
      niche: idea.niche,
      provider: provider.name,
      model: provider.model,
      title: product.title,
      format: idea.format,
      price_usd: listing.priceUsd,
      artifact: relArtifact,
      outbox_dir: relOutbox,
      status: 'done',
      error: null
    });
    store.setSetting('lastRun', { runId, runDate, title: product.title, at: nowIso() });
    log.log?.(`[run ${runDate}] wrote ${relArtifact}`);
    onStage('done', {
      idea,
      product,
      listing,
      outreach,
      finance: finance.record,
      run: finished,
      artifact: relArtifact,
      outboxDir: relOutbox
    });
    return {
      run: finished,
      idea,
      product,
      listing,
      outreach,
      finance: finance.record,
      files: ['listing.json', 'listing.md', 'outreach.md', 'outreach.csv', ...financeFiles],
      artifactPath,
      outboxDir
    };
  } catch (err) {
    store.finishRun(runId, {
      status: 'failed',
      error: String((err && err.message) || err).slice(0, 2000)
    });
    throw err;
  }
}

module.exports = {
  runRoutine,
  // exported for tests
  slugify,
  clampPrice,
  normalizeTags,
  ensureIdea,
  ensureProduct,
  ensureListing,
  renderListingMarkdown,
  renderPdf,
  renderZip,
  pdfSections
};