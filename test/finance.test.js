'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  unitEconomics,
  forecastMonths,
  recommendPrice,
  normalizeAssumptions,
  buildFinancePackage,
  writeFinanceFiles,
  normalizeInvoices,
  loadInvoices,
  summarizeInvoices,
  renderInvoicesCsv,
  renderTotalsCsv,
  INVOICE_COLUMNS,
  DEFAULT_ASSUMPTIONS
} = require('../src/finance');

const product = { title: 'Freelance Bookkeeping Playbook' };
const listing = { priceUsd: 9 };

test('finance: unit economics subtract every fee from the price', () => {
  const u = unitEconomics(10, {
    platformFeePct: 10,
    platformFeeFixedUsd: 0.5,
    paymentFeePct: 3,
    paymentFeeFixedUsd: 0.3,
    refundRatePct: 2,
    perSaleCostUsd: 0,
    oneTimeCostUsd: 0
  });
  // fees: (1.00 + 0.50) + (0.30 + 0.30) + 0.20 = 2.30, margin 7.70
  assert.equal(u.priceUsd, 10);
  assert.equal(u.platformFeeUsd, 1.5);
  assert.equal(u.paymentFeeUsd, 0.6);
  assert.equal(u.refundAllowanceUsd, 0.2);
  assert.equal(u.feeTotalUsd, 2.3);
  assert.equal(u.marginUsd, 7.7);
  assert.equal(u.marginPct, 77);
});

test('finance: the flat platform fee makes the cheapest price not automatically best', () => {
  // With a flat fee, a $5 sale keeps 77% and a $49 sale keeps ~86%, so the
  // ladder is not a straight line and neither end is hard-coded.
  const ladder = require('../src/finance').priceLadder();
  const five = ladder.find((r) => r.priceUsd === 5);
  const top = ladder.find((r) => r.priceUsd === 49);
  assert.ok(top.marginPct > five.marginPct);
  assert.ok(top.marginUsd > five.marginUsd);
});

test('finance: the listed price is the headline price, not a ladder pick', () => {
  const pkg = buildFinancePackage({ product, listing: { priceUsd: 12 } });
  assert.equal(pkg.record.priceUsd, 12);
  assert.equal(pkg.record.listedPriceUsd, 12);
  assert.ok(pkg.record.ladderBestPriceUsd > 0);
});

test('finance: break-even covers the one-time cost and is null when margin <= 0', () => {
  const free = { platformFeePct: 0, platformFeeFixedUsd: 0, paymentFeePct: 0, paymentFeeFixedUsd: 0, refundRatePct: 0 };
  const good = unitEconomics(10, { ...free, oneTimeCostUsd: 25 });
  assert.equal(good.marginUsd, 10);
  assert.equal(good.breakEvenUnits, 3);

  const bad = unitEconomics(5, { ...free, perSaleCostUsd: 8 });
  assert.ok(bad.marginUsd < 0);
  assert.equal(bad.breakEvenUnits, null);
});

test('finance: forecast grows visitors and units month over month', () => {
  const months = forecastMonths(
    9,
    { monthlyVisitors: 100, conversionPct: 10, monthlyGrowthPct: 20, platformFeePct: 0, paymentFeePct: 0, paymentFeeFixedUsd: 0, refundRatePct: 0 },
    { months: 3 }
  );
  assert.equal(months.length, 3);
  assert.deepEqual(months.map((m) => m.units), [10, 12, 14]);
  assert.equal(months[2].cumulativeUnits, 36);
  assert.ok(months[2].cumulativeNetUsd > months[1].cumulativeNetUsd);
  assert.equal(months[1].month, 2);
});

test('finance: normalizing assumptions clamps silly values', () => {
  const a = normalizeAssumptions({ platformFeePct: 999, conversionPct: 0, monthlyGrowthPct: -900 });
  assert.equal(a.platformFeePct, 50);
  assert.equal(a.conversionPct, 0.1);
  assert.equal(a.monthlyGrowthPct, -50);
  assert.equal(normalizeAssumptions(null).platformFeePct, DEFAULT_ASSUMPTIONS.platformFeePct);
});

test('finance: recommended price has a positive margin', () => {
  const best = recommendPrice();
  assert.ok(best && best.priceUsd > 0);
  assert.ok(best.marginUsd > 0);
});

test('finance: the package writes pricing.csv, forecast.csv and finance.md with honest labelling', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unibot-finance-'));
  try {
    const pkg = buildFinancePackage({ product, listing });
    assert.ok(pkg.record.priceUsd > 0);
    assert.ok(pkg.record.marginUsd > 0);
    assert.ok(pkg.record.marginUsd < pkg.record.priceUsd);
    assert.match(pkg.record.salesSource, /no seller account/i);
    assert.equal(pkg.record.horizonMonths, 6);

    const written = writeFinanceFiles(root, pkg.files);
    assert.deepEqual(written.sort(), ['finance.md', 'forecast.csv', 'invoices.csv', 'pricing.csv', 'totals.csv']);
    assert.ok(fs.existsSync(path.join(root, 'invoices.csv')));
    assert.ok(fs.existsSync(path.join(root, 'totals.csv')));

    const md = fs.readFileSync(path.join(root, 'finance.md'), 'utf8');
    assert.match(md, /pricing and forecast/);
    assert.match(md, /not a record/i);
    assert.match(md, /Price ladder/);

    const pricing = fs.readFileSync(path.join(root, 'pricing.csv'), 'utf8').split(/\r?\n/);
    assert.ok(pricing.some((l) => l.startsWith('price_usd,platform_fee_usd')));
    const forecast = fs.readFileSync(path.join(root, 'forecast.csv'), 'utf8').split(/\r?\n/);
    assert.equal(forecast[0], 'month,visitors,units,gross_usd,net_usd,cumulative_units,cumulative_net_usd');
    assert.equal(forecast.filter((l) => l.trim()).length, 7, 'header plus six months');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finance: one-time cost flows into break-even', () => {
  const pkg = buildFinancePackage({ product, listing, oneTimeCostUsd: 100 });
  assert.ok(pkg.record.breakEvenUnits > 0);
  assert.equal(pkg.assumptions.oneTimeCostUsd, 100);
});

test('finance: invoices normalize aliases, fees, statuses and skip bad rows', () => {
  const { invoices, skipped } = normalizeInvoices([
    {
      invoice: 'INV-1',
      date: '2026-12-01',
      product: 'Pack, "Pro"',
      qty: '2',
      price_usd: '$10.00',
      platform_fee: '2.50',
      status: 'completed',
      notes: 'first sale'
    },
    { invoice_id: 'INV-2', date: '2026-12-02', product: 'Pack', units: '1', unit_price_usd: '9', status: 'unpaid' },
    { invoice_id: 'INV-3', date: '2026-12-03', product: 'Pack', units: '0', unit_price_usd: '9' },
    { invoice_id: 'INV-4', date: '2026-12-04', product: 'Pack', units: '1', unit_price_usd: 'abc' },
    { invoice_id: 'INV-5', date: '2026-12-05', product: 'Pack', units: '1', unit_price_usd: '9', status: 'mystery' }
  ]);
  assert.equal(invoices.length, 2);
  assert.equal(invoices[0].invoiceId, 'INV-1');
  assert.equal(invoices[0].units, 2);
  assert.equal(invoices[0].unitPriceUsd, 10);
  assert.equal(invoices[0].platformFeeUsd, 2.5);
  assert.equal(invoices[0].paymentFeeUsd, undefined);
  assert.equal(invoices[0].status, 'paid');
  assert.equal(invoices[0].notes, 'first sale');
  assert.equal(invoices[1].status, 'pending');
  assert.deepEqual(skipped.map((s) => s.row), [4, 5, 6]);
});

test('finance: loadInvoices creates a header-only template and parses real CSV quoting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unibot-invoices-'));
  try {
    const first = loadInvoices({ dataDir: root });
    assert.equal(first.created, true);
    assert.deepEqual(first.invoices, []);
    assert.equal(fs.readFileSync(path.join(root, 'invoices.csv'), 'utf8'), INVOICE_COLUMNS.join(',') + '\n');

    fs.writeFileSync(
      path.join(root, 'invoices.csv'),
      '\uFEFFinvoice_id,date,product,units,unit_price_usd,platform_fee_usd,payment_fee_usd,refund_usd,status,notes\r\n' +
        'INV-1,2026-12-01,"Pack, ""Pro""",2,10,2.5,,0.2,paid,"first sale"\r\n',
      'utf8'
    );
    const second = loadInvoices({ dataDir: root });
    assert.equal(second.created, false);
    assert.equal(second.invoices.length, 1);
    assert.equal(second.invoices[0].product, 'Pack, "Pro"');
    assert.equal(second.invoices[0].notes, 'first sale');
    assert.equal(second.invoices[0].status, 'paid');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finance: summarizeInvoices computes exact gross, fees, net and totals by status', () => {
  const assumptions = {
    platformFeePct: 10,
    platformFeeFixedUsd: 0.5,
    paymentFeePct: 0,
    paymentFeeFixedUsd: 0,
    refundRatePct: 2
  };
  const { rows, totals } = summarizeInvoices(
    [
      { invoiceId: 'A', units: 2, unitPriceUsd: 10, status: 'paid' },
      { invoiceId: 'B', units: 1, unitPriceUsd: 10, platformFeeUsd: 1, paymentFeeUsd: 0.3, refundUsd: 0.2, status: 'paid' },
      { invoiceId: 'C', units: 1, unitPriceUsd: 9, platformFeeUsd: 1.4, paymentFeeUsd: 0, refundUsd: 0.18, status: 'pending' },
      { invoiceId: 'D', units: 1, unitPriceUsd: 9, platformFeeUsd: 1.4, paymentFeeUsd: 0, refundUsd: 0.18, status: 'refunded' },
      { invoiceId: 'E', units: 5, unitPriceUsd: 10, status: 'void' }
    ],
    assumptions
  );
  assert.equal(rows.length, 5);
  assert.equal(rows[0].grossUsd, 20);
  assert.equal(rows[0].platformFeeUsd, 3);
  assert.equal(rows[0].refundUsd, 0.4);
  assert.equal(rows[0].netUsd, 16.6);
  assert.equal(rows[1].netUsd, 8.5);

  assert.equal(totals.invoiceCount, 4);
  assert.equal(totals.voidCount, 1);
  assert.equal(totals.paidCount, 2);
  assert.equal(totals.pendingCount, 1);
  assert.equal(totals.refundedCount, 1);
  assert.equal(totals.unitsPaid, 3);
  assert.equal(totals.grossPaidUsd, 30);
  assert.equal(totals.feesPaidUsd, 4.9);
  assert.equal(totals.netPaidUsd, 25.1);
  assert.equal(totals.unitsPending, 1);
  assert.equal(totals.grossPendingUsd, 9);
  assert.equal(totals.netPendingUsd, 7.42);
  assert.equal(totals.unitsRefunded, 1);
  assert.equal(totals.grossRefundedUsd, 9);
  assert.equal(totals.netRefundedUsd, 7.42);
  assert.equal(totals.unitsRecorded, 5);
  assert.equal(totals.grossRecordedUsd, 48);
  assert.equal(totals.netRecordedUsd, 39.94);
  assert.equal(totals.averagePaidPriceUsd, 10);
});

test('finance: invoices flow into totals.csv, invoices.csv, finance.md and the record', () => {
  const invoices = normalizeInvoices([
    { invoice_id: 'INV-1', date: '2026-12-01', product: 'Playbook', units: '2', unit_price_usd: '9', status: 'paid' },
    { invoice_id: 'INV-2', date: '2026-12-02', product: 'Playbook', units: '1', unit_price_usd: '9', status: 'pending' }
  ]).invoices;
  const pkg = buildFinancePackage({ product, listing: { priceUsd: 9 }, invoices });
  assert.equal(pkg.record.invoiceCount, 2);
  assert.equal(pkg.record.paidCount, 1);
  assert.equal(pkg.record.unitsPaid, 2);
  assert.equal(pkg.record.grossPaidUsd, 18);
  assert.equal(pkg.record.feesPaidUsd, 3.16);
  assert.equal(pkg.record.netPaidUsd, 14.84);
  assert.equal(pkg.record.pendingCount, 1);
  assert.equal(pkg.record.netPendingUsd, 7.42);
  assert.equal(pkg.record.averagePaidPriceUsd, 9);
  assert.match(pkg.record.salesSource, /1 paid invoice/i);

  const totals = pkg.files['totals.csv'];
  assert.match(totals, /^metric,value/m);
  assert.match(totals, /^net_paid_usd,14\.84$/m);
  assert.match(totals, /^ledger_scope,all rows in data\/invoices\.csv$/m);
  assert.match(totals, /^units_paid,2$/m);
  assert.match(totals, /^invoices_paid,1$/m);

  const ledger = pkg.files['invoices.csv'].trim().split(/\r?\n/);
  assert.equal(ledger.length, 3);
  assert.match(ledger[0], /^invoice_id,date,product,units,unit_price_usd,gross_usd/);
  assert.match(ledger[1], /INV-1,2026-12-01,Playbook,2,9,18,/);

  const md = pkg.files['finance.md'];
  assert.match(md, /## Recorded invoices/);
  assert.match(md, /Paid: \*\*1\*\* invoice\(s\), \*\*2\*\* unit/);
  assert.match(md, /\$14\.84/);

  // Rendering helpers are usable on their own too.
  assert.match(renderInvoicesCsv({ rows: pkg.invoiceRows }), /INV-1/);
  assert.match(renderTotalsCsv({ product, listing: { priceUsd: 9 }, totals: pkg.totals, salesSource: 'x' }), /invoices_recorded,2/);
});