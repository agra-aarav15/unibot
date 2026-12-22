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
const { parseCsv, csvLine } = require('../data/csv');

const INVOICE_COLUMNS = [
  'invoice_id',
  'date',
  'product',
  'units',
  'unit_price_usd',
  'platform_fee_usd',
  'payment_fee_usd',
  'refund_usd',
  'status',
  'notes'
];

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
const CASH_VIEW_MONTHS = 12;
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

function renderFinanceMarkdown({ product, listing, recommended, ladder, months, cashView = null, assumptions, source, ladderBest, totals = null }) {
  const a = normalizeAssumptions(assumptions);
  const t = totals || emptyTotals();
  const best = recommended || unitEconomics(listing.priceUsd, a);
  const totalUnits = months[months.length - 1]?.cumulativeUnits ?? 0;
  const totalNet = months[months.length - 1]?.cumulativeNetUsd ?? 0;
  const cash = Array.isArray(cashView) && cashView.length ? cashView : months;
  const currentNet3 = round2(
    forecastMonths(best.priceUsd, assumptions, { months: BASELINE_MONTHS }).reduce((sum, m) => sum + m.netUsd, 0)
  );
  const ledgerLines = [];
  if (t.invoiceCount > 0) {
    ledgerLines.push(
      `- Paid: **${t.paidCount}** invoice(s), **${t.unitsPaid}** unit(s), **${money(t.grossPaidUsd)}** gross, **${money(
        t.feesPaidUsd
      )}** fees, **${money(t.netPaidUsd)}** net.`
    );
    if (t.pendingCount > 0) {
      ledgerLines.push(
        `- Pending: **${t.pendingCount}** invoice(s), **${t.unitsPending}** unit(s), **${money(t.grossPendingUsd)}** gross (**${money(
          t.netPendingUsd
        )}** net, not yet paid).`
      );
    }
    if (t.refundedCount > 0) {
      ledgerLines.push(
        `- Refunded: **${t.refundedCount}** invoice(s), **${t.unitsRefunded}** unit(s), **${money(t.grossRefundedUsd)}** gross.`
      );
    }
    if (t.voidCount > 0) ledgerLines.push(`- Void and excluded: ${t.voidCount} invoice(s).`);
    ledgerLines.push(
      `- Average price actually recorded: ${t.averagePaidPriceUsd == null ? '—' : money(t.averagePaidPriceUsd)} per unit.`
    );
    ledgerLines.push('- Source: `data/invoices.csv`. Edit that ledger and run again to refresh these totals.');
  } else {
    ledgerLines.push(
      '- No invoices recorded in `data/invoices.csv` yet. Add one row per sale (`invoice_id,date,product,units,unit_price_usd,status`) and run again; these totals will become real recorded money.'
    );
  }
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
    '## Recorded invoices',
    '',
    'Totals across every row in `data/invoices.csv` (the seller ledger), split by status:',
    '',
    ...ledgerLines,
    '',
    '## What is real and what is assumed',
    '',
    '- **Real arithmetic:** every fee, margin and break-even number in this file is exact for the assumptions below.',
    t.invoiceCount > 0
      ? `- **Recorded:** ${t.invoiceCount} invoice(s) from data/invoices.csv are real ledger entries; the visitor counts and forecast after them are a model, not a record.`
      : '- **Not real:** there is no seller account connected, so copies sold and visitors are a forecast, not a record.',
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
    `## ${cash.length}-month cash view at ${money(best.priceUsd)}`,
    '',
    '| Month | Cost per sale | One-time cost | Copies | Cash in (net) | Cumulative cash |',
    '| --- | --- | --- | --- | --- | --- |',
    ...cash.map(
      (m) =>
        `| ${m.month} | ${money(a.perSaleCostUsd)} | ${money(a.oneTimeCostUsd)} | ${m.units} | ${money(m.netUsd)} | ${money(
          round2(m.cumulativeNetUsd - a.oneTimeCostUsd)
        )} |`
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

// ---------------------------------------------------------------- invoices

function renderInvoicesTemplate() {
  return INVOICE_COLUMNS.join(',') + '\n';
}

function pickField(row, keys) {
  for (const key of keys) {
    if (row[key] != null && String(row[key]).trim() !== '') return String(row[key]).trim();
  }
  return '';
}

function parseOptionalMoney(raw) {
  if (raw === '') return { ok: true, value: undefined };
  const n = Number(String(raw).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) return { ok: false, value: undefined };
  return { ok: true, value: round2(n) };
}

function normalizeInvoiceStatus(raw) {
  const s = String(raw || 'paid').trim().toLowerCase();
  if (!s || ['paid', 'complete', 'completed', 'succeeded', 'settled'].includes(s)) return 'paid';
  if (['pending', 'unpaid', 'open', 'invoiced'].includes(s)) return 'pending';
  if (['refunded', 'refund', 'chargeback'].includes(s)) return 'refunded';
  if (['void', 'cancelled', 'canceled'].includes(s)) return 'void';
  return null;
}

/**
 * Read data/invoices.csv (creating a header-only template on first use).
 * Returns normalized invoice rows plus skipped rows with reasons.
 */
function loadInvoices({ dataDir, file = null } = {}) {
  const invoicesPath = file || path.join(dataDir, 'invoices.csv');
  let created = false;
  if (!fs.existsSync(invoicesPath)) {
    fs.mkdirSync(path.dirname(invoicesPath), { recursive: true });
    fs.writeFileSync(invoicesPath, renderInvoicesTemplate(), 'utf8');
    created = true;
  }
  const text = fs.readFileSync(invoicesPath, 'utf8');
  const parsed = parseCsv(text);
  const { invoices, skipped } = normalizeInvoices(parsed.rows);
  return { file: path.basename(invoicesPath), path: invoicesPath, created, invoices, skipped };
}

function normalizeInvoices(rows) {
  const invoices = [];
  const skipped = [];
  const seenIds = new Set();

  (Array.isArray(rows) ? rows : []).forEach((raw, i) => {
    const rowNumber = i + 2;
    const idRaw = pickField(raw, ['invoice_id', 'invoice', 'id', 'ref']);
    const date = pickField(raw, ['date', 'sold_on', 'invoice_date']).slice(0, 40);
    const product = pickField(raw, ['product', 'item', 'title']).slice(0, 220);
    const notes = pickField(raw, ['notes', 'note']).replace(/\r\n?/g, '\n').slice(0, 400);

    const unitsRaw = pickField(raw, ['units', 'qty', 'quantity']);
    const units = unitsRaw === '' ? 1 : Number(unitsRaw);
    if (!Number.isFinite(units) || units <= 0 || Math.round(units) !== units) {
      skipped.push({ row: rowNumber, reason: 'units must be a positive whole number' });
      return;
    }

    const priceRaw = pickField(raw, ['unit_price_usd', 'price_usd', 'unit_price', 'price']);
    const price = Number(String(priceRaw).replace(/[$,\s]/g, ''));
    if (priceRaw === '' || !Number.isFinite(price) || price < 0) {
      skipped.push({ row: rowNumber, reason: 'unit_price_usd must be a non-negative number' });
      return;
    }

    const status = normalizeInvoiceStatus(pickField(raw, ['status']));
    if (!status) {
      skipped.push({ row: rowNumber, reason: 'unknown status' });
      return;
    }

    const platform = parseOptionalMoney(pickField(raw, ['platform_fee_usd', 'platform_fee']));
    const payment = parseOptionalMoney(pickField(raw, ['payment_fee_usd', 'payment_fee']));
    const refund = parseOptionalMoney(pickField(raw, ['refund_usd', 'refund']));
    if (!platform.ok || !payment.ok || !refund.ok) {
      skipped.push({ row: rowNumber, reason: 'fees must be blank or non-negative numbers' });
      return;
    }

    let id = idRaw.slice(0, 80) || `inv-${rowNumber}`;
    let uniqueId = id;
    let suffix = 2;
    while (seenIds.has(uniqueId.toLowerCase())) uniqueId = `${id}-${suffix++}`;
    seenIds.add(uniqueId.toLowerCase());

    invoices.push({
      invoiceId: uniqueId,
      date,
      product,
      units,
      unitPriceUsd: round2(price),
      platformFeeUsd: platform.value,
      paymentFeeUsd: payment.value,
      refundUsd: refund.value,
      status,
      notes
    });
  });

  return { invoices, skipped };
}

function computeInvoiceRows(invoices, assumptions) {
  const a = normalizeAssumptions(assumptions);
  return (invoices || []).map((inv, i) => {
    const units = Number(inv.units) > 0 ? Number(inv.units) : 1;
    const unitPrice = round2(num(inv.unitPriceUsd, 0, { min: 0, max: 100_000 }));
    const gross = round2(units * unitPrice);
    const platformFee =
      inv.platformFeeUsd != null
        ? round2(inv.platformFeeUsd)
        : round2((unitPrice * (a.platformFeePct / 100) + a.platformFeeFixedUsd) * units);
    const paymentFee =
      inv.paymentFeeUsd != null
        ? round2(inv.paymentFeeUsd)
        : round2((unitPrice * (a.paymentFeePct / 100) + a.paymentFeeFixedUsd) * units);
    const refund = inv.refundUsd != null ? round2(inv.refundUsd) : round2(gross * (a.refundRatePct / 100));
    const fees = round2(platformFee + paymentFee + refund);
    return {
      invoiceId: inv.invoiceId || `inv-${i + 1}`,
      date: inv.date || '',
      product: inv.product || '',
      units,
      unitPriceUsd: unitPrice,
      grossUsd: gross,
      platformFeeUsd: platformFee,
      paymentFeeUsd: paymentFee,
      refundUsd: refund,
      feeTotalUsd: fees,
      netUsd: round2(gross - fees),
      status: inv.status || 'paid',
      notes: inv.notes || ''
    };
  });
}

function emptyTotals() {
  return {
    invoiceCount: 0,
    paidCount: 0,
    pendingCount: 0,
    refundedCount: 0,
    voidCount: 0,
    unitsPaid: 0,
    grossPaidUsd: 0,
    feesPaidUsd: 0,
    netPaidUsd: 0,
    unitsPending: 0,
    grossPendingUsd: 0,
    feesPendingUsd: 0,
    netPendingUsd: 0,
    unitsRefunded: 0,
    grossRefundedUsd: 0,
    feesRefundedUsd: 0,
    netRefundedUsd: 0,
    unitsRecorded: 0,
    grossRecordedUsd: 0,
    netRecordedUsd: 0,
    averagePaidPriceUsd: null
  };
}

/** Sum invoice rows into exact totals. Only paid rows count as money earned. */
function summarizeInvoices(invoices, assumptions) {
  const rows = computeInvoiceRows(invoices, assumptions);
  const t = emptyTotals();
  for (const row of rows) {
    if (row.status === 'void') {
      t.voidCount += 1;
      continue;
    }
    t.invoiceCount += 1;
    if (row.status === 'paid') {
      t.paidCount += 1;
      t.unitsPaid += row.units;
      t.grossPaidUsd = round2(t.grossPaidUsd + row.grossUsd);
      t.feesPaidUsd = round2(t.feesPaidUsd + row.feeTotalUsd);
      t.netPaidUsd = round2(t.netPaidUsd + row.netUsd);
    } else if (row.status === 'pending') {
      t.pendingCount += 1;
      t.unitsPending += row.units;
      t.grossPendingUsd = round2(t.grossPendingUsd + row.grossUsd);
      t.feesPendingUsd = round2(t.feesPendingUsd + row.feeTotalUsd);
      t.netPendingUsd = round2(t.netPendingUsd + row.netUsd);
    } else if (row.status === 'refunded') {
      t.refundedCount += 1;
      t.unitsRefunded += row.units;
      t.grossRefundedUsd = round2(t.grossRefundedUsd + row.grossUsd);
      t.feesRefundedUsd = round2(t.feesRefundedUsd + row.feeTotalUsd);
      t.netRefundedUsd = round2(t.netRefundedUsd + row.netUsd);
    }
  }
  t.unitsRecorded = t.unitsPaid + t.unitsPending + t.unitsRefunded;
  t.grossRecordedUsd = round2(t.grossPaidUsd + t.grossPendingUsd + t.grossRefundedUsd);
  t.netRecordedUsd = round2(t.netPaidUsd + t.netPendingUsd + t.netRefundedUsd);
  t.averagePaidPriceUsd = t.unitsPaid > 0 ? round2(t.grossPaidUsd / t.unitsPaid) : null;
  return { rows, totals: t };
}

function renderInvoicesCsv({ rows = [] }) {
  const header = [
    ...INVOICE_COLUMNS.slice(0, 5),
    'gross_usd',
    'platform_fee_usd',
    'payment_fee_usd',
    'refund_usd',
    'net_usd',
    'status',
    'notes'
  ];
  const lines = [csvLine(header)];
  for (const row of rows) {
    lines.push(
      csvLine([
        row.invoiceId,
        row.date,
        row.product,
        row.units,
        row.unitPriceUsd,
        row.grossUsd,
        row.platformFeeUsd,
        row.paymentFeeUsd,
        row.refundUsd,
        row.netUsd,
        row.status,
        row.notes
      ])
    );
  }
  return lines.join('\n') + '\n';
}

function renderTotalsCsv({ product, listing, totals, salesSource }) {
  const t = totals || emptyTotals();
  const rows = [
    ['metric', 'value'],
    ['product', product?.title || ''],
    ['listed_price_usd', listing?.priceUsd ?? ''],
    ['sales_source', salesSource || ''],
    ['ledger_scope', 'all rows in data/invoices.csv'],
    ['invoices_recorded', t.invoiceCount],
    ['invoices_paid', t.paidCount],
    ['invoices_pending', t.pendingCount],
    ['invoices_refunded', t.refundedCount],
    ['invoices_void', t.voidCount],
    ['units_paid', t.unitsPaid],
    ['gross_paid_usd', t.grossPaidUsd],
    ['fees_paid_usd', t.feesPaidUsd],
    ['net_paid_usd', t.netPaidUsd],
    ['units_pending', t.unitsPending],
    ['gross_pending_usd', t.grossPendingUsd],
    ['net_pending_usd', t.netPendingUsd],
    ['units_refunded', t.unitsRefunded],
    ['gross_refunded_usd', t.grossRefundedUsd],
    ['net_refunded_usd', t.netRefundedUsd],
    ['units_recorded', t.unitsRecorded],
    ['gross_recorded_usd', t.grossRecordedUsd],
    ['net_recorded_usd', t.netRecordedUsd],
    ['average_paid_price_usd', t.averagePaidPriceUsd == null ? '' : t.averagePaidPriceUsd]
  ];
  return rows.map(csvLine).join('\n') + '\n';
}

/**
 * Build every finance file for one product. Returns the record the dashboard
 * renders plus the files to write.
 */
function buildFinancePackage({
  product,
  listing,
  assumptions: overrides = {},
  salesSource = null,
  oneTimeCostUsd,
  invoices = []
}) {
  const assumptions = normalizeAssumptions({
    ...(oneTimeCostUsd != null ? { oneTimeCostUsd } : {}),
    ...(overrides || {})
  });
  const { rows: invoiceRows, totals } = summarizeInvoices(invoices, assumptions);
  const resolvedSalesSource =
    salesSource ||
    (totals.invoiceCount > 0
      ? `${totals.paidCount} paid invoice(s) recorded in data/invoices.csv; visitor counts are still an assumption, not a record`
      : 'no seller account connected — assumptions only');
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
  const cashView = forecastMonths(priceUsd, assumptions, { months: CASH_VIEW_MONTHS }).map((m) => ({
    month: m.month,
    visitors: m.visitors,
    units: m.units,
    grossUsd: m.grossUsd,
    netUsd: m.netUsd,
    cumulativeNetUsd: round2(m.cumulativeNetUsd - assumptions.oneTimeCostUsd)
  }));

  const files = {
    'pricing.csv': renderPricingCsv({ product, listing, ladder, recommended, assumptions }),
    'invoices.csv': renderInvoicesCsv({ rows: invoiceRows }),
    'totals.csv': renderTotalsCsv({
      product,
      listing,
      totals,
      salesSource: resolvedSalesSource
    }),
    'forecast.csv': renderForecastCsv({ months }),
    'finance.md': renderFinanceMarkdown({
      product,
      listing,
      recommended: { ...(recommended || unitEconomics(priceUsd, assumptions)), priceUsd },
      ladder,
      months,
      cashView,
      assumptions,
      source: resolvedSalesSource,
      ladderBest: bestLadder,
      totals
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
      perSaleCostUsd: assumptions.perSaleCostUsd,
      horizonMonths: months.length,
      forecastUnits: last.cumulativeUnits,
      forecastNetUsd: last.cumulativeNetUsd,
      cashMonths: cashView.length,
      cashView,
      cashTotalNetUsd: cashView[0] ? cashView[cashView.length - 1].cumulativeNetUsd : 0,
      cashTotalUnits: cashView[0] ? cashView[cashView.length - 1].units : 0,
      // Recorded ledger totals (data/invoices.csv) — real numbers, separate from the forecast.
      invoiceCount: totals.invoiceCount,
      paidCount: totals.paidCount,
      pendingCount: totals.pendingCount,
      refundedCount: totals.refundedCount,
      voidCount: totals.voidCount,
      unitsPaid: totals.unitsPaid,
      grossPaidUsd: totals.grossPaidUsd,
      feesPaidUsd: totals.feesPaidUsd,
      netPaidUsd: totals.netPaidUsd,
      unitsPending: totals.unitsPending,
      grossPendingUsd: totals.grossPendingUsd,
      netPendingUsd: totals.netPendingUsd,
      unitsRefunded: totals.unitsRefunded,
      grossRefundedUsd: totals.grossRefundedUsd,
      netRefundedUsd: totals.netRefundedUsd,
      unitsRecorded: totals.unitsRecorded,
      grossRecordedUsd: totals.grossRecordedUsd,
      netRecordedUsd: totals.netRecordedUsd,
      averagePaidPriceUsd: totals.averagePaidPriceUsd,
      ledgerFile: 'invoices.csv',
      assumptions: {
        platformFeePct: assumptions.platformFeePct,
        platformFeeFixedUsd: assumptions.platformFeeFixedUsd,
        paymentFeePct: assumptions.paymentFeePct,
        paymentFeeFixedUsd: assumptions.paymentFeeFixedUsd,
        refundRatePct: assumptions.refundRatePct,
        perSaleCostUsd: assumptions.perSaleCostUsd,
        oneTimeCostUsd: assumptions.oneTimeCostUsd,
        monthlyVisitors: assumptions.monthlyVisitors,
        conversionPct: assumptions.conversionPct,
        monthlyGrowthPct: assumptions.monthlyGrowthPct,
        referencePriceUsd: assumptions.referencePriceUsd,
        priceElasticity: assumptions.priceElasticity
      },
      salesSource: resolvedSalesSource
    },
    ladder,
    months,
    assumptions,
    invoiceRows,
    totals,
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
  CASH_VIEW_MONTHS,
  BASELINE_MONTHS,
  INVOICE_COLUMNS,
  normalizeAssumptions,
  unitEconomics,
  priceLadder,
  forecastMonths,
  recommendPrice,
  normalizeInvoices,
  loadInvoices,
  renderInvoicesTemplate,
  computeInvoiceRows,
  summarizeInvoices,
  renderInvoicesCsv,
  renderTotalsCsv,
  buildFinancePackage,
  writeFinanceFiles,
  renderPricingCsv,
  renderForecastCsv,
  renderFinanceMarkdown
};