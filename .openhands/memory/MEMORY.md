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

## Environment quirks (learned the hard way)
- `docx` output embeds zip timestamps → byte length is NOT deterministic between runs. Compare `word/document.xml` (via `fflate.unzipSync`) instead.
- `@neondatabase/serverless` return type is a union; wrap as `Sql = <T>(...) => Promise<T[]>` to keep TS usable.
- The document serial lives in the `documents.serial` DB column, not in `spec` — re-inject it before rendering or the doc shows `-`.
- `wrangler dev` needs `apps/api/.dev.vars` (chmod 600, gitignored) with `NEON_DATABASE_URL` + `SESSION_SECRET`. Raw CF token verify API returns "Invalid API Token" but wrangler auth still works.
- Use `set -a && . ./.dev.vars && set +a` to load secrets; use `python3 + psycopg[binary]` for migrations (no `psql`/`libreoffice` in this env).
- `.dev.vars` files are gitignored; the root one also holds CF + R2 creds.

## Verify commands
- Tests: `npx vitest run` (46 passing). Typecheck: `npx tsc -b`. Web: `npm -w @monarch/web run build`.
