<div align="center">

# Monarch

**Your brand. Your numbers. Verified before you send.**

محرك مستندات أعمال مقفول على هوية الشركة — من نص أو صوت أو ملف متطلبات إلى عرض سعر
مضبوط الحساب ومراجَع، ثم إلى سلايدات وشيتات وفواتير.

[![tests](https://img.shields.io/badge/tests-499%20passing-10B981)](#testing)
[![types](https://img.shields.io/badge/TypeScript-strict-3178C6)](#project-conventions)
[![runtime](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020)](#deployment)

</div>

---

## The problem

Small companies send quotes, invoices and work documents every week. The same
failures repeat:

- The document looks unprofessional, or the brand changes on every send.
- Arithmetic, tax, or the client's name is wrong.
- A price drifts from the price list — or from a quote the same client already
  received — and nobody notices.
- A line item from the requirements file was forgotten.
- General-purpose AI tools write prose, but guarantee neither the brand, nor the
  numbers, nor a review.

**Monarch targets that gap:** a document engine locked to the company's identity
and memory, where the **audit before sending is the product**. You are buying
assurance, not text generation.

## The idea in one sentence

> The AI extracts the **structure only (JSON)**. Code computes the numbers,
> runs the review, and renders the file in the company template.

This is the whole architecture. A model is a good parser and a poor accountant,
so Monarch never lets one touch a total.

## How a document is made

```
 text · transcribed voice note · requirements file
                     │
                     ▼
   packages/engine/src/extract.ts
   ── Workers AI / Gemini / Groq tool use, or a rule-based fallback
                     │        returns JSON only — no arithmetic
                     ▼
            Quote JSON  (single source of truth)
                     │
     ┌───────────────┼───────────────┐
     ▼               ▼               ▼
  calc.ts         audit.ts        brand.ts
  Decimal math    code-level      website → brand kit
                  rules
     │               │               │
     └───────────────┼───────────────┘
                     ▼
            render_docx / render_pdf / render_pptx
            render_xlsx / render_html  ← brand kit + RTL
                     │
                     ▼
          DOCX / PDF / PPTX / XLSX / HTML
          PDF is laid out by the browser print engine
          (render_html_doc → render_pdf_browser), with a
          pdf-lib fallback; a print-locked HTML route gives
          Save-as-PDF in any browser.
```

Every money value is a **decimal string**, never a float. `calc` is the only
place that multiplies anything, and `audit` is the only place that decides a
verdict.

## What makes it different

| | Generic AI writing tools | Monarch |
|---|---|---|
| Brand | Re-explained every time | Locked kit: logo, colours, fonts, company data |
| Numbers | Model does the maths | `Decimal` in code, deterministic |
| Price drift | Invisible | Checked against the price list **and** the client's history |
| Requirements file | Hopefully covered | Every requirement is matched to a line, or flagged |
| Before sending | Nothing | A verdict: `ok` · `review` · `blocked` |
| Output | Prose | DOCX, PDF, PPTX, XLSX, HTML — same numbers in all |

## The audit is the product

The verdict is computed by code from rule levels — never by a model. It is
returned as `blocked` / `review` / `ok`, and it gates sending.

**`error` — blocks sending**

| Code | Meaning |
|---|---|
| `CLIENT_MISSING` | No client name |
| `NO_ITEMS` | The document has no line items |
| `BAD_DATE` | The date is unparseable |
| `BAD_QTY` | Quantity ≤ 0 |
| `NEG_PRICE` | Negative unit price |
| `TOTAL_MISMATCH` | Declared total ≠ computed total |
| `DUE_DATE_MISSING` | An invoice with no due date |
| `PAID_EXCEEDS_TOTAL` | Amount paid exceeds the total |

**`warn` — needs a human look**

| Code | Meaning |
|---|---|
| `PRICE_MISMATCH` | Price differs from the price list |
| `DIFF_FROM_HISTORY` | Price differs from this client's earlier quote |
| `HIGH_DISCOUNT` | Discount above the threshold |
| `DUPLICATE` | A repeated line item |
| `ZERO_PRICE` | Zero price |
| `REQ_NOT_COVERED` | A requirement matched no line item |
| `TAX_DIFFERS` | Tax rate differs from the default |
| `NO_PAYMENT_TERMS` | Payment terms missing |
| `NO_VALIDITY` | Validity period missing |

**`info` — worth knowing**

| Code | Meaning |
|---|---|
| `NOT_IN_PRICELIST` | A line that is not in the price list |

Sending is asymmetric on purpose: `ok` passes, `review` needs an explicit
`acknowledge`, and `blocked` is never releasable. A wrong total cannot be waved
through.

## Features

- **One conversational AI employee** — the main app *is* the agent. It extracts,
  asks when a detail is missing, computes, audits, renders, and proposes a send
  that a human confirms.
- **Brand-locked output** — a brand kit (logo, colours, fonts, company details,
  tax id) is captured once — including by scraping the company's own website —
  and applied to every document.
- **Company memory** — price lists, clients and past quotes feed the audit, so a
  new document is built from what already exists, not from the model's
  imagination.
- **Gated writes** — `doc.send` and `doc.delete` are never executed inside a
  turn. They become a pending action the owner approves, and the approval card
  is rendered from the validated arguments, never from model prose.
- **Multi-channel intake** — typed text, transcribed voice notes, requirements
  files, signed webhooks, WhatsApp, a `wa.me` link, and a Telegram bot. A
  messaging thread is a conversation: reply «نعم» to approve a gated send.
- **MCP server** — the engine is exposed to external agents as tools.
- **Multi-tenant with row-level security** — every tenant query runs as a
  non-bypassing role scoped to the org, and an unscoped transaction sees zero
  rows (fail-closed).
- **Plans & billing** — Free / Pro / Agency, document quotas, InstaPay-only
  payment requests, and redeem codes.
- **Arabic-first, RTL** — bilingual extraction and shaping, with Arabic
  rendering in PDF.

## Architecture

Monarch is a TypeScript monorepo. The API is a Cloudflare Worker; the web app is
a separate Pages deployment reached cross-origin with a bearer token.

```
qoutes/
├── apps/
│   ├── api/                 # Cloudflare Worker — the REST API + MCP server
│   │   ├── src/
│   │   │   ├── index.ts     # routes
│   │   │   ├── agent/       # the conversational employee
│   │   │   │   ├── tools.ts     # tool registry + dispatch
│   │   │   │   ├── service.ts   # turn + confirm state machine
│   │   │   │   ├── channel.ts   # the channel door (a thread is a conversation)
│   │   │   │   ├── deps.ts      # one turn-deps builder for both doors
│   │   │   │   └── store.ts     # conversation persistence + lock
│   │   │   ├── admin.ts     # platform-owner routes
│   │   │   ├── channels.ts  # webhook / WhatsApp / Telegram channels
│   │   │   ├── telegram.ts  # Telegram Bot API: update parsing + send
│   │   │   ├── mcp.ts       # MCP server
│   │   │   ├── db.ts        # db() scoped · adminDb() unscoped
│   │   │   └── services.ts  # the shared extract→calc→audit→render pipeline
│   │   └── scripts/migrate.mjs
│   └── web/                 # React + Vite + Tailwind (Pages)
├── packages/
│   ├── engine/              # the deterministic core
│   │   └── src/
│   │       ├── extract.ts       # text → JSON spec
│   │       ├── normalize.ts     # tolerant model output → canonical spec
│   │       ├── calc.ts          # Decimal arithmetic
│   │       ├── audit.ts         # the rule engine
│   │       ├── brand.ts         # website → brand kit (SSRF-hardened)
│   │       ├── render_*.ts      # docx · pdf · pptx · xlsx · html
│   │       ├── render_html_doc.ts    # A4/RTL HTML — the PDF layout source
│   │       ├── render_pdf_browser.ts # browser print engine → PDF (pdf-lib fallback)
│   │       ├── design.ts        # the deck design director
│   │       ├── agent_loop.ts    # the pure turn loop
│   │       └── agent_provider.ts # Workers AI · Gemini · Groq · text-protocol
│   └── schema/              # zod schemas + types, shared by all
└── migrations/              # 0001 … 0015, additive and idempotent
```

The rule that keeps the codebase honest: **the agent talks, the engine
guarantees.** The agent decides *what* to do; `calc`, `audit` and the renderers
decide *what is true*.

**Workers AI is the primary model, and it costs nothing.** The `AI` binding in
`wrangler.toml` needs no API key and bills the account's free daily neuron
allowance (10,000/day), so the whole engine runs at zero cost with no key at all.
`@cf/qwen/qwen3-30b-a3b-fp8` is the cheapest model that still does native
function calling — a whole turn costs a few neurons. `GEMINI_API_KEY` and
`GROQ_API_KEY` are optional fallbacks behind it, used only if the binding is
absent or a call fails.

**The agent runs on a lean tool catalogue.** The provider bills for the whole
catalogue on *every* step, and a turn is several steps — so the catalogue, not
the transcript, dominates the request. The first step offers the nine common
tools plus `list_tools`; the remaining tools are revealed on demand once
`list_tools` runs. That keeps a whole turn cheap, and on a metered provider under
the free-tier per-minute token budget, without removing any capability.

## Getting started

**Prerequisites:** Node.js 20+ and a Postgres database (Neon works well).

```bash
npm install

# Point the API at a database and give it a session secret.
cat > apps/api/.dev.vars <<'EOF'
NEON_DATABASE_URL="postgresql://…"
SESSION_SECRET="a-long-random-string"
# Optional. The Workers AI binding is the primary model and needs no key;
# these are fallbacks, and the rule-based extractor runs if none is set.
GEMINI_API_KEY="…"
GROQ_API_KEY="…"
EOF

# Apply the schema.
cd apps/api && node scripts/migrate.mjs --all && cd ../..

# Run the API and the web app.
npm run dev:api      # http://localhost:8787
npm run dev:web      # http://localhost:5173
```

## Scripts

| Command | What it does |
|---|---|
| `npm test` | Run the whole Vitest suite |
| `npm run test:watch` | Watch mode |
| `npm run typecheck` | `tsc -b --force` plus the web app |
| `npm run dev:api` | Run the Worker locally |
| `npm run dev:web` | Run the web app locally |
| `npm run deploy` | Migrate → deploy Worker → build + publish web (see below) |

## Testing

```bash
npm test
```

**499 tests across 53 files.** They cover the parts where a mistake is
expensive: decimal arithmetic, every audit rule, tolerant normalisation of model
output, Arabic shaping and bidi, all five renderers, the HTML→PDF export engine,
the agent loop's gating and sessions, the scraper's SSRF guards, and the send
gate's asymmetry.

## Deployment

The API and the web app are deployed separately, but `npm run deploy` does the
whole chain in order, so a migration can never ship without its Worker:

```bash
npm run deploy                    # migrate → Worker → web build → Pages
npm run deploy -- --skip-migrate  # schema already applied
npm run deploy -- --only web      # just rebuild + publish the web app
```

It reads `NEON_DATABASE_URL` from the repo-root `.dev.vars` (the same file
`wrangler deploy` reads) and bakes `VITE_API_URL` into the web bundle. The
individual steps, if you need them by hand:

```bash
# API Worker
cd apps/api && node scripts/migrate.mjs --all && npx wrangler deploy

# Web app → Cloudflare Pages
VITE_API_URL="https://monarch-api.example.workers.dev" npm run build -w @monarch/web
npx wrangler pages deploy apps/web/dist --project-name monarchapp --branch main
```

`migrate.mjs` records applied files in `schema_migrations`, so `--all` is safe to
run again: applied files are skipped, and a database that predates the ledger is
baselined on first run.

Worker secrets: `NEON_DATABASE_URL`, `SESSION_SECRET`, `GEMINI_API_KEY`,
`GROQ_API_KEY`, and optionally `FCM_SERVER_KEY` for push. Non-secret
configuration lives in `apps/api/wrangler.toml` — `DEFAULT_TAX_RATE` and the
`APP_ORIGIN` CORS allow-list.

> **Migrations and RLS ship together.** Applying a migration alone changes
> nothing at runtime: the Worker must also be deployed, because the owner role
> bypasses row-level security. Confirm both — `pg_class.relrowsecurity` on the
> database *and* `set local role monarch_app` in the deployed bundle.

## Configuration

| Variable | Where | Purpose |
|---|---|---|
| `NEON_DATABASE_URL` | Worker secret | Postgres connection string |
| `SESSION_SECRET` | Worker secret | Signs session material |
| `AI` | `wrangler.toml` binding | Primary agent + extraction model; bills free neurons, no key |
| `WORKERS_AI_MODEL` | `wrangler.toml` | Workers AI model (default `@cf/qwen/qwen3-30b-a3b-fp8`) |
| `GEMINI_API_KEY` | Worker secret, optional | Fallback agent + extraction provider |
| `GROQ_API_KEY` | Worker secret, optional | Fallback provider and Whisper transcription |
| `FCM_SERVER_KEY` | Worker secret, optional | Push notifications |
| `DEFAULT_TAX_RATE` | `wrangler.toml` | Default tax rate used by the audit |
| `APP_ORIGIN` | `wrangler.toml` | CORS allow-list for browser callers |

## Project conventions

- **Money is decimal strings.** Never floats, in the spec, the computed result,
  or a renderer.
- **The verdict is derived, never asserted.** Only `audit` produces a verdict.
- **Tenant queries use `db(env, orgId)`.** `adminDb()` is for platform routes
  only.
- **Gated actions stay gated.** The approval card is built from validated
  arguments, not from model text.
- **Migrations are additive and idempotent**, and any new tenant table guards
  its RLS policy so it applies cleanly where RLS is absent.

## Status

Working end to end in production, at zero running cost:

- **Documents** — text / voice / requirements-file intake → extract → `calc` →
  `audit` → DOCX · PDF · PPTX · XLSX · HTML, plus a print-locked HTML route for
  Save-as-PDF. PDFs are laid out by the Cloudflare browser print engine, with a
  pdf-lib fallback.
- **The agent** — a multi-session console with background turns (a turn finishes
  even if the tab closes), gated `doc.send` / `doc.delete`, and a lean,
  progressively-revealed tool catalogue.
- **Channels** — signed webhooks, WhatsApp / `wa.me`, Telegram, and an MCP
  server (channel-key **or OAuth 2.1** gated — clients discover the
  authorization server, register themselves, and get a token after a consent
  page, so no key has to be pasted).
- **Tenancy & billing** — row-level security in production, Free / Pro / Agency
  plans, InstaPay payment requests, and redeem codes.

The near-term backlog is broader MCP and channel integration.

## License

Proprietary. All rights reserved.

---

Built by [Egytronic](https://egytronic.pages.dev/) — Youssef Khamis Ibrahim
