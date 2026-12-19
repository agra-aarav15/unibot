# UniBot v0.1

A folder you download and double-click. It runs a small AI worker on your own Windows PC that, on a schedule you set once, picks a money-making routine, does the work, and drops finished ready-to-sell files where you can use them.

- **No account, no signup, no server of ours, no login.**
- **Telemetry off.** UniBot talks to your local Ollama, or to Groq/Gemini if you paste a free-tier key, and to nothing else.
- **Loopback only.** The dashboard binds to `127.0.0.1:4317` and refuses any other host.
- **Deleting the folder leaves nothing behind.** Database, artifacts and settings all live in `data/` and `.env` beside the app.

> **npm name:** the unscoped `unibot` name on npm is taken (v0.1.1) and a GitHub org called UniBot exists, so the package here is **`unibot-app`**.

---

## Run it

### From the release zip
1. Extract `unibot-v0.1.0-win-x64.zip` anywhere, for example `C:\Users\you\UniBot`.
2. Double-click **`start.cmd`**. The browser opens to `http://127.0.0.1:4317`.
3. Fill the one setup screen:
   - **Model source** — Ollama is detected automatically if it is installed. Otherwise paste one free-tier key from [Groq](https://console.groq.com/keys) or [Google Gemini](https://aistudio.google.com/apikey).
   - **Niche** — type one, or leave it blank and UniBot picks a new niche each day.
   - **Payout destination** — an optional note for your own reference. Skippable, editable later.
4. Close the console window to stop UniBot.

### From source (Node.js 24+)
```powershell
git clone https://github.com/agra-aarav15/unibot.git
cd unibot
npm install
npm start
```

### Build the Windows executable
```powershell
npm install
npm run build:sea
```
This produces `dist/unibot.exe` (a Node Single Executable Application — no Node install needed on the target PC), `dist/start.cmd`, and `dist/unibot-v0.1.0-win-x64.zip`.

---

## What one daily run does

1. **Research** — the model returns one buyer, one recurring problem, one product angle, a format (`pdf` or `zip`) and a price.
2. **Produce** — a written artifact:
   - `pdf` → a formatted multi-page guide with headings, wrapped body text and bullet lists.
   - `zip` → a template pack containing `README.md`, `guide.md`, `checklist.md`, `template.csv` and `outline.json`.
3. **List** — a storefront-ready listing: title, description, tags, price, plus explicit **Gumroad** fields and an **itch.io** fallback block.
4. **Write** — everything lands in `data/outbox/<YYYY-MM-DD>/`:

```
data/outbox/2026-12-18/
├── solo-consultants-playbook.pdf   ← upload this
├── listing.md                      ← paste this into Gumroad
└── listing.json                    ← same data, machine-readable
```

You list it under your own seller account. UniBot never logs in anywhere and never publishes for you.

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
| **Sales** | First outreach and follow-up | Not wired — dashboard and task only |
| **Operations** | Queue, schedule, retries, crash recovery | **Wired** — reports the durable job queue |
| **Finance** | Price and track earnings | Not wired — no seller account is connected |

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

All three sit behind one interface (`src/providers/types.js`): `isConfigured()`, `probe()`, `complete({system, prompt})`.

| Source | Needs | Notes |
| :--- | :--- | :--- |
| `ollama` | Ollama running locally | Preferred: free, private, offline. Picks a small installed model first. |
| `groq` | `GROQ_API_KEY` in `.env` | Free-tier OpenAI-compatible endpoint. |
| `gemini` | `GEMINI_API_KEY` in `.env` | Free-tier `generateContent` endpoint. |
| `stub` | nothing | Deterministic offline output for tests and `--run-once --provider stub`. Never used for a real scheduled run. |

Keys are written only to `.env` beside the app (never to SQLite, never to the browser).

---

## Commands

| Command | Purpose |
| :--- | :--- |
| `npm start` | Server + scheduler on `127.0.0.1:4317` |
| `npm run run:once` | Run the routine once, print the output path, exit |
| `node src/main.js --run-once --provider stub` | Same, offline, deterministic |
| `npm test` | 68 tests: store, job loop, scheduler, providers, PDF/ZIP writers, routine, team, HTTP guards |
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
│   ├── routines/        research -> produce -> listing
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