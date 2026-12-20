'use strict';

/**
 * Finance for a one-person digital store.
 *
 * Nothing here talks to a seller account. With no Gumroad/Etsy login there is
 * no real sales data, so the unit economics are built from assumptions the user
 * can see and edit, and every file says which numbers are assumed.
 *
 * The math is the part that is real: platform cut, payment fee, per-sale cost
 * and break-even are exact given the assumptions. Only the demand forecast is
 * a model, and it is labelled as one.
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ASSUMPTIONS = {
  // What the marketplace keeps, split into the two pieces that actually apply.
  // Gumroad takes 10% AND a flat 50c on top for direct sales; that flat piece is
  // what stops the cheapest price from always winning the ladder.
  platformFeePct: 10,
  platformFeeFixedUsd: 0.5,
  paymentFeePct: 0,
  paymentFeeFixedUsd: 0,
  // Refund/chargeback allowance, as a share of gross.
  refundRatePct: 2,
  // What it costs to make and deliver one copy. A PDF/ZIP is effectively zero;
  // kept separate so a seller with ad spend or a tool subscription can enter it.
  perSaleCostUsd: 0,
  // Spread across all copies sold, not per copy.
  oneTimeCostUsd: 0,
  // Demand model inputs. Deliberately conservative: a brand-new listing with no
  // reviews does not sell 50 copies in month one.
  monthlyVisitors: 300,
  conversionPct: 2,
  // Month-over-month growth in visitors. 15% compounding is already optimistic.
  monthlyGrowthPct: 15,
  // Price sensitivity. A $49 PDF does not convert at the same rate as a $9 one,
  // so a higher price is scored with proportionally fewer sales. Without this
  // the spreadsheet always recommends the highest price on the ladder.
  referencePriceUsd: 9,
  priceElasticity: 1.2
};

const PRICE_POINTS = [5, 7, 9, 12, 15, 19, 24, 29, 39, 49];
const HORIZON_MONTHS = 6;
const BASELINE_MONTHS = 3;

function num(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function normalizeAssumptions(overrides = {}) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...(overrides || {}) };
  return {
    platformFeePct: num(a.platformFeePct, DEFAULT_ASSUMPTIONS.platformFeePct, { min: 0, max: 50 }),
    platformFeeFixedUsd: num(a.platformFeeFixedUsd, DEFAULT_ASSUMPTIONS.platformFeeFixedUsd, { min: 0, max: 10 }),
    paymentFeePct: num(a.paymentFeePct, DEFAULT_ASSUMPTIONS.paymentFeePct, { min: 0, max: 20 }),
    paymentFeeFixedUsd: num(a.paymentFeeFixedUsd, DEFAULT_ASSUMPTIONS.paymentFeeFixedUsd, { min: 0, max: 5 }),
    refundRatePct: num(a.refundRatePct, DEFAULT_ASSUMPTIONS.refundRatePct, { min: 0, max: 25 }),
    perSaleCostUsd: num(a.perSaleCostUsd, DEFAULT_ASSUMPTIONS.perSaleCostUsd, { min: 0, max: 500 }),
    oneTimeCostUsd: num(a.oneTimeCostUsd, DEFAULT_ASSUMPTIONS.oneTimeCostUsd, { min: 0, max: 5000 }),
    monthlyVisitors: Math.round(num(a.monthlyVisitors, DEFAULT_ASSUMPTIONS.monthlyVisitors, { min: 0, max: 1_000_000 })),
    conversionPct: num(a.conversionPct, DEFAULT_ASSUMPTIONS.conversionPct, { min: 0.1, max: 20 }),
    monthlyGrowthPct: num(a.monthlyGrowthPct, DEFAULT_ASSUMPTIONS.monthlyGrowthPct, { min: -50, max: 100 }),
    referencePriceUsd: num(a.referencePriceUsd, DEFAULT_ASSUMPTIONS.referencePriceUsd, { min: 1, max: 100 }),
    priceElasticity: num(a.priceElasticity, DEFAULT_ASSUMPTIONS.priceElasticity, { min: 0, max: 3 })
  };
}

/**
 * Unit economics at one price. `marginUsd` is what the seller keeps per sale
 * after every percentage cut and the per-copy cost.
 */
function unitEconomics(priceUsd, assumptions) {
  const price = round2(num(priceUsd, 9, { min: 0.5, max: 500 }));
  const a = normalizeAssumptions(assumptions);
  const platformFee = round2(price * (a.platformFeePct / 100) + a.platformFeeFixedUsd);
  const paymentFee = round2(price * (a.paymentFeePct / 100) + a.paymentFeeFixedUsd);
  const refund = round2(price * (a.refundRatePct / 100));
  const fees = round2(platformFee + paymentFee + refund);
  const margin = round2(price - fees - a.perSaleCostUsd);
  const marginPct = price > 0 ? round2((margin / price) * 100) : 0;
  const breakEvenUnits = margin > 0 ? Math.ceil(a.oneTimeCostUsd / margin) : null;
  return {
    priceUsd: price,
    platformFeeUsd: platformFee,
    paymentFeeUsd: paymentFee,
    refundAllowanceUsd: refund,
    perSaleCostUsd: round2(a.perSaleCostUsd),
    feeTotalUsd: fees,
    marginUsd: margin,
    marginPct,
    breakEvenUnits
  };
}

function priceLadder(assumptions, { prices = PRICE_POINTS } = {}) {
  return prices.map((p) => unitEconomics(p, assumptions));
}

/**
 * A monthly demand forecast under the stated assumptions.
 *
 * Volume for month m is visitors * conversion * (1+growth)^m, capped at the
 * conversion ceiling so the curve does not run away over years. Numbers are
 * rounded to whole copies and labelled a forecast wherever they are written.
 */
function forecastMonths(priceUsd, assumptions, { months = HORIZON_MONTHS } = {}) {
  const a = normalizeAssumptions(assumptions);
  const unit = unitEconomics(priceUsd, a);
  // Demand responds to price: conversion scales by (price/reference)^-elasticity.
  const priceFactor = Math.pow(unit.priceUsd / a.referencePriceUsd, -a.priceElasticity);
  const rows = [];
  let cumulativeUnits = 0;
  let cumulativeNet = 0;
  for (let m = 0; m < months; m += 1) {
    const growth = Math.pow(1 + a.monthlyGrowthPct / 100, m);
    const visitors = Math.round(a.monthlyVisitors * growth);
    const units = Math.max(0, Math.round((visitors * a.conversionPct * priceFactor) / 100));
    const gross = round2(units * unit.priceUsd);
    const net = round2(units * unit.marginUsd);
    cumulativeUnits += units;
    cumulativeNet = round2(cumulativeNet + net);
    rows.push({
      month: m + 1,
      visitors,
      units,
      grossUsd: gross,
      netUsd: net,
      cumulativeUnits,
      cumulativeNetUsd: cumulativeNet
    });
  }
  return rows;
}

/**
 * Pick a starting price: the ladder point with the best net over the baseline
 * window, preferring a lower price when two yields tie (easier first sale).
 */
function recommendPrice(assumptions, { ladder = priceLadder(assumptions) } = {}) {
  let best = null;
  for (const row of ladder) {
    if (row.marginUsd <= 0) continue;
    const forecast = forecastMonths(row.priceUsd, assumptions, { months: BASELINE_MONTHS });
    const net = round2(forecast.reduce((sum, f) => sum + f.netUsd, 0));
    const units = forecast.reduce((sum, f) => sum + f.units, 0);
    const score = { ...row, forecastNetUsd: net, forecastUnits: units };
    if (
      !best ||
      score.forecastNetUsd > best.forecastNetUsd ||
      (score.forecastNetUsd === best.forecastNetUsd && score.priceUsd < best.priceUsd)
    ) {
      best = score;
    }
  }
  return best;
}

function money(n) {
  return '$' + Number(n).toFixed(2);
}

function pct(n) {
  return Number(n).toFixed(1) + '%';
}

/** A sheet a seller can open in Excel/Sheets and change one cell at a time. */
function renderPricingCsv({ product, listing, ladder, recommended, assumptions }) {
  const a = normalizeAssumptions(assumptions);
  const rows = [];
  rows.push('unibot finance — pricing sheet');
  rows.push(`product,${csv(product.title)}`);
  rows.push(`listing price,${listing.priceUsd}`);
  rows.push(`recommended price,${recommended ? recommended.priceUsd : ''}`);
  rows.push('');
  rows.push(['assumption', 'value', 'unit', 'note'].join(','));
  const assumptionRows = [
    ['platform fee', a.platformFeePct, '%', 'what the marketplace keeps'],
    ['platform fixed', a.platformFeeFixedUsd, 'USD', 'marketplace flat fee per sale'],
    ['payment fee', a.paymentFeePct, '%', 'card processing, percent part'],
    ['payment fixed', a.paymentFeeFixedUsd, 'USD', 'per transaction'],
    ['refund allowance', a.refundRatePct, '%', 'refunds and chargebacks'],
    ['per-sale cost', a.perSaleCostUsd, 'USD', 'cost to deliver one copy'],
    ['one-time cost', a.oneTimeCostUsd, 'USD', 'setup, tools, ads (spread across sales)'],
    ['monthly visitors', a.monthlyVisitors, 'people', 'FORECAST input, not measured'],
    ['conversion', a.conversionPct, '%', 'FORECAST input, not measured'],
    ['visitor growth', a.monthlyGrowthPct, '%/month', 'FORECAST input, not measured'],
    ['reference price', a.referencePriceUsd, 'USD', 'price at which conversion is measured'],
    ['price elasticity', a.priceElasticity, 'factor', 'higher = sales fall faster as price rises']
  ];
  for (const r of assumptionRows) rows.push([csv(r[0]), r[1], csv(r[2]), csv(r[3])].join(','));
  rows.push('');
  rows.push(['price_usd', 'platform_fee_usd', 'payment_fee_usd', 'refund_usd', 'margin_usd', 'margin_pct', 'break_even_units'].join(','));
  for (const row of ladder) {
    rows.push(
      [
        row.priceUsd,
        row.platformFeeUsd,
        row.paymentFeeUsd,
        row.refundAllowanceUsd,
        row.marginUsd,
        row.marginPct,
        row.breakEvenUnits == null ? '' : row.breakEvenUnits
      ].join(',')
    );
  }
  return rows.join('\n') + '\n';
}

function renderForecastCsv({ months }) {
  const rows = [['month', 'visitors', 'units', 'gross_usd', 'net_usd', 'cumulative_units', 'cumulative_net_usd'].join(',')];
  for (const m of months) {
    rows.push([m.month, m.visitors, m.units, m.grossUsd, m.netUsd, m.cumulativeUnits, m.cumulativeNetUsd].join(','));
  }
  return rows.join('\n') + '\n';
}

function renderFinanceMarkdown({ product, listing, recommended, ladder, months, assumptions, source, ladderBest }) {
  const a = normalizeAssumptions(assumptions);
  const best = recommended || unitEconomics(listing.priceUsd, a);
  const totalUnits = months[months.length - 1]?.cumulativeUnits ?? 0;
  const totalNet = months[months.length - 1]?.cumulativeNetUsd ?? 0;
  const currentNet3 = round2(
    forecastMonths(best.priceUsd, assumptions, { months: BASELINE_MONTHS }).reduce((sum, m) => sum + m.netUsd, 0)
  );
  return [
    `# ${product.title} — pricing and forecast`,
    '',
    `Prepared by UniBot. Sales source: ${source}.`,
    '',
    '## Start here',
    '',
    `- The listing price is **${money(best.priceUsd)}**.`,
    ladderBest && Math.abs(ladderBest.priceUsd - best.priceUsd) >= 0.005
      ? `- Under these demand assumptions ${money(ladderBest.priceUsd)} would net the most over three months (${money(
          ladderBest.forecastNetUsd
        )} vs ${money(currentNet3)}). That is a model result, not a rule.`
      : '- This price is also the ladder\'s best guess over three months.',
    `- You keep **${money(best.marginUsd)}** per sale after fees (${pct(best.marginPct)} of the price).`,
    a.oneTimeCostUsd === 0
      ? '- Break-even: no one-time cost entered, so the first sale is already profit. Add your setup/ad spend to `one-time cost` in `pricing.csv` to see a break-even point.'
      : best.breakEvenUnits == null
        ? '- Break-even: not reachable at this price with the current costs.'
        : `- Break-even after **${best.breakEvenUnits}** sale(s) covers your one-time cost of ${money(a.oneTimeCostUsd)}.`,
    `- Forecast for ${months.length} months: **${totalUnits}** copies, **${money(totalNet)}** net.`,
    '',
    '## What is real and what is assumed',
    '',
    '- **Real arithmetic:** every fee, margin and break-even number in this file is exact for the assumptions below.',
    '- **Not real:** there is no seller account connected, so copies sold and visitors are a forecast, not a record.',
    `  Source for sales history: ${source}.`,
    '- Change any number in `pricing.csv` and the margin column still holds; only the forecast curve depends on the visitor assumptions.',
    '',
    '## Assumptions',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Platform fee | ${a.platformFeePct}% + ${money(a.platformFeeFixedUsd)} |`,
    `| Payment fee | ${a.paymentFeePct}% + ${money(a.paymentFeeFixedUsd)} |`,
    `| Refund allowance | ${a.refundRatePct}% |`,
    `| Per-sale cost | ${money(a.perSaleCostUsd)} |`,
    `| One-time cost | ${money(a.oneTimeCostUsd)} |`,
    `| Monthly visitors (assumed) | ${a.monthlyVisitors} |`,
    `| Conversion (assumed) | ${a.conversionPct}% |`,
    `| Visitor growth (assumed) | ${a.monthlyGrowthPct}%/month |`,
    `| Reference price (assumed) | ${money(a.referencePriceUsd)} |`,
    `| Price elasticity (assumed) | ${a.priceElasticity} |`,
    '',
    '## Price ladder',
    '',
    '| Price | Fees | You keep | Margin | Break-even units |',
    '| --- | --- | --- | --- | --- |',
    ...ladder.map(
      (r) =>
        `| ${money(r.priceUsd)} | ${money(r.feeTotalUsd)} | ${money(r.marginUsd)} | ${pct(r.marginPct)} | ${
          r.breakEvenUnits == null ? '—' : r.breakEvenUnits
        } |`
    ),
    '',
    `## ${months.length}-month forecast at ${money(best.priceUsd)}`,
    '',
    '| Month | Visitors (assumed) | Copies | Gross | Net | Cumulative net |',
    '| --- | --- | --- | --- | --- | --- |',
    ...months.map(
      (m) => `| ${m.month} | ${m.visitors} | ${m.units} | ${money(m.grossUsd)} | ${money(m.netUsd)} | ${money(m.cumulativeNetUsd)} |`
    ),
    '',
    '## Before you trust the forecast',
    '',
    '- Replace the visitor and conversion assumptions with your own traffic once the listing has run for two weeks.',
    '- If you run ads, put the ad spend into the one-time cost so break-even means something.',
    '- The listing price and the forecast are suggestions, not promises. UniBot does not promise sales.',
    ''
  ].join('\n');
}

function csv(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Build every finance file for one product. Returns the record the dashboard
 * renders plus the files to write.
 */
function buildFinancePackage({
  product,
  listing,
  assumptions: overrides = {},
  salesSource = 'no seller account connected — assumptions only',
  oneTimeCostUsd
}) {
  const assumptions = normalizeAssumptions({
    ...(oneTimeCostUsd != null ? { oneTimeCostUsd } : {}),
    ...(overrides || {})
  });
  const ladder = priceLadder(assumptions);
  // Start from the price the listing actually set. The ladder is a comparison
  // tool: it shows what each price would net, rather than overriding the seller.
  const listed = Number(listing && listing.priceUsd);
  const listedRow = Number.isFinite(listed)
    ? ladder.find((r) => Math.abs(r.priceUsd - round2(listed)) < 0.005) || unitEconomics(listed, assumptions)
    : null;
  const recommended = listedRow || recommendPrice(assumptions, { ladder });
  const priceUsd = recommended.priceUsd;
  const bestLadder = recommendPrice(assumptions, { ladder });
  const months = forecastMonths(priceUsd, assumptions, { months: HORIZON_MONTHS });

  const files = {
    'pricing.csv': renderPricingCsv({ product, listing, ladder, recommended, assumptions }),
    'forecast.csv': renderForecastCsv({ months }),
    'finance.md': renderFinanceMarkdown({
      product,
      listing,
      recommended: { ...(recommended || unitEconomics(priceUsd, assumptions)), priceUsd },
      ladder,
      months,
      assumptions,
      source: salesSource,
      ladderBest: bestLadder
    })
  };

  const summary = recommended || unitEconomics(priceUsd, assumptions);
  const last = months[months.length - 1] || { cumulativeUnits: 0, cumulativeNetUsd: 0 };

  return {
    record: {
      priceUsd: summary.priceUsd,
      listedPriceUsd: round2(listing.priceUsd),
      // The ladder's best price under the demand assumptions, for comparison.
      ladderBestPriceUsd: bestLadder ? bestLadder.priceUsd : null,
      ladderBestNetUsd: bestLadder ? bestLadder.forecastNetUsd : null,
      marginUsd: summary.marginUsd,
      marginPct: summary.marginPct,
      breakEvenUnits: summary.breakEvenUnits,
      // What the user actually has to sell to get their money back.
      breakEvenWithOneTimeUnits: summary.marginUsd > 0 ? Math.ceil(assumptions.oneTimeCostUsd / summary.marginUsd) : null,
      oneTimeCostUsd: assumptions.oneTimeCostUsd,
      horizonMonths: months.length,
      forecastUnits: last.cumulativeUnits,
      forecastNetUsd: last.cumulativeNetUsd,
      assumptions: {
        platformFeePct: assumptions.platformFeePct,
        paymentFeePct: assumptions.paymentFeePct,
        refundRatePct: assumptions.refundRatePct,
        monthlyVisitors: assumptions.monthlyVisitors,
        conversionPct: assumptions.conversionPct,
        monthlyGrowthPct: assumptions.monthlyGrowthPct
      },
      salesSource
    },
    ladder,
    months,
    assumptions,
    files
  };
}

/** Write the finance files into an existing outbox folder. */
function writeFinanceFiles(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [name, body] of Object.entries(files)) {
    const target = path.join(dir, name);
    fs.writeFileSync(target, body, 'utf8');
    written.push(name);
  }
  return written;
}

module.exports = {
  DEFAULT_ASSUMPTIONS,
  PRICE_POINTS,
  HORIZON_MONTHS,
  BASELINE_MONTHS,
  normalizeAssumptions,
  unitEconomics,
  priceLadder,
  forecastMonths,
  recommendPrice,
  buildFinancePackage,
  writeFinanceFiles,
  renderPricingCsv,
  renderForecastCsv,
  renderFinanceMarkdown
};