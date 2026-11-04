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

## Environment quirks (learned the hard way)
- **Gemini model aliases rot fast.** `gemini-2.0-flash` is gone (404). Probe `GET /v1beta/models?key=…` and prefer the `gemini-flash-latest` alias. Google's own error text suggesting `gemini-3.8-flash` was wrong — that model 404s. `gemini-3-flash-preview` works; `gemini-flash-latest` is occasionally 503.
- Groq design calls hit `429` under load; the chain provider falls back to the next provider, then to rules. A rules-sourced plan is normal, not a bug.
- `.wrangler/` temp bundles were committed historically; now gitignored. `wrangler dev` rewrites them each start.
- `docx` output embeds zip timestamps → byte length is NOT deterministic between runs. Compare `word/document.xml` (via `fflate.unzipSync`) instead.
- `@neondatabase/serverless` return type is a union; wrap as `Sql = <T>(...) => Promise<T[]>` to keep TS usable.
- The document serial lives in the `documents.serial` DB column, not in `spec` — re-inject it before rendering or the doc shows `-`.
- `wrangler dev` needs `apps/api/.dev.vars` (chmod 600, gitignored) with `NEON_DATABASE_URL` + `SESSION_SECRET`. Raw CF token verify API returns "Invalid API Token" but wrangler auth still works.
- Use `set -a && . ./.dev.vars && set +a` to load secrets; use `python3 + psycopg[binary]` for migrations (no `psql`/`libreoffice` in this env).
- `.dev.vars` files are gitignored; the root one also holds CF + R2 creds.

## Verify commands
- Tests: `npx vitest run` (183 passing, 15 files). Typecheck: `npx tsc -p tsconfig.json --noEmit`. Web: `npx vite build` in `apps/web` (root `tsc -b` does NOT cover the web app).
