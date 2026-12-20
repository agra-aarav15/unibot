# UniBot v0.1

A folder you download and double-click. It runs a small AI worker on your own Windows PC that, on a schedule you set once, picks a money-making routine, does the work, and drops finished ready-to-sell files where you can use them.

- **No account, no signup, no server of ours, no login.**
- **Telemetry off.** UniBot talks to your local Ollama, or to Groq/Gemini if you paste a free-tier key, and to nothing else.
- **Loopback only.** The dashboard binds to `127.0.0.1:4317` and refuses any other host.
- **Deleting the folder leaves nothing behind.** Database, artifacts and settings all live in `data/` and `.env` beside the app.

> **npm name:** the unscoped `unibot` name on npm is taken (v0.1.1) and a GitHub org called UniBot exists, so the package here is **`unibot-app`**.

---

## Run it

### From source (Node.js 24+)
```powershell
git clone https://github.com/agra-aarav15/unibot.git
cd unibot
npm install
npm start
```

Then fill the one setup screen:
- **Model source** — Ollama is detected automatically if it is installed and becomes the default. Otherwise pick the offline sample to try everything now, or paste one free-tier key from [Groq](https://console.groq.com/keys) or [Google Gemini](https://aistudio.google.com/apikey).
- **Model** — optional; leave blank for the provider's default (or the best installed Ollama model).
- **Niche** — type one, or leave it blank and UniBot picks a new niche each day.
- **Payout destination** — an optional note for your own reference. Skippable, editable later.

Close the console window to stop UniBot. Everything can be changed later from **Settings**; the chosen source and model are saved in `data/unibot.db`, and API keys only in `.env` beside the app.

### Build the Windows executable
```powershell
npm install
npm run build:sea
```
This produces `dist/unibot.exe` (a Node Single Executable Application — no Node install needed on the target PC), `dist/start.cmd`, and `dist/unibot-v0.1.0-win-x64.zip`.

### From the release zip (build it first)
There is no release zip to download from the repository — `unibot-v0.1.0-win-x64.zip` in `dist/` is built by `npm run build:sea` (see above). Once built, extract that zip anywhere, for example `C:\Users\you\UniBot`, and double-click **`start.cmd`**. The browser opens to `http://127.0.0.1:4317`.

---

## What one daily run does

1. **Research** — the model returns one buyer, one recurring problem, one product angle, a format (`pdf` or `zip`) and a price.
2. **Produce** — a written artifact:
   - `pdf` → a formatted multi-page guide with headings, wrapped body text and bullet lists.
   - `zip` → a template pack containing `README.md`, `guide.md`, `checklist.md`, `template.csv` and `outline.json`.
3. **List** — a storefront-ready listing: title, description, tags, price, plus explicit **Gumroad** fields and an **itch.io** fallback block.
4. **Write** — the artifact and listing land in `data/outbox/<YYYY-MM-DD>/`.
5. **Sales** — reads your leads from `data/leads.csv` (created as a blank template on first run) and drafts one first message plus three follow-ups per lead, with dates for a tracker. Nothing is sent for you.
6. **Finance** — computes fees, margin, break-even and a six-month forecast from visible assumptions, reads your invoice ledger in `data/invoices.csv` (also created as a template on first run), and totals what was actually invoiced and paid.

```
data/outbox/2026-12-18/
├── solo-consultants-playbook.pdf   ← upload this
├── listing.md                      ← paste this into Gumroad
├── listing.json                    ← manifest with listing, outreach and finance data
├── outreach.md                     ← one draft per lead, plus follow-ups
├── outreach.csv                    ← follow-up tracker (first touch + day 3/9/21)
├── pricing.csv                     ← price ladder, fees and margin
├── invoices.csv                    ← your ledger with computed gross, fees and net per row
├── totals.csv                      ← recorded totals by status (paid / pending / refunded)
├── forecast.csv                    ← six-month demand model, labelled as a forecast
└── finance.md                      ← the numbers explained in plain language
```

You list it under your own seller account. UniBot never logs in anywhere and never publishes or sends for you.

### Your two data files

Both live in `data/` beside the database, are plain CSV you can edit in Excel or a text editor, and are kept across runs (only the outbox folder for the day is rewritten):

- **`data/leads.csv`** — columns `id,name,email,handle,company,source,notes,status`. Each row becomes one personalized draft. Rows marked `do_not_contact`, `unsubscribed`, `bounced` or `opted_out` are skipped with a reason in the output; duplicates and incomplete rows are skipped too.
- **`data/invoices.csv`** — columns `invoice_id,date,product,units,unit_price_usd,platform_fee_usd,payment_fee_usd,refund_usd,status,notes`. Fee columns may be left blank to use the finance assumptions. Status can be `paid` (default), `pending`, `refunded` or `void`. Only `paid` rows are counted as money earned, and every total in `totals.csv` is a sum of these rows.

---

## How the loop stays reliable

- **SQLite job queue** (`node:sqlite`). A job is written before work starts, so a crash never loses a task.
- **Crash recovery.** Anything left `running` when the process died is put back in the queue at boot.
- **Retries.** A failing run retries up to three times, then is marked `failed` with the error on the dashboard.
- **One run per day.** Each day's job is keyed `daily-run:<YYYY-MM-DD>` with a UNIQUE constraint. Restarting never double-runs a day, and a laptop that was asleep at 09:00 catches up the first time it wakes.
- **Idempotent output.** Re-running today overwrites today's folder instead of stacking duplicate products.

---

## Idea → team

Type one idea into the box at the top of the dashboard and press **Build my team**. Six agents appear, each with its own task, status and output:

| Agent | Job | State in v0.1 |
| :--- | :--- | :--- |
| **Market Research** | Find the buyer, the pain and the angle | **Wired** — the real research step; its brief also seeds the build |
| **Coding** | Turn the brief into a working product | **Wired** — writes the PDF or ZIP artifact |
| **Marketing** | Write the storefront listing | **Wired** — Gumroad copy plus the itch.io fallback |
| **Sales** | First outreach and follow-up | **Wired** — reads `data/leads.csv`, drafts one message and follow-ups per lead; never sends |
| **Operations** | Queue, schedule, retries, crash recovery | **Wired** — reports the durable job queue |
| **Finance** | Price and track earnings | **Wired** — fees, margin, forecast, plus real totals from `data/invoices.csv` |

Click any card for its panel: the task, its live status, and its own output. Every panel says plainly whether the agent is wired to the engine or not yet.

The team runs on the same engine as the daily routine (`research → produce → listing → write`), and each stage is written to that agent's row while it happens, so the dashboard reflects the real step, not a fake progress bar.

---

## Dashboard

One page at `http://127.0.0.1:4317`:

- **idea box and the six-agent team** (see above)
- today's run and its status (including the error when one fails)
- the latest package: artifact name, format, price, and the listing text
- past runs, newest first
- **Run now**, plus settings for niche, schedule hour, payout note and model source

---

## Providers

All four sit behind one interface (`src/providers/types.js`): `isConfigured()`, `probe()`, `complete({system, prompt})`.

| Source | Needs | Notes |
| :--- | :--- | :--- |
| `ollama` | Ollama running locally | Preferred: free, private, offline. Picks a small installed model first. |
| `groq` | `GROQ_API_KEY` in `.env` | Free-tier OpenAI-compatible endpoint. |
| `gemini` | `GEMINI_API_KEY` in `.env` | Free-tier `generateContent` endpoint. |
| `stub` | nothing | Deterministic offline sample for a first look, tests and `--provider stub`. Its output is labelled as sample content, not a real model run. |

Keys are written only to `.env` beside the app (never to SQLite, never to the browser).

---

## Commands

| Command | Purpose |
| :--- | :--- |
| `npm start` | Server + scheduler on `127.0.0.1:4317` |
| `npm run run:once` | Run the routine once, print the output path, exit |
| `node src/main.js --run-once --provider stub` | Same, offline, deterministic |
| `npm test` | 97 tests: store, job loop, scheduler, providers, PDF/ZIP writers, routine, team, HTTP guards, sales leads, finance invoices/totals |
| `npm run build:sea` | Build `dist/unibot.exe` + release zip |

Flags: `--provider NAME`, `--port N`, `--no-browser`, `--version`, `--help`.

---

## Layout

```
unibot/
├── start.cmd            double-click entry point
├── src/
│   ├── main.js          wiring: config, store, loop, scheduler, server
│   ├── config.js        .env parsing/writing, paths, safe defaults
│   ├── store/           SQLite schema, jobs, runs, settings
│   ├── core/            durable job loop, calendar-day scheduler
│   ├── providers/       interface + ollama, groq, gemini, stub
│   ├── routines/        research -> produce -> listing, then sales and finance
│   ├── sales/           leads.csv intake, per-lead outreach drafts and tracker
│   ├── finance/         pricing, forecast, invoices.csv ledger and totals
│   ├── data/            small dependency-free CSV parser/writer
│   ├── artifacts/       dependency-free PDF and ZIP writers
│   └── web/             loopback HTTP server + single dashboard page
├── scripts/build-sea.js
└── test/                node:test suite
```

Zero runtime npm dependencies — Node 24 built-ins only (`node:http`, `node:sqlite`, `node:zlib`, `node:crypto`, `node:test`). `esbuild` and `postject` are dev-only, used to build the executable.

---

## Limitations in v0.1

- Windows-first packaging. The source runs anywhere Node 24 runs; the SEA build is Windows.
- The marketplaces are not automated: UniBot writes the package and the listing, you upload it. That is by design — no shared accounts, no stored seller credentials.
- `node:sqlite` is still marked experimental in Node and prints a warning at boot. Harmless.

---

## License

MIT — Copyright (c) 2026 Aarav Agrawal. See [LICENSE](LICENSE).