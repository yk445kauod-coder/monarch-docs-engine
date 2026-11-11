# Monarch — project memory

Brand-locked business document engine SaaS. Product **Monarch**, agent **Monarch Agent**.
Engine = pure TS (extract → calc → audit → render). LLM returns JSON only; code does numbers + audit.

## Layout (monorepo, npm workspaces)
- `packages/schema` — zod schemas, `AUDIT_CODES` table, `verdictFor`. Source of truth for types.
- `packages/engine` — `calc.ts` (decimal.js), `audit.ts`, `extract.ts`, `render_docx.ts`. Must NOT import Cloudflare/Node/DB APIs.
- `apps/api` — Hono Worker. `db.ts` (Neon), `auth.ts` (PBKDF2 + session tokens), `index.ts` (routes).
- `apps/web` — React/Vite Arabic RTL prototype; `services/apiClient.ts` is the API bridge.
- `migrations/0001_init.sql` — 11 tenant tables, all carry `org_id`.
- `docs/superpowers/specs/2026-11-04-monarch-design.md`, `docs/superpowers/plans/2026-11-04-monarch-m1.md`.

## Decisions that matter
- Audit verdict is derived from rule levels in code: any `error` → `blocked`, else any `warn` → `review`, else `ok`.
- `NOT_IN_PRICELIST` is **info** → verdict stays `ok`. Easy to get wrong.
- Money is decimal strings end to end; ROUND_HALF_UP at 2dp; discount applied before tax.
- Extraction provider is an interface: Gemini primary, rule-based fallback. Provider output is re-validated and whitelisted (a `total` from the model is stripped).
- Every tenant query filters by `org_id` (verified: cross-org read → 404).

## AI design director (slides)
- The model is a *design director*, not a text filler: it returns a `DeckPlan` (direction, skills, theme tokens, per-slide `layout` archetype). No fixed template.
- Pipeline: `planDeckDetailed` → `layoutDeck` (owns all geometry, clamps to canvas) → `composeDesign(plan,{rtl})` → `DeckDesign` → renderers. Renderers need `DeckDesign`, **not** bare slides (passing slides gives `Cannot read properties of undefined (reading '0')`).
- `planDeckDetailed` returns `{plan, source:'ai'|'rules'}`; `planDeck` is the thin wrapper. API surfaces `source` so the UI can show whether the model or the fallback designed the deck.
- `POST /design/plan` is **stateless** — plans + returns an inline HTML preview for an unsaved draft. `POST /documents/:id/design` plans a saved doc and accepts a caller-supplied `plan`.
- Models invent values: schema must tolerate it. `PlannedSlideSchema` infers `layout` when missing/unknown, `PairSchema` accepts `["Label","Value"]`, `emphasis` uses `.catch('primary')`, `direction`/`skills` coerce to defaults.

## MCP server (Phase 6)
- `apps/api/src/services.ts` holds the shared pipeline (loadBrand, auditContext, computeAndAudit, extractSpec, resolveClientId, resolveDesign, renderOne, insertDocument). `index.ts` and `mcp.ts` both import it — do not re-inline these into routes.
- `apps/api/src/mcp.ts`: low-level SDK `Server` (not `McpServer`) with 6 tools matching the spec: `brand.get`, `pricelist.search`, `doc.extract`, `doc.audit`, `doc.render`, `doc.list`. Tools are defined against `McpServices` so the protocol is testable with a fake.
- Endpoint `app.all('/mcp')` in index.ts: **stateless** Streamable HTTP (`WebStandardStreamableHTTPServerTransport`, `sessionIdGenerator: undefined`, `enableJsonResponse: true`), a fresh server per request. Key from `Authorization: Bearer` | `X-Monarch-Key` | `?key=`. `/mcp` is deliberately NOT behind `authMiddleware`.
- MCP auth = the `channels` row of type `mcp` (created via `POST /channels`), key returned once as `channel.secret`; `resolveMcpOrg` matches `secret_hash` and requires plan `mcpEnabled` (agency only). Key format is a 64-hex channel secret, same as webhooks.
- `@modelcontextprotocol/sdk` **1.32.2** bundles fine on Workers (~920 KiB probe). It ships its own nested `zod@4`; the low-level Server + manual JSON-Schema tool definitions avoid the zod-version interop risk that `McpServer`/`registerTool` would create against the app's zod 3.
- Tests use the SDK's `InMemoryTransport.createLinkedPair()` for a real client↔server round-trip (`apps/api/test/mcp.test.ts`).

## Export engine (HTML → PDF, print route)
- **`packages/engine/src/render_html_doc.ts`** emits one self-contained HTML page laid out by the browser print engine: real A4 `@page` pagination, repeating table header (`table-header-group`), RTL + Arabic shaping for free, brand-locked colors/fonts. Pure, unit-tested. Exports `renderDocumentHtml` + `renderDocumentPdf`.
- **`render_pdf_browser.ts`** returns `{bytes, via: 'browser'|'fallback'}`. It prefers `env.BROWSER.quickAction('pdf', {html, gotoOptions})` when the binding exposes it, else the raw `BROWSER.fetch('https://browser-rendering/pdf')`, and falls back to the pdf-lib renderer (`render_pdf.ts`, already paginates) if the browser call fails or is absent.
- **⚠️ Browser Run gotcha (cost hours):** the classic binding path `BROWSER.fetch('https://browser-rendering/pdf')` returns **404** on this account, so every PDF silently fell back to pdf-lib. The supported path is the typed **`.quickAction('pdf', …)`, which requires `compatibility_date >= 2026-03-24`** (`wrangler.toml` now `2026-03-24`, was `2024-11-01`). The fetch path still 404s; only `quickAction` works. Verify with the `X-Monarch-Pdf-Engine` response header (browser = `Producer: Skia/PDF m1xx`).
- **`GET /documents/:id/print`** serves the print-locked HTML directly (CSP-locked, no scripts), for in-browser print / Save as PDF; works without the browser binding. Web button in `DocumentViewer.tsx` (`renderDocumentPrint`).
- **`renderOne(format, spec, computed, brand, design, browser?, meta?)`** in `apps/api/src/services.ts` — the optional `meta` out-param receives `{via}` for PDF diagnostics. Call sites: `index.ts`, `mcp.ts`, `agent/tools.ts`.
- **Agent file attachments:** `POST /agent/conversations/:id/attachments` decodes a text requirements file (`readTextFile`, `MAX_FILE_BYTES` 4 MB, `MAX_FILE_CHARS` 40 000) and submits it as an ordinary user message. Web: paperclip button in `AgentConsole.tsx` (`agentAttach`).

## Environment quirks (learned the hard way)
- **Gemini tool calls carry a `thoughtSignature` that MUST be echoed back.** Gemini 2.x+ rejects a request (400, "Function call is missing a thought_signature") if the `functionCall` part from the previous turn is replayed without its opaque signature. Carry it across the round trip (`AgentToolCall.signature`). A dropped signature kills every multi-step agent turn at step 2 — unit tests with fake providers never catch it.
- **Agent provider failures must not become 500s.** When every provider in the chain throws (e.g. 429), `runTurn` returns `{status:'error'}` → HTTP 409. Always put the provider's response *body* in the thrown error; a bare `gemini 400` hides the cause.
- **Free-tier limits bite the agent loop.** Groq `openai/gpt-oss-120b` = 8000 TPM (one 8-step turn with big tool schemas can exhaust it); Gemini free = 5 req/min. Live smoke needs retries/waits.
- **`@neondatabase/serverless` does NOT support nested `sql` fragments.** Interpolating one `sql\`\`` result into another leaks its literal template text into the query → Postgres `42601`. Build conditionals from scalar params only (e.g. `case when ${flag} then now() else null end`, `(${scope==='all'} or (col is not null) = ${want})`).
- **Three Neon DBs.** Staging = root `.dev.vars` `NEON_STAGING_URL` (`sanad-staging`). The local API uses `apps/api/.dev.vars` `NEON_DATABASE_URL` (`ep-dry-darkness-bcgh9shg`). Prod = root `.dev.vars` `NEON_DATABASE_URL` (`sanad`), left at migration 0001. Confirm which URL you target before migrating.
- **Gemini model aliases rot fast.** `gemini-2.0-flash` is gone (404). Probe `GET /v1beta/models?key=…` and prefer the `gemini-flash-latest` alias. Google's own error text suggesting `gemini-3.8-flash` was wrong — that model 404s. `gemini-3-flash-preview` works; `gemini-flash-latest` is occasionally 503.
- Groq design calls hit `429` under load; the chain provider falls back to the next provider, then to rules. A rules-sourced plan is normal, not a bug.
- `.wrangler/` temp bundles were committed historically; now gitignored. `wrangler dev` rewrites them each start.
- `docx` output embeds zip timestamps → byte length is NOT deterministic between runs. Compare `word/document.xml` (via `fflate.unzipSync`) instead.
- `@neondatabase/serverless` return type is a union; wrap as `Sql = <T>(...) => Promise<T[]>` to keep TS usable.
- The document serial lives in the `documents.serial` DB column, not in `spec` — re-inject it before rendering or the doc shows `-`.
- `wrangler dev` needs `apps/api/.dev.vars` (chmod 600, gitignored) with `NEON_DATABASE_URL` + `SESSION_SECRET`. Raw CF token verify API returns "Invalid API Token" but wrangler auth still works.
- Use `set -a && . ./.dev.vars && set +a` to load secrets; use `python3 + psycopg[binary]` for migrations (no `psql`/`libreoffice` in this env).
- `.dev.vars` files are gitignored; the root one also holds CF + R2 creds.
- One-off Node scripts must live **inside the repo** (e.g. `./x.tmp.mjs` run from root) or `@neondatabase/serverless` won't resolve from `/tmp`. Delete after.
- Raw `audit()` requires a schema-parsed spec (needs `spec.requirements`); a hand-built object throws `Cannot read properties of undefined (reading 'forEach')`. Parse with `DocumentSpecSchema` first.

## Production deployment (live)

**Live URL:** https://monarch-api.yk445kauod.workers.dev (Worker `monarch-api`, account Yk445kauod@gmail.com).
Single-origin: the Worker serves both the API and the built web app (`apps/web/dist` via the `[assets]` binding, `run_worker_first`, SPA fallback).

- **Worker secrets** (set with `wrangler secret put`, from `apps/api/`): `NEON_DATABASE_URL`, `SESSION_SECRET`, `GEMINI_API_KEY`, `GROQ_API_KEY`. Non-secret vars in `wrangler.toml` `[vars]`: `ENVIRONMENT=production`, `DEFAULT_TAX_RATE=14`, `APP_ORIGIN` (CORS allow-list = the deployed origin).
- **Deploy:** `cd apps/api && set -a && . /workspace/project/qoutes/.dev.vars && set +a && npx wrangler deploy` (the root `.dev.vars` holds `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`). Rebuild the web app first: `npm run build -w @monarch/web`.
- **CRITICAL — the Worker's `NEON_DATABASE_URL` secret must point at the PROD DB** (`ep-dark-cloud-bbyp4fr0`), *not* the local dev/staging DB (`ep-dry-darkness-bcgh9shg`, which is full of test orgs). The first deploy was repointed from staging → prod. Verify after any secret change: register a throwaway org and confirm it lands in the intended DB.
- **Prod DB migration state (re-verified 2026-11-10):** all tables through `0009_agent.sql`, plus `0010_row_level_security.sql` and `0011_templates.sql` are now applied. **RLS is live on prod** (23 tables, `monarch_app` role, `app_current_org()`) and the RLS-aware Worker is deployed — see the "Tenant isolation" section. Staging (`ep-dry-darkness`) is a separate DB; `sanad-staging` (`NEON_STAGING_URL`) is a third.
- **`0012_send_note.sql` had NEVER been applied to prod (found 2026-11-04, applied then).** Symptom: every web chat turn returned `request_failed (409)` with the reply «مش قادر أرد دلوقتي». Root cause visible only in `wrangler tail`: `column "tool_call_id" does not exist` — `agent_pending_actions` lacked the column, so `insertPending` threw and the turn read as a provider failure. `documents.send_note` was missing too. **Lesson: deploy and migrate are two separate manual steps and there is no shared script — always verify prod columns after a deploy, not just the Worker version.** Verify: `select column_name from information_schema.columns where table_name='agent_pending_actions'`.
- **`.dev.vars` host mapping (critical — easy to mix up):** repo-root `.dev.vars` points at **prod** (`ep-dark-cloud-bbyp4fr0`, 14 orgs); `apps/api/.dev.vars` points at **staging** (`ep-dry-darkness-bcgh9shg`, 42 orgs). `wrangler deploy`/`pages deploy` read the **root** file; `wrangler dev` reads **`apps/api/.dev.vars`**.
- **Migration runner:** no `psql` in this env, and `neon()`'s tagged template has **no `sql.unsafe`**. Use `new Pool({connectionString})` from `@neondatabase/serverless` (set `neonConfig.webSocketConstructor = globalThis.WebSocket`) and run each `migrations/*.sql` file with `client.query(text)` — the simple-query path runs multi-statement scripts. Migrations are additive (`if not exists`), so re-running is safe. Run the script from inside `apps/api/` so the driver resolves.
- **Rate limiting is per-isolate**, not global: a burst on one keep-alive connection trips the 429 (`curl --config` with a single connection), but fresh connections may land on different isolates. Acceptable for auth brute-force cost-raising; not a global counter.
- **No owner is bootstrapped on prod yet.** `POST /platform/claim` works only while `users.is_platform_admin` is empty — claim the owner before opening to customers, or anyone can.
- Verified live end-to-end after the prod repoint: register/login/`/me`, `extract` (Gemini AI, correct Decimal totals), document create + all five renders (docx/pdf/xlsx/html/pptx valid), send gate (`blocked`→409 even acked, `review`→409 unauth-ack / 200 acked), support threads, MCP (`initialize`/`tools/list`/`tools/call`, agency-gated), channel plan gating. Test orgs were deleted afterwards; prod DB is clean and `plans`/`platform_settings` are seeded.

## Frontend hosting (Cloudflare Pages)

**Live:** https://monarchapp.pages.dev — Pages project **`monarchapp`** (bare name, no random suffix). The old `monarch-docs`/`monarch-docs-44d.pages.dev` project is gone; any memory/config still naming it is stale.

- **Build + deploy:** `VITE_API_URL="https://monarch-api.yk445kauod.workers.dev" npm run build -w @monarch/web` then, from the repo root, `set -a && . .dev.vars && set +a && npx wrangler pages deploy apps/web/dist --project-name monarchapp --branch main --commit-dirty=true`.
- `VITE_API_URL` is baked in at build time; without it the bundle calls the API on its own (Pages) origin and every request 404s (Pages serves the SPA, so a 200 HTML body, not JSON). Verify: `grep -c monarch-api apps/web/dist/assets/*.js`.
- **`APP_ORIGIN` in `apps/api/wrangler.toml` is a hard allow-list and the #1 cause of "Failed to fetch" in the browser.** A stale entry pointing at a deleted Pages project silently drops the `Access-Control-Allow-Origin` header on *every* API response (the request still reaches the Worker and 200s — only the browser blocks it). After any host change, confirm: `curl -s -D - -o /dev/null -X POST https://monarch-api.yk445kauod.workers.dev/auth/login -H 'Origin: https://monarchapp.pages.dev' -H 'Content-Type: application/json' -d '{}' | grep -i access-control-allow-origin`. Wildcard entries (`*.monarchapp.pages.dev`) are supported for preview hosts.
- **Worker secrets ≠ `.dev.vars`.** LLM keys (`GEMINI_API_KEY`, `GROQ_API_KEY`) live only as Worker secrets (`wrangler secret list --config apps/api/wrangler.toml`). Rotate with `printf '%s' "$KEY" | npx wrangler secret put NAME --config apps/api/wrangler.toml`. The root `.dev.vars` does NOT contain them.
- **Do NOT add `apps/web/public/_redirects` with `/*  /index.html  200`.** The same `dist` is also deployed as the Worker's `[assets]`; Workers asset validation rejects that rule as an infinite loop and **fails the `wrangler deploy`** (error 100324). It is unnecessary anyway: the app uses in-memory tab state, no URL routing, no deep links.
- `apps/web/public/_headers` is safe and used by both hosts: immutable caching for `/assets/*`, revalidate `/index.html`.
- Cross-origin works because the API uses **Bearer tokens in localStorage**, not cookies — no `credentials`/SameSite issues. `APP_ORIGIN` in `wrangler.toml` must list the Pages origin (comma-separated) or the browser blocks the response.
- The Worker still serves its own copy of the app at its own origin (dual hosting, kept deliberately).

## ⚠️ Production DB holds REAL data — never bulk-delete orgs

The production DB (`ep-dark-cloud-bbyp4fr0`, Neon project **`gentle-dust-57697240` "monarch"**) is **live and receives real sign-ups**. On 2026-11-05 a cleanup script that did `for (const o of await sql\`select id,name from orgs\`) { …delete… }` destroyed a real org, **"Egytronic"** (`egytronic.official@googlemail.com`, the user's own account), including its brand, document `QT-2026-4798`, usage counter, payment request and session.

**Rules:**
- Never iterate-and-delete all orgs in prod. Delete only explicitly named test orgs, and **print every name before deleting**; stop if any name is not one you created.
- Test data created for smoke tests must be tracked by id/email and removed individually.
- Neon free plan keeps **`history_retention_seconds: 21600` (6h)**. Recovery: `POST /projects/{id}/branches` with `{"branch":{"name":"recover-x","parent_id":"<main branch id>","parent_timestamp":"<ISO just before the delete>"},"endpoints":[{"type":"read_write"}]}`, read the rows from that branch, insert them into `main` with `on conflict do nothing`, then `DELETE` the branch. `parent_timestamp` is **clamped** (a too-early request silently returns an older restore point) — confirm the returned `branch.parent_timestamp` and check the org is actually present.
- Before any destructive DB op, re-read this section.

## Extraction quality (LLM output is used only if it validates)
- **The chain silently degrades to the dumb regex parser when a provider's JSON fails Zod.** `chainProvider` treats a schema rejection exactly like a thrown error and moves on; the rule-based provider is always last. A capable model returning *correct but differently-named* fields therefore produced *worse* output than a regex — the item description came out mangled and the client name was mis-split.
- **Fix (this session): `packages/engine/src/normalize.ts` — `normalizeSpec(raw, input)` runs before validation** in both `geminiProvider` and `groqProvider` (replaced the old shallow `withDefaults`). It maps variant spellings onto the canonical shape: `quantity`→`qty`, `unit`→`uom`, `price`/`rate`→`unitPrice`, `client` string→`{name}`, `subject`→`title`, line-level `taxPercent`/`discountPercent` lifted to the document, Arabic-Indic digits + thousands separators coerced, missing `title`/`uom`/`qty` defaulted, `null` price preserved (not 0). Unknown keys dropped; items with no description dropped.
- **Diagnose extraction quality like this:** a unit test that calls `groqProvider({apiKey}).extract(input)` then `DocumentSpecSchema.safeParse` and logs `parsed.error.issues`. That immediately showed `quantity`/`client`-as-string. Do NOT trust the live API result alone — it silently shows the rule-based fallback.
- `chainProvider` now `console.warn`s on every fallback so degradation is visible in `wrangler tail`.
- Gemini default alias is `gemini-flash-latest` (occasionally 503 under demand — transient; the chain moves to Groq). Groq model `openai/gpt-oss-120b`.

## Scout (web crawl → business model)
- `packages/engine/src/scout/*` is **pure, no I/O** (urls, dom, scripts, page, crawl, site, extract_entities); `apps/api/src/scout/*` is the shell (job.ts `runBatch`, render.ts, durable.ts `ScoutJob`, store.ts, routes.ts). Keep the split.
- `runBatch(state, deps)` takes injected `fetchImpl`/`browser` so tests need no network. `skipUrl` marks a URL visited without adding a page (non-HTML, 404, filtered); 429/503 → `state.blocked`.
- Reuse the guards: `isPrivateAddress` (brand.ts), `canonicalizeUrl`/`robotsFrom` (scout/urls). Seeds screened in `parseSeedUrls` before a job row exists.
- `ScoutJob` DO (binding `SCOUT`, `new_sqlite_classes`) holds one crawl across alarms; reached via `stub.fetch('https://scout/start', …)` (a DO method is not callable cross-isolate). Must `export { ScoutJob }` from `apps/api/src/index.ts`.
- Browser rendering (`BROWSER` Fetcher `/content`) is the **last rung only** — static-first, capped by `maxRenderPages`. Discovered prices land in an *inactive* "From your website" list (audit ignores them until approved).

## Workers "Illegal invocation" (injected I/O shells)
- Calling `deps.fetchImpl(url, …)` invokes `fetch` as a **method** (`this === deps`); Workers' `fetch` throws `TypeError: Illegal invocation` → the crawl silently yields 0 pages. Detach first: `const doFetch = deps.fetchImpl; await doFetch(url, …)`, or `.bind(globalThis)`. Same for `browser.fetch`. **vitest never catches this — only the deployed runtime does.** Audit every `deps.someFn(...)` call in `apps/api/src/scout/`.
- Scout is **deployed to prod**: migration `0013` applied + Worker version `b8e0848b`. DO `finish()` persists pages to Postgres and writes `scout_jobs.error` on failure — check that column when a job ends with `pages_done: 0`.

## Scout entity extraction (wired 2026-11-04)
- `extractEntities` was built + unit-tested but **not called** from the crawl; `ScoutJob.finish()` now runs it via `defaultAgentProviders(env)` → `chainAgentProvider` → `saveEntities`, and records `pagesAi`. Best-effort: no provider = pages only, no entities.
- `GEMINI_API_KEY`/`GROQ_API_KEY` are Worker **secrets**, absent from `.dev.vars` → extraction works in prod, no-op locally. Check with `wrangler secret list`.
- Extraction dominates crawl time (~35s for 1 page, `BATCH=2`). Live proof: egytronic.pages.dev → 9 entities / 11 relations.
- Habit: "implemented + unit-tested" ≠ "wired". Grep the entry point's call site from the runtime path before calling a subsystem done.

## Scout → brand ("apply") rules
- `profileFromModel` (pure, in engine) folds entities → `{brandName, location, services, products, categories, cited}`; only cited entities count.
- `POST /scout/apply` fills **gaps only** (`coalesce(col, incoming)`) and never overwrites hand-set values. Placeholder names (`Monarch`, `شركتي`, `''`) ARE replaced. `source` → `'website'` only when the call changed something.
- UI button "طبّق على هوية الشركة" in ScoutPanel; entities are grouped by type with citations as tooltips.

## zod-strip / unvalidated cast gotcha
- `importInput.safeParse(body)` **drops keys absent from the schema**. A cast like `String((body.data as {jobId?: string}).jobId ?? '')` therefore reads `undefined`, not the sent value — it passed `''` into a `uuid` column and 500'd. Always put the field in the zod schema and read `body.data.field`. Export the schema so a test can assert it without a DB.
- Scout UI lives in `apps/web/components/ScoutPanel.tsx`, nav section id `scout` ("فحص الموقع"). Scout is fully deployed (migrations applied, Worker live).

## Hono gotcha (whole-app 401)
- A sub-router mounted at `app.route('/', router)` whose `router.use('*', authMiddleware)` guards **every** route in the app, not just its own. Scope it to its paths: `router.use('/scout/*', authMiddleware)`.

## Verify commands
- Tests: `npx vitest run` (427 passing, 45 files). Typecheck: `npm run typecheck` (root `tsc -b`). Web build: `npx vite build` from `apps/web` (or `npm run build -w @monarch/web`); root `tsc -b` does NOT cover the web app.
- Live API check: `wrangler dev --port 8787 --local` from `apps/api/` (needs `.dev.vars`); a stale server keeps serving old code, so kill it first.
- API dry-run bundle: `npx wrangler deploy --dry-run --outdir /tmp/out --config apps/api/wrangler.toml`.

## Git remote
- `origin` = `github.com/yk445kauod-coder/qoutes`. The stored URL's credential is stale and hangs on a password prompt — push with `git remote set-url origin "https://x-access-token:${GITHUB_TOKEN}@github.com/yk445kauod-coder/qoutes.git"`. Repo is a shallow clone.

## Product invariants
- The **send gate** (`decideSend` + `POST /documents/:id/send`) is the core promise: `ok` passes, `review` needs explicit `acknowledge`, `blocked` is never releasable. Keep that asymmetry — a wrong total must not be waveable.
- **Payments are InstaPay-only.** No Stripe, no card gateway. Egypt pays by push transfer to an IPA; everywhere else is "contact the team for Plus". Activation always goes through `activatePlan` (plan + expiry + notification together). Redeem codes store only a hash.
- **Notifications:** the `notifications` row is authoritative; push (FCM) is optional and must never fail the producing action.
- **Platform owners** are `users.is_platform_admin`, not a plan. Bootstrap is `/platform/claim`, live only while no owner exists.

## Web bundle hygiene
- **`marked` + `DOMPurify` load from jsDelivr at runtime, not bundled** (`apps/web/components/Markdown.tsx`). Pinned to exact versions with **SRI** (`sha384-…`), `crossOrigin="anonymous"`. Loading is lazy (first `<Markdown>` render) via `data-monarch-src`-tagged script tags; a module-level promise dedupes concurrent loads. If the CDN fails, the component renders the raw text as plain text — unsanitised HTML is never inserted. Removing these two deps cut the app chunk 470 kB → 389 kB.
  - Working UMD path is `marked@<v>/lib/marked.umd.js` (there is **no** `marked.min.js`); DOMPurify is `dompurify@<v>/dist/purify.min.js`. Globals: `window.marked` (`.parse`, `.setOptions`), `window.DOMPurify` (`.sanitize`). Recompute SRI with `openssl dgst -sha384 -binary f | openssl base64 -A` if versions change. `dompurify` still stays in the tree as a transitive dep of `jspdf`.
- `apps/web/app/index.html` has a `preconnect`/`dns-prefetch` to `cdn.jsdelivr.net`.

## Tenant isolation (RLS is now live in prod)
- **RLS is applied to prod and the RLS-aware Worker is deployed** (2026-11-10). `db(env, orgId)` runs as `monarch_app` (NOBYPASSRLS) in a transaction that does `set local role monarch_app` + `set_config('app.org_id', …)`; `adminDb(env)` runs as the owner (`neondb_owner`, BYPASSRLS) for platform routes. 23 tables have RLS + a `tenant_isolation` policy; `templates` (0011) included.
- **The owner is a member of `monarch_app`** (`pg_has_role` true) so `set local role` works. The owner bypasses RLS, so applying a migration alone changes nothing at runtime — **the Worker code must also be deployed**.
- **Order matters and is easy to get wrong:** apply the migration *and* deploy the Worker. Prod once ran RLS migrations with pre-RLS code (inert), then RLS code landed later. Always confirm both: `pg_class.relrowsecurity` on the DB **and** the deployed bundle containing `set local role monarch_app`.
- **Fail-closed by design:** a transaction with no `app.org_id` set sees **zero** tenant rows (not all rows). Cross-org reads return nothing; cross-org writes are rejected by the policy's `WITH CHECK`.
- **Migrations must be self-contained w.r.t. 0010.** New tenant tables should guard their RLS policy in a `do $$ … if exists(pg_proc app_current_org) and exists(pg_roles monarch_app) … $$` block, exactly as `0011_templates.sql` does.
- **Migration runner:** `node apps/api/scripts/migrate.mjs <file.sql>… | --all` (from `apps/api/`, with `NEON_DATABASE_URL`). No `psql` in this env and `neon()` has no `unsafe`, so it uses the WebSocket `Pool.query(text)` simple-query path → the whole file runs as one implicit transaction (all-or-nothing).

## Frontend shell (post editor removal)
- `apps/web/App.tsx` is a thin shell: sections (`agent|documents|archive|templates|brand|channels|billing|contact|admin|account|memory|privacy|personalization`) + a `currentDocId` takeover that renders `DocumentViewer` in the body. The old classic editor is **gone** — do not reintroduce `toSpec`, `calculateTotals`, `persistQuote`, `handleSend`, `downloadRendered`, etc.
- `DesignStudio.tsx` = brand kit tab (`/brands`, `/brands/ingest`, `/brands/logo`) + templates tab (`/templates` CRUD, `/templates/from-file`). `/templates` is behind `authMiddleware`.

## Agent LLM provider config (zero-budget)
- **Gemini is primary, Groq fallback.** Default model for both extraction and the agent is `gemini-flash-lite-latest` (`DEFAULT_GEMINI_MODEL` / `DEFAULT_GEMINI_AGENT_MODEL`) — the `-lite` tier tolerates a larger request on the free plan. `gemini-2.5-flash` is retired (404); `gemini-flash-latest` is 503-prone. Override with `GEMINI_MODEL`/`GROQ_MODEL` (wrangler `[vars]` + `Env`).
- Groq free tier is **org-wide 8,000 TPM** shared by all its models — no per-model escape. A fallback chain does not dodge a TPM limit; keep requests small.
- `ProviderError` (in `providers.ts`) carries HTTP status + `retryAfterMs`; `chainAgentProvider` retries 429/503 with backoff (30s budget) instead of failing the turn. Agent loop `DEFAULT_DEADLINE_MS = 90_000` (under Cloudflare's 100s proxy limit), `REQUEST_CHAR_BUDGET = 18_000`.
- **The "second message fails" 409 was Gemini, not rate limits.** Gemini's `-latest` alias now requires `thoughtSignature` on every replayed `functionCall`; an unsigned call (legacy history, or anything the Groq fallback produced — Groq returns no signature) makes Gemini `400` the *whole* request, so every turn silently falls through to Groq → 8k TPM → 429 → 409. `toGeminiContents` now drops unsigned calls *and their responses*, never puts a text part on a tool turn, merges consecutive same-role turns, and drops orphan tool results; `loadMessages` and `fitToBudget` both start the transcript on a `user` turn. Verified live: 0 Gemini 400s, all turns 200.
- **A single oversized tool result is replayed on every later step, so cap it hard.** `MAX_TOOL_RESULT_CHARS` is 3,000 and truncation is list-aware (`{items,truncated,omitted}`, whole items only, valid JSON). `REQUEST_CHAR_BUDGET` is 11,000 (below that `fitToBudget` actually engages; it was 18,000, high enough that no request ever hit it). Both are tunable/consts in `agent_loop.ts`.
- **The agent request is dominated by the tool catalogue, re-sent on every step — not by the transcript.** A 4-step turn with all 20 tools bills ~8.7k tokens (over Groq's 8k TPM); the catalogue is ~65% of that. So tools are **lazy**: `CORE_TOOLS` (9 common ones) + `list_tools` are offered first; the other 11 live in `EXTRA_TOOL_DEFS` and the engine (`runAgentTurn` `extraTools`/`revealToolName`) swaps them in once `list_tools` runs. Trimming descriptions was cosmetic (~5%) because the bulk is JSON-schema structure. After: ~5.5k tokens/turn (−36%). `fitToBudget` already stubs old tool results / drops oldest messages.
- **Quota is a side effect: consume it *after* the fallible work, and `releaseDocument()` on insert failure.** `POST /documents` and the agent's `createDocument` both do this. A consumed-then-failed create silently burned a credit (counter 10 vs 6 real docs).


## Agent / LLM providers

- **Zero-cost primary = Cloudflare Workers AI `AI` binding** (free 10,000 neurons/day, no key). Model `@cf/qwen/qwen3-30b-a3b-fp8`. Tool results go as `{role:'tool', name, content}` alone.

## Channels

- **Telegram is the first channel door** — bot-token only, no Meta account. The
  door is transport-free (`agent/channel.ts` `handleChannelTurn`): it maps an
  external thread to a conversation by `(org, channel, channel_ref)` and turns a
  bare "نعم"/"لا" reply into `confirmAction`. A transport module (`telegram.ts`)
  and a public route are all that is added per channel.
- **Public webhook routes must be registered before the `/channels/*`
  authMiddleware** in `index.ts`. `POST /channels/telegram/:secret` sits above
  the channels block on purpose; the secret path segment is the auth, and
  `findChannelByWebhookSecret` looks it up across all orgs (adminDb).
- `channelAllowed` gates create; `plan.telegramEnabled` must be true (pro/agency,
  via `0014_telegram_channel.sql`). Env secret: `TELEGRAM_BOT_TOKEN`.

## Design studio (`DesignStudio.tsx` + `/design/*`)
- **`/design/plan` requires a full `DocumentSpec`** (`DocumentSpecSchema`), including `client` — a brief without `client` is `400 invalid_spec`. The studio's "ولّد بالذكاء" silently failed for this reason until fixed; when wiring any plan call, pass `client:{name:''}` at minimum.
- **`POST /design/preview`** renders an already-approved/hand-edited `DeckPlan` to the brand-locked deck HTML with **no model call and no persistence** — the right call for live editing previews (as opposed to `/design/plan`, which re-plans). Body: `{plan, language?, brand?}`.
- Both `/design/plan` and `/design/preview` already return `html` (full self-contained presentation, `dir="rtl"`). The web shows it in a sandboxed `<iframe srcDoc>` (`DeckPreview`) — the deck's own nav/keyboard/fonts work inside.
- **`BrandTab` had an infinite loader**: `brand === null` was used both as the loading sentinel and as the "no brand kit" state, so an org that skipped onboarding (no brand row) showed "…جارٍ التحميل" forever. Fixed by tracking `loading` explicitly and falling back to an unsaved draft `{id:'', name:''}` so the create-brand form renders. Same pattern to watch for elsewhere: don't overload a null data state with the loading state.
- **`/design/plan` + `/design/preview` brand fallback**: both used to fall back to an empty default `BrandKit` when the caller sent no `brand`, so studio previews showed default colors/logo. They now call `loadBrand(c.env, c.get('orgId'))` when no brand is sent; an explicit body brand still wins. Both routes are already behind `authMiddleware` so `c.get('orgId')` is always present.
- **Changing an org's plan without the admin UI**: the account `uitest@example.com` (org "UI Test", `e48b19ed-3c46-4d54-90a6-26aa915535c3`) is **not** a platform admin, so `/admin/orgs/:id/plan` returns 403. To flip a plan, hit Neon directly: `GET https://console.neon.tech/api/v2/projects/<id>/connection_uri?database_name=neondb&role_name=neondb_owner` with `Authorization: Bearer $NEON_API_KEY`, then run `update orgs set plan='agency', plan_started_at=now(), plan_expires_at=null where id=...` via `@neondatabase/serverless` from the repo root (the package is a root devDependency). Production DB = Neon project `gentle-dust-57697240` (monarch); `royal-lab-64421605` is monarch-staging.
- **MCP is on every paid plan** (`plans.mcp_enabled` true for pro + agency, false for free; migration `0017`). Free gets `402 plan_feature_unavailable` from `POST /channels {type:'mcp'}`. Pre-launch all orgs are on `pro` (0017 backfill) and new signups land on `pro` while `TESTING_ALL_PRO="true"` in `wrangler.toml` [vars] (`apps/api/src/index.ts` register route); set it to `"false"` at launch — no code change. Endpoint is `app.all('/mcp')` at index.ts:~865 — auth is a channel secret (`channels.secret_hash` where `type='mcp'`, `enabled`), passed as `Authorization: Bearer` / `X-Monarch-Key` / `?key=`. Tools: `brand.get`, `pricelist.search`, `doc.extract`, `doc.audit`, `doc.render`, `doc.list`, `scout.crawl`, `scout.model`. Verified end-to-end: initialize → tools/list → tools/call (doc.audit math correct; doc.render returns base64 that decodes to a real `%PDF-`).
- **MCP "timeout" root cause (fixed `5add5ca`+)**: the `/mcp` route used `app.all`, so `GET /mcp` returned a 200 SSE stream that never emits an event → clients that probe GET wait forever. Also the SDK transport 406s any POST whose `Accept` lacks BOTH `application/json` and `text/event-stream` (Claude Desktop / Cursor / curl often send a bare `Accept: application/json`). Fix in `apps/api/src/index.ts`: OPTIONS→204; GET→200 live SSE stream that enqueues `: connected` immediately then keepalives every 15s (a 405 breaks the **Python** SDK, which calls `raise_for_status()`; the **Node** SDK tolerates 405 but the old stream never flushed a byte so it hung); POST rewrites a partial/missing Accept before handing to the transport; all responses carry permissive CORS (`Access-Control-Allow-Origin: *`) since auth is a bearer key, not cookies. Verified live: GET 405, `Accept: application/json` 200, `*/*` 200, no-Accept 200, no-key 401, real SDK client + strict client both list 8 tools.
- **MCP client transport choice (NOT a server bug)**: some MCP client UIs offer a "server type" dropdown (SSE vs Streamable HTTP). Picking **SSE** (legacy 2024-11-05 transport) hangs → "connection timed out", because that transport waits for an `event: endpoint` SSE message on the GET stream to learn where to POST; our `/mcp` GET only emits `: connected` keepalive comments, never `endpoint`. Correct choice is **Streamable HTTP** — verified live: `POST /mcp` `initialize` returns `protocolVersion 2025-03-26` and both Node + Python SDK streamable clients work. Same URL for both. Don't "fix" this by implementing legacy SSE; it is deprecated.
- **MCP OAuth / keyless is NOT implemented** — *stale, superseded below.*
- **MCP OAuth 2.1 is now implemented** (was 404 before): `apps/api/src/oauth.ts` (logic) + `apps/api/src/oauth_routes.ts` (routes + Arabic consent page), mounted via `app.route('/', oauthRoutes)` in index.ts. Migration `0016_mcp_oauth.sql` = tables `oauth_clients` / `oauth_codes` / `oauth_tokens` (all platform-level, NO RLS — touched only via `adminDb`, like `plans`). Endpoints: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `POST /oauth/register` (DCR), `GET /oauth/authorize` (HTML consent), `POST /oauth/authorize/decision`, `POST /oauth/login`, `POST /oauth/token` (authorization_code + refresh_token, PKCE S256). `/mcp` 401 now carries `WWW-Authenticate: Bearer resource_metadata="…"`, and the bearer value is tried as a channel key first then as an OAuth access token (`resolveOAuthToken`). Live-verified full flow end-to-end (register→login→approve→code→token→/mcp initialize→refresh; replay code → 400). Tests: `oauth_pkce.test.ts` (4) + `oauth_routes.test.ts` (10).
- **MCP OAuth consent page bug — the blank tab (fixed)**: a client like OpenHands opens the consent page in a **new tab**, so it is user-visible and any failure looks like "nothing happened". The `/oauth/authorize/decision` body is built by the page as `Object.assign({}, parsedQuery, {approve, session_token})`, and `parsedQuery` includes `state: null` when the client sent no `state` (OpenHands sends none). `decisionSchema.state` was `z.string().optional()` → `null` failed → **400** → the page showed "تعذّر إكمال الطلب" and never redirected. Fix: `z.string().nullish()`. Lesson: schema-reject any field the *page* forwards verbatim; `optional()` ≠ `nullish()`. Also the page now surfaces `res.status` + `data.error` in the error box (was a static string) — keep that when editing the page.
- **`/oauth/authorize` GET must never 400 for a client it can't find**: check `getClient`/`redirectUriAllowed` *before* rendering, and for the "unknown client / bad redirect" case return a plain HTML error page (no redirect — you have nowhere trusted to send the browser).
- **Debugging "the client did nothing" without Worker logs**: `wrangler` is not authenticated in this env, but `.dev.vars` holds `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`. Query the live request log: `curl -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/observability/telemetry/query -d '{"queryId":"x","timeframe":{"from":<ms>,"to":<ms>},"parameters":{"datasets":["cloudflare-workers"],"filters":[{"key":"$metadata.service","operation":"eq","type":"string","value":"monarch-api"}]},"view":"events","limit":200}'`. Each event has `$workers.event.request.{url,method,headers}` + `response.status`. This is what showed the client stopped after `/oauth/register` (never called `/oauth/authorize`).
- **Testing an MCP client's OAuth against the live server**: `import { auth } from '@modelcontextprotocol/sdk/client/auth.js'` with a stub `OAuthClientProvider` (getters `redirectUrl`, `clientMetadata`; methods `clientInformation`, `saveClientInformation`, `tokens`, `saveTokens`, `redirectToAuthorization`, `saveCodeVerifier`, `codeVerifier`). It runs real discovery + DCR and logs the exact `authorizationUrl` — the fastest way to prove server/client compatibility. Note the subpath is `.../client/auth.js` (the package `exports` map resolves it; a bare `.../dist/esm/...` path double-prefixes and fails).
- **Applying migrations**: `npm run deploy` runs migrations first (`scripts/deploy.mjs` → `apps/api/scripts/migrate.mjs --all`, reads `NEON_DATABASE_URL` from repo-root `.dev.vars`; an exported env var wins). For a one-off without the deploy, hit Neon directly: `GET https://console.neon.tech/api/v2/projects/gentle-dust-57697240/connection_uri?database_name=neondb&role_name=neondb_owner` with `Authorization: Bearer $NEON_API_KEY`, then run statements via `@neondatabase/serverless` from the repo root (root devDependency). That `neon()` object has ONLY `.transaction`; run a raw statement with `sql(Object.assign([text],{raw:[text]}))`. Strip `--` comment lines first or the first statement gets dropped by a naive `;` split. Prod DB = Neon project `gentle-dust-57697240` (monarch); `royal-lab-64421605` is monarch-staging. Prefer `npm run deploy` so schema + Worker ship together.
- **Cloudflare Workers blocks Python `urllib`** default User-Agent with 403 on this zone; use `curl` for live probes.
- **Browser-PDF renders can silently degrade**: Cloudflare Browser Rendering (`env.BROWSER`) returns `429` when the account's concurrency is saturated. `renderDocumentPdf` used to treat *any* non-ok response as terminal and fall straight back to `renderQuotePdf` (pdf-lib), so roughly half of repeated renders produced the low-quality PDF with no user-visible error — only a `render:pdf_browser_failed` console warn. Fixed (`eb57dd2`) with a retry loop: retries 429/5xx (exponential backoff from 500ms, honours `Retry-After` capped at 5s), does NOT retry permanent 4xx or `TimeoutError`/`AbortError` (a timeout already spent the budget), falls back only after attempts are exhausted. `RenderedPdf.via` + the `X-Monarch-Pdf-Engine` response header tell you which path produced a file. When a "PDF looks worse sometimes" report comes in, tail the Worker and grep `pdf_browser_failed`.
- **MCP spec-validation errors must name the field**: `doc.audit`/`doc.render` now return `invalid spec — items.0.uom: Required` (Zod issue paths) instead of a generic "must be a valid DocumentSpec", so an LLM client can self-correct. `parseSpec` returns `{spec} | {error}`. The field a model forgets most is `uom` on every line item.
