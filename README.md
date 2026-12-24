# UniBot

UniBot is your own private AI team. Type one idea. Six agents share it: research, coding, marketing, sales, operations and finance. Each agent has its own dashboard. You also get a local chat, a daily product routine and a settings page.

- **No login. No account.** Open it on your own PC.
- **Free and self-hosted.** It talks only to Ollama on this PC, or to a model source you pick with your own key.
- **Private by default.** It binds to `127.0.0.1:4317` and refuses other hosts.
- **Easy to remove.** Data, chat history and settings live in `data/` and `.env` beside the app. Delete the folder and nothing is left.

Made by Aarav Agrawal.
- GitHub: https://github.com/agra-aarav15
- Website: https://aarav.runs-on.dev

---

## Run it

### From source (Node.js 24 or newer)

```powershell
git clone https://github.com/agra-aarav15/unibot.git
cd unibot
npm install
npm start
```

Open http://127.0.0.1:4317 in a browser. On first run, pick a model source:

- **Ollama on this PC** — free and local. UniBot uses it if it finds it running.
- **Groq or Gemini** — paste one free API key. The key is saved only in `.env` beside the app.
- **Offline sample** — no key and no download. Good for a first look and for tests. Its replies and files are sample content, not real model output.

Close the console window to stop UniBot.

### Build the Windows exe

```powershell
npm install
npm run build:sea
```

This makes `dist/unibot.exe`, `dist/start.cmd` and `dist/unibot-v0.1.0-win-x64.zip`. Extract the zip anywhere, then double-click `start.cmd`. The browser opens at http://127.0.0.1:4317.

---

## The screens

Everything works from the top bar on desktop and the bottom bar on a phone.

| Screen | What it does |
| :--- | :--- |
| **Chat** | Talk to UniBot. Messages are saved in SQLite, so reload keeps them. Clear chat removes them. |
| **Agents** | Type one idea and press **Build my team**. Six agent cards show live status. Each card opens that agent's own dashboard. |
| **Agent dashboard** | One page for each agent: task, shared idea, status, output and a download link when there is a file. |
| **Runs** | Today's run, the latest package with its file and listing, past runs, and **Run now**. |
| **Settings** | Model source, model name, daily run hour, niche, payout note, key saved status, and links to the author. |

### The six agents

| Agent | Job | What it produces |
| :--- | :--- | :--- |
| **Market Research** | Finds the buyer, the pain and the angle | A short brief: niche, buyer, pain point, angle, format, price and outline |
| **Coding** | Turns the brief into a product | A PDF guide or ZIP template pack in the outbox |
| **Marketing** | Writes the storefront listing | Title, description, tags, price, plus listing fields for marketplaces |
| **Sales** | Starts the first conversations | An outreach plan, target customer types with a short pitch each, three follow-ups, and one message per lead from `data/leads.csv`. Paste leads on its dashboard. It never scrapes contacts and never sends anything. |
| **Operations** | Keeps the daily run on schedule | Queue size, run count, last run time and schedule hour |
| **Finance** | Prices the product and tracks money | Price, unit cost, break-even, a 12-month cash table with one chart, editable numbers on its dashboard, six-month forecast, plus totals from `data/invoices.csv` |

All six run on one engine: research, produce, listing, then write. Each step writes straight to that agent's row, so the dashboards show real progress. A failed step shows the real error.

### Chat

Chat uses the model source from Settings. The model picker in the Chat header (the button with the source name) changes the source and model for chat without leaving the screen.

- With **Ollama** or an API key, replies come from that model.
- With the **offline sample**, UniBot says plainly that the reply is prewritten.
- On the first run, you are asked to finish setup before chat opens.

Chat history is stored on this PC only. The last messages are passed as context to the model.

---

## Daily routine

At the set hour (09:00 by default), UniBot runs once and writes a folder in `data/outbox/<date>/`:

1. **Research** — picks one buyer, one problem, one product angle, a format and a price.
2. **Produce** — writes the product:
   - `pdf`: a multi-page guide with headings, wrapped text and lists.
   - `zip`: a template pack with `README.md`, `guide.md`, `checklist.md`, `template.csv` and `outline.json`.
3. **List** — writes storefront copy: title, description, tags, price, and marketplace fields.
4. **Write** — saves the files.
5. **Sales** — reads `data/leads.csv` and drafts one message and three follow-ups per lead. Nothing is sent for you.
6. **Finance** — reads `data/invoices.csv`, works out totals, fees, margin, break-even and a six-month forecast.

```
data/outbox/2026-12-21/
├── freelance-bookkeeping-playbook.pdf
├── listing.md
├── listing.json
├── outreach.md
├── outreach.csv
├── pricing.csv
├── invoices.csv
├── totals.csv
├── forecast.csv
└── finance.md
```

You upload the files and send the messages yourself. UniBot never logs in to a seller account.

### Your two data files

Both are plain CSV files in `data/`. Edit them in Excel or a text editor.

- **`data/leads.csv`** — columns: `id,name,email,handle,company,source,notes,status`. Rows marked `do_not_contact`, `unsubscribed`, `bounced` or `opted_out` are skipped with a reason. So are duplicate or incomplete rows.
- **`data/invoices.csv`** — columns: `invoice_id,date,product,units,unit_price_usd,platform_fee_usd,payment_fee_usd,refund_usd,status,notes`. Fee columns can be blank to use the finance defaults. Status can be `paid`, `pending`, `refunded` or `void`. Only `paid` rows count as earned money.

---

## How it stays reliable

- **Durable queue.** Jobs live in SQLite. A job is saved before work starts.
- **Crash recovery.** Jobs left running at shutdown go back in the queue at boot.
- **Retries.** A failed run retries up to three times, then shows as failed with the error.
- **One run per day.** Each day's job is keyed by date, so a restart never runs a day twice. A laptop that was asleep at 09:00 catches up when it wakes.
- **Safe re-runs.** Pressing **Run now** rewrites today's folder instead of making duplicates.

---

## Model sources

All providers use one small interface: `isConfigured()`, `probe()`, `complete({ system, prompt })`.

| Source | Needs | Notes |
| :--- | :--- | :--- |
| `ollama` | Ollama running on this PC | Preferred. Free, private, offline. |
| `groq` | `GROQ_API_KEY` in `.env` | Free-tier API. |
| `gemini` | `GEMINI_API_KEY` in `.env` | Free-tier API. |
| `stub` | Nothing | Offline sample for tests and first look. Output is marked as sample content. |

Keys are written only to `.env` beside the app. They never go into SQLite or the browser.

---

## Commands

| Command | Purpose |
| :--- | :--- |
| `npm start` | Start the app on `127.0.0.1:4317` |
| `npm run run:once` | Run the daily routine once, print the output path, exit |
| `node src/main.js --run-once --provider stub` | Same, offline and deterministic |
| `node src/main.js --team "IDEA"` | Run all six agents for one idea and print the result |
| `npm test` | Run the test suite |
| `npm run build:sea` | Build `dist/unibot.exe` and the release zip |

Flags: `--provider NAME`, `--port N`, `--no-browser`, `--version`, `--help`.

---

## Folder layout

```
unibot/
├── start.cmd            double-click entry point
├── src/
│   ├── main.js          wiring: config, store, loop, scheduler, server
│   ├── config.js        .env reading and writing, paths, defaults
│   ├── store/           SQLite tables: settings, jobs, runs, chat messages
│   ├── core/            job loop and daily scheduler
│   ├── chat/            local chat reply helper
│   ├── providers/       ollama, groq, gemini, offline sample
│   ├── routines/        research -> produce -> listing, then sales and finance
│   ├── sales/           leads.csv drafts and tracker
│   ├── finance/         pricing, forecast, invoices.csv totals
│   ├── data/            small CSV reader and writer
│   ├── artifacts/       PDF and ZIP writers
│   ├── team/            the six-agent roster and team run
│   └── web/             local HTTP server and the dashboard page
├── scripts/build-sea.js
└── test/                node:test suite
```

It has zero runtime npm dependencies. It uses Node 24 built-ins only: `node:http`, `node:sqlite`, `node:zlib`, `node:crypto` and `node:test`. `esbuild` and `postject` are dev-only tools for the exe build.

---

## Limits

- The exe build is for Windows. The source runs anywhere Node 24 runs.
- Marketplaces are not automated. UniBot writes the files and the listing; you upload them.
- `node:sqlite` is still marked experimental in Node and prints a warning at boot. It is harmless.
- The offline sample does not call a real model. It gives fixed sample output.

---

## License

MIT. Copyright (c) 2026 Aarav Agrawal. See [LICENSE](LICENSE).
