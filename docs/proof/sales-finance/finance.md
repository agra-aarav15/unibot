# A Weekly Invoice Routine For Freelance Designers Playbook — Reusable Monthly Workflow (PDF) — pricing and forecast

Prepared by UniBot. Sales source: 1 paid invoice(s) recorded in data/invoices.csv; visitor counts are still an assumption, not a record.

## Start here

- The listing price is **$9.00**.
- Under these demand assumptions $5.00 would net the most over three months ($163.80 vs $155.82). That is a model result, not a rule.
- You keep **$7.42** per sale after fees (82.4% of the price).
- Break-even: no one-time cost entered, so the first sale is already profit. Add your setup/ad spend to `one-time cost` in `pricing.csv` to see a break-even point.
- Forecast for 6 months: **53** copies, **$393.26** net.

## Recorded invoices

Totals across every row in `data/invoices.csv` (the seller ledger), split by status:

- Paid: **1** invoice(s), **1** unit(s), **$9.00** gross, **$1.58** fees, **$7.42** net.
- Average price actually recorded: $9.00 per unit.
- Source: `data/invoices.csv`. Edit that ledger and run again to refresh these totals.

## What is real and what is assumed

- **Real arithmetic:** every fee, margin and break-even number in this file is exact for the assumptions below.
- **Recorded:** 1 invoice(s) from data/invoices.csv are real ledger entries; the visitor counts and forecast after them are a model, not a record.
  Source for sales history: 1 paid invoice(s) recorded in data/invoices.csv; visitor counts are still an assumption, not a record.
- Change any number in `pricing.csv` and the margin column still holds; only the forecast curve depends on the visitor assumptions.

## Assumptions

| Field | Value |
| --- | --- |
| Platform fee | 10% + $0.50 |
| Payment fee | 0% + $0.00 |
| Refund allowance | 2% |
| Per-sale cost | $0.00 |
| One-time cost | $0.00 |
| Monthly visitors (assumed) | 300 |
| Conversion (assumed) | 2% |
| Visitor growth (assumed) | 15%/month |
| Reference price (assumed) | $9.00 |
| Price elasticity (assumed) | 1.2 |

## Price ladder

| Price | Fees | You keep | Margin | Break-even units |
| --- | --- | --- | --- | --- |
| $5.00 | $1.10 | $3.90 | 78.0% | 0 |
| $7.00 | $1.34 | $5.66 | 80.9% | 0 |
| $9.00 | $1.58 | $7.42 | 82.4% | 0 |
| $12.00 | $1.94 | $10.06 | 83.8% | 0 |
| $15.00 | $2.30 | $12.70 | 84.7% | 0 |
| $19.00 | $2.78 | $16.22 | 85.4% | 0 |
| $24.00 | $3.38 | $20.62 | 85.9% | 0 |
| $29.00 | $3.98 | $25.02 | 86.3% | 0 |
| $39.00 | $5.18 | $33.82 | 86.7% | 0 |
| $49.00 | $6.38 | $42.62 | 87.0% | 0 |

## 6-month forecast at $9.00

| Month | Visitors (assumed) | Copies | Gross | Net | Cumulative net |
| --- | --- | --- | --- | --- | --- |
| 1 | 300 | 6 | $54.00 | $44.52 | $44.52 |
| 2 | 345 | 7 | $63.00 | $51.94 | $96.46 |
| 3 | 397 | 8 | $72.00 | $59.36 | $155.82 |
| 4 | 456 | 9 | $81.00 | $66.78 | $222.60 |
| 5 | 525 | 11 | $99.00 | $81.62 | $304.22 |
| 6 | 603 | 12 | $108.00 | $89.04 | $393.26 |

## 12-month cash view at $9.00

| Month | Cost per sale | One-time cost | Copies | Cash in (net) | Cumulative cash |
| --- | --- | --- | --- | --- | --- |
| 1 | $0.00 | $0.00 | 6 | $44.52 | $44.52 |
| 2 | $0.00 | $0.00 | 7 | $51.94 | $96.46 |
| 3 | $0.00 | $0.00 | 8 | $59.36 | $155.82 |
| 4 | $0.00 | $0.00 | 9 | $66.78 | $222.60 |
| 5 | $0.00 | $0.00 | 11 | $81.62 | $304.22 |
| 6 | $0.00 | $0.00 | 12 | $89.04 | $393.26 |
| 7 | $0.00 | $0.00 | 14 | $103.88 | $497.14 |
| 8 | $0.00 | $0.00 | 16 | $118.72 | $615.86 |
| 9 | $0.00 | $0.00 | 18 | $133.56 | $749.42 |
| 10 | $0.00 | $0.00 | 21 | $155.82 | $905.24 |
| 11 | $0.00 | $0.00 | 24 | $178.08 | $1083.32 |
| 12 | $0.00 | $0.00 | 28 | $207.76 | $1291.08 |

## Before you trust the forecast

- Replace the visitor and conversion assumptions with your own traffic once the listing has run for two weeks.
- If you run ads, put the ad spend into the one-time cost so break-even means something.
- The listing price and the forecast are suggestions, not promises. UniBot does not promise sales.
