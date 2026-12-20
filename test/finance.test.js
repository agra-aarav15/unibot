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
    assert.deepEqual(written.sort(), ['finance.md', 'forecast.csv', 'pricing.csv']);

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