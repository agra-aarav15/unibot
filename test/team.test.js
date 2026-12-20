'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openStore } = require('../src/store');
const { AGENTS, AGENT_IDS, mergeAgents, blankAgents } = require('../src/team/agents');
const { runTeam, startTeam, loadTeam, cleanIdea, NOT_WIRED_MESSAGE } = require('../src/team/team');
const { createStubProvider } = require('../src/providers/stub');
const { ProviderError } = require('../src/providers/types');

const quiet = { log: () => {}, error: () => {} };

function tmpConfig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unibot-team-test-'));
  const dataDir = path.join(root, 'data');
  return {
    root,
    dataDir,
    outboxDir: path.join(dataDir, 'outbox'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

test('team: the roster is exactly the six agents, in order', () => {
  assert.deepEqual(AGENT_IDS, ['research', 'coding', 'marketing', 'sales', 'operations', 'finance']);
  assert.equal(new Set(AGENT_IDS).size, 6);
  for (const agent of AGENTS) {
    assert.ok(agent.name && agent.role && agent.icon, `${agent.id} has a name, role and icon`);
    assert.ok(['wired', 'not-wired'].includes(agent.engine));
    assert.ok(agent.engineNote, `${agent.id} explains what it can do`);
  }
  assert.deepEqual(AGENTS.filter((a) => a.engine === 'not-wired').map((a) => a.id), []);
  assert.deepEqual(
    AGENTS.filter((a) => a.engine !== 'wired').map((a) => a.id),
    []
  );
});

test('team: merging saved rows always yields all six agents', () => {
  const merged = mergeAgents([{ id: 'research', status: 'done', output: { niche: 'x' } }]);
  assert.equal(merged.length, 6);
  assert.equal(merged.find((a) => a.id === 'research').status, 'done');
  assert.equal(merged.find((a) => a.id === 'coding').status, 'idle');
  assert.equal(mergeAgents(null).length, 6);
  assert.equal(blankAgents().every((a) => a.task), true);
});

test('team: cleanIdea trims, collapses whitespace and caps length', () => {
  assert.equal(cleanIdea('  a   meal \n prep  '), 'a meal prep');
  assert.equal(cleanIdea('x'.repeat(900)).length, 400);
});

test('team: startTeam queues every agent, sales and finance included', () => {
  const store = openStore(':memory:');
  try {
    const team = startTeam(store, { idea: 'a meal prep planner for students' });
    const by = Object.fromEntries(team.agents.map((a) => [a.id, a]));
    for (const id of ['research', 'coding', 'marketing', 'sales', 'operations', 'finance']) {
      assert.equal(by[id].status, 'queued', `${id} is queued, not parked`);
    }
    assert.ok(by.sales.task);
    assert.ok(by.finance.task);
    assert.equal(by.finance.output, null);
    assert.ok(team.startedAt);
    assert.equal(team.finishedAt, null);

    // Saved before any work starts, so a crash keeps the roster.
    const saved = loadTeam(store);
    assert.equal(saved.idea, 'a meal prep planner for students');
    assert.equal(saved.agents.length, 6);
  } finally {
    store.close();
  }
});

test('team: startTeam refuses an empty idea', () => {
  const store = openStore(':memory:');
  try {
    assert.throws(() => startTeam(store, { idea: '   ' }), /type an idea/);
  } finally {
    store.close();
  }
});

test('team: a full run fills research, coding, marketing and operations', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    const out = await runTeam({
      store,
      config,
      provider: createStubProvider(),
      idea: 'an etsy listing audit for printable sellers',
      runDate: '2026-12-20',
      log: quiet
    });
    assert.equal(out.error, null);

    const by = Object.fromEntries(out.team.agents.map((a) => [a.id, a]));
    assert.equal(by.research.status, 'done');
    assert.match(by.research.output.niche, /etsy listing audit/i);
    assert.equal(by.research.output.format, 'pdf');
    assert.ok(Array.isArray(by.research.output.outline) && by.research.output.outline.length > 0);

    assert.equal(by.coding.status, 'done');
    assert.match(by.coding.output.artifact, /\.pdf$/);
    assert.ok(fs.existsSync(path.join(config.dataDir, by.coding.output.artifact)));
    assert.ok(by.coding.output.sections.length > 0);

    assert.equal(by.marketing.status, 'done');
    assert.ok(by.marketing.output.title);
    assert.ok(Array.isArray(by.marketing.output.tags));
    assert.ok(by.marketing.output.gumroad);

    assert.equal(by.operations.status, 'done');
    assert.equal(by.operations.output.totalRuns, 1);
    assert.equal(by.operations.output.scheduleHour, null);

    assert.equal(by.sales.status, 'done');
    assert.ok(by.sales.output.subject);
    assert.ok(by.sales.output.message.length > 40);
    assert.equal(by.sales.output.followUps.length, 3);
    assert.ok(fs.existsSync(path.join(config.dataDir, 'outbox', '2026-12-20', 'outreach.md')));

    assert.equal(by.finance.status, 'done');
    assert.ok(by.finance.output.priceUsd > 0);
    assert.ok(by.finance.output.marginUsd > 0);
    assert.ok(by.finance.output.marginUsd < by.finance.output.priceUsd);
    assert.match(by.finance.output.salesSource, /no seller account/i);
    assert.ok(fs.existsSync(path.join(config.dataDir, 'outbox', '2026-12-20', 'finance.md')));

    assert.ok(out.team.finishedAt);
    assert.equal(out.team.runId, out.result.run.id);
    assert.equal(loadTeam(store).runId, out.result.run.id);
  } finally {
    store.close();
    config.cleanup();
  }
});

test('team: sales drafts every lead in data/leads.csv and finance totals every invoice in data/invoices.csv', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(config.dataDir, 'leads.csv'),
      'id,name,email,handle,company,source,notes,status\n' +
        'L-1,Priya Shah,priya@example.com,,Shah Bookkeeping,LinkedIn,Asked about close checklists,new\n' +
        'L-2,Marco Silva,marco@example.com,,Marco Studio,Instagram,,new\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(config.dataDir, 'invoices.csv'),
      'invoice_id,date,product,units,unit_price_usd,platform_fee_usd,payment_fee_usd,refund_usd,status,notes\n' +
        'INV-100,2026-12-19,Etsy Listing Audit Pack,2,12,2.4,,0.24,paid,first customer\n' +
        'INV-101,2026-12-20,Etsy Listing Audit Pack,1,12,1.2,,0.12,pending,awaiting payout\n',
      'utf8'
    );

    const out = await runTeam({
      store,
      config,
      provider: createStubProvider(),
      idea: 'an etsy listing audit for printable sellers',
      runDate: '2026-12-20',
      log: quiet
    });
    assert.equal(out.error, null);
    const by = Object.fromEntries(out.team.agents.map((a) => [a.id, a]));

    assert.equal(by.sales.status, 'done');
    assert.equal(by.sales.output.leadCount, 2);
    assert.equal(by.sales.output.leadsFile, 'leads.csv');
    assert.equal(by.sales.output.drafts.length, 2);
    assert.equal(by.sales.output.drafts[0].name, 'Priya Shah');
    assert.equal(by.sales.output.drafts[1].contact, 'marco@example.com');
    assert.deepEqual(by.sales.output.files, ['outreach.md', 'outreach.csv']);

    // Paid: 2 x $12 = $24 gross; fees $2.40 + $0.24 = $2.64; net $21.36.
    assert.equal(by.finance.status, 'done');
    assert.equal(by.finance.output.invoiceCount, 2);
    assert.equal(by.finance.output.paidCount, 1);
    assert.equal(by.finance.output.pendingCount, 1);
    assert.equal(by.finance.output.unitsPaid, 2);
    assert.equal(by.finance.output.grossPaidUsd, 24);
    assert.equal(by.finance.output.feesPaidUsd, 2.64);
    assert.equal(by.finance.output.netPaidUsd, 21.36);
    assert.equal(by.finance.output.netPendingUsd, 10.68);
    assert.equal(by.finance.output.averagePaidPriceUsd, 12);
    assert.match(by.finance.output.salesSource, /1 paid invoice/i);
    assert.deepEqual(by.finance.output.files.sort(), ['finance.md', 'forecast.csv', 'invoices.csv', 'pricing.csv', 'totals.csv']);

    const dir = path.join(config.dataDir, 'outbox', '2026-12-20');
    assert.match(fs.readFileSync(path.join(dir, 'outreach.md'), 'utf8'), /Priya Shah/);
    assert.match(fs.readFileSync(path.join(dir, 'totals.csv'), 'utf8'), /^net_paid_usd,21\.36$/m);
  } finally {
    store.close();
    config.cleanup();
  }
});

test('team: a failing provider marks running agents failed and keeps the rest honest', async () => {
  const config = tmpConfig();
  const store = openStore(':memory:');
  const broken = {
    name: 'broken',
    model: 'broken',
    isConfigured: () => true,
    async probe() {
      return { ok: true };
    },
    async complete() {
      throw new ProviderError('model unreachable', { provider: 'broken' });
    }
  };
  try {
    const out = await runTeam({
      store,
      config,
      provider: broken,
      idea: 'a weekly invoice routine for freelance designers',
      runDate: '2026-12-20',
      log: quiet
    });
    assert.match(out.error, /model unreachable/);
    const by = Object.fromEntries(out.team.agents.map((a) => [a.id, a]));
    assert.equal(by.research.status, 'failed');
    assert.match(by.research.error, /model unreachable/);
    assert.equal(by.coding.status, 'idle');
    assert.equal(by.marketing.status, 'idle');
    assert.equal(by.sales.status, 'idle');
    assert.equal(by.finance.status, 'idle');
    assert.ok(out.team.finishedAt);
  } finally {
    store.close();
    config.cleanup();
  }
});