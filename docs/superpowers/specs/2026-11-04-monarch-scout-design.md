# Monarch Scout — design (2026-11-04)

Turn a list of URLs into a structured model of a business: its brand, its
pages, the entities on them (services, products, prices, categories,
locations, people), and how those entities relate — then feed that model into
the document engine so quotes and invoices come out priced from the company's
own catalogue.

"Scout" is the crawl subsystem. It is the piece that answers *"what does this
business sell, for how much, and where does it say so?"* without a human
reading the site.

## Intent and why

Today Monarch can read **one** page. `POST /brands/fetch` opens a single URL and
returns a brand kit; `POST /brands/ingest` opens up to ten URLs and merges the
kits. Both do the same one thing — colours, fonts, logo, contact — and neither
follows a link. There is no crawl, no page graph, no entity extraction, and no
notion that a "products" page is different from a "contact" page.

The product promise is *brand-locked documents, audited before they go out*.
The audit already checks a line against the price list (`NOT_IN_PRICELIST`,
`PRICE_MISMATCH`). Today that price list is filled by hand. Scout is what fills
it — and what lets the agent answer "make a quote for a website" with the
company's real services and real prices.

The hard constraint from the owner: **it must run on Cloudflare Workers on the
free plan — no money, ever.** The good news is that the free plan is enough for
the whole thing: Workers (100k requests/day), Durable Objects with SQLite, and
Browser Rendering (10 browser-minutes/day, 3 concurrent) are all free. So the
design leans on fetch plus open-source parsing for the bulk of the work, and
spends the free browser minutes only on the few pages nothing else can read.

## Goals

1. **Crawl any site.** Given one or more seed URLs, discover and fetch the site's
   pages within a budget, honouring `robots.txt`, on one origin, politely.
2. **Extract structure and data.** Per page: brand signals, the main content
   (boilerplate stripped), structured data (JSON-LD, microdata, OpenGraph), the
   page's role (home / about / services / products / pricing / contact / blog),
   and contact details.
3. **Mine what a static read misses.** Pull data out of embedded JSON
   (`__NEXT_DATA__`, `__NUXT__`, `__remixContext`, Firebase config, inline
   `application/json`), inline base64/SVG logos, CSS custom properties, and
   font links. This is the free substitute for a browser, and it covers most
   modern sites.
4. **Fall back to a real browser, free.** For a page nothing else can read,
   render it with Cloudflare Browser Rendering — inside the free 10 minutes a
   day, rationed so it never runs out mid-crawl.
5. **Build a knowledge base.** From the crawled text, extract **entities**
   (service, product, category, price, location, person, contact) and
   **relationships** between them (product → category, service → price,
   person → role, page → entity).
6. **Keep the model honest.** The model may only assert an entity if it cites a
   page that was actually crawled. No page, no entity.
7. **Feed the document engine.** Prices found become price-list entries; the
   entity graph becomes the company knowledge base the agent reads.
8. **Run free.** Fits the Workers free plan: 100k requests/day, 10 ms CPU per
   request, Durable Objects with SQLite, and 10 browser-minutes/day. No paid
   service required, ever.

## Non-goals

- Rendering every page in a browser. The browser is a last resort, not a path.
- Crawling a whole domain exhaustively. Budgeted, not exhaustive.
- Beating anti-bot systems. If a site blocks us, we report it and stop.
- Logging in, filling forms, or following any action that changes state.
- Rendering JavaScript when the data is already embedded. We read what the
  server sent, what is embedded in it, and only then render.
- Scraping search engines or third-party sites the user does not name.

## Anti-goals

- An unbounded crawler. Every job has a hard page, depth, and time cap.
- Ignoring `robots.txt` or hammering a host.
- Letting the model invent an entity or a price with no page behind it.
- Touching another tenant's data, or a private/internal network address.
- Storing a page's bytes forever. Text and entities are kept; raw HTML is not.

## Constraints

- **Runtime:** Cloudflare Workers (V8 isolate). No `node:` builtins except what
  workerd polyfills. No filesystem. No long-lived process.
- **CPU:** 10 ms per request on the free plan. Parsing a 527 KB page measured at
  **5.6 ms** (htmlparser2) / **6.5 ms** (linkedom) in isolation — so at most a
  page or two per invocation, and the rest must be offloaded to storage between
  invocations.
- **Requests:** 100k/day free. A 60-page crawl is ~62 fetches; that is fine.
- **Storage:** D1/Postgres for durable data; Durable Object SQLite for the
  in-flight crawl frontier.
- **Browser:** Cloudflare Browser Rendering, free tier (10 min/day, 3
  concurrent). Must be rationed; it is a last resort, not a path.
- **Multi-tenancy:** every row scoped by `org_id`, RLS as in migration 0010.
- **Existing code to build on:** `packages/engine/src/brand.ts`
  (`normalizeUrl`, `isPrivateAddress`, `extractBrandFromHtml`,
  `fetchBrandFromWebsite`, `mergeBrand`), the `@monarch/schema` package, the
  agent tool surface in `apps/api/src/agent/tools.ts`, and the MCP server in
  `apps/api/src/mcp.ts`.

## Approaches

Three ways to get page content out of a site, considered and weighed:

### A. Static fetch + embedded-data mining (free, no browser)

Fetch the HTML, parse with a real DOM (`linkedom`), strip boilerplate
(`@mozilla/readability`), read JSON-LD/microdata/OpenGraph, and **mine inline
scripts** for `__NEXT_DATA__`, `__NUXT__`, `__remixContext`, `self.__next_f`,
Firebase config, inline `application/json`, base64 data-URI logos, CSS custom
properties, and font links.

- **Covers:** static sites, and the large majority of modern sites that embed
  their data for hydration.
- **Misses:** a site whose content is fetched at runtime and never embedded
  (like `egytronic.pages.dev`, which reads from Firebase and renders in JS).
- **Cost:** zero. Fits Workers.
- **Verified:** on the real site, this path already recovers the name, the gold
  `#FFA500`, the accent `#FFD700`, both fonts, the inline SVG, and the 227 KB
  base64 logo — none of which the current single-page scraper finds.

### B. Static + hidden API discovery (free, best-effort)

Everything in A, plus: when a page yields little text, look in its scripts and
network hints for a data source — a Firebase `databaseURL`, a `/api/…` path, a
`graphql` endpoint, a `.json` feed — and call it directly for structured data.

- **Covers:** the Firebase/SPA case in A's blind spot, cheaply.
- **Risk:** brittle (endpoints change), and it calls the site's own backend.
  Mitigated by: only same-origin endpoints, GET only, small responses, low rate,
  and treating failure as "not found" rather than an error.
- **Cost:** zero.

### C. Static + headless browser (Cloudflare Browser Rendering)

Everything in B, plus a real browser when the page is JS-only.

- **Covers:** everything, including runtime-fetched SPAs.
- **Cost:** **free on the Workers Free plan** — 10 browser-minutes/day, 3
  concurrent browsers, no card. Beyond that it bills, but the design never
  needs more than a few minutes a day.
- **Caveat:** a browser session is stateful and slow (seconds per page), which
  fights the 10 ms CPU model, so it can only run inside a Durable Object where
  wall-clock time is free.

### Decision

**A + B, with C as a rationed last resort.** Static parsing is the engine;
embedded-data mining and hidden-API discovery are how we cover modern sites
without a browser; and when a page still yields nothing, the free browser
minutes are spent on it — a handful of pages a day, never a whole crawl.

This meets the owner's hard constraint — free, on Workers — while still
reaching data that only exists after JavaScript runs. Nothing is billed, and
nothing is left permanently unreadable: a page the browser cannot reach today
is reported, and the report says why.

## The design

### The intelligence ladder

The "smart" in smart scraping is not a browser. It is an **escalation ladder**:
try the cheapest, most reliable source first and only fall through when it
yields nothing. Every rung is free. Most sites are answered by rung 1 or 2, so
the expensive rung almost never runs.

| # | Rung | What it reads | Cost |
|---|---|---|---|
| 1 | **Structured data** | JSON-LD, microdata, RDFa, OpenGraph, `theme-color` | free, deterministic, high trust |
| 2 | **Embedded app state** | `__NEXT_DATA__`, `__NUXT__`, `__remixContext`, `self.__next_f`, `__APOLLO_STATE__`, `window.__INITIAL_STATE__`, inline `application/json`, Firebase config + data | free |
| 3 | **Hidden API discovery** | same-origin `/api/…`, `.json` feeds, GraphQL, Firebase `databaseURL` (GET only) | free |
| 4 | **DOM + readability** | semantic HTML, headings, **price tables**, definition lists, contact blocks | free |
| 5 | **LLM entity extraction** | cleaned page text, batched, capped | only for pages that reach here |
| 6 | **Rendered DOM (browser)** | Cloudflare Browser Rendering, only when 1–5 yield nothing | free tier: **10 min/day**, then stops |
| 7 | **Report honestly** | "this page needs a browser and the daily budget is spent" | free |

Two consequences matter:

- **Most crawls make zero LLM calls and zero browser minutes.** A shop with
  JSON-LD products and a pricing table is fully read by rungs 1 and 4. The LLM
  and the browser are fallbacks, not the engine — which is what keeps the whole
  thing free.
- **A price table is read by code, not by a model.** A table whose cells look
  like `description | qty | price` is parsed deterministically. Numbers found
  this way are trustworthy by construction.

### Why the browser is affordable

Browser Rendering is available on the **Workers Free plan**: 10 browser-minutes
per day, 3 concurrent browsers, no card. That is roughly 30–60 page renders a
day — plenty for a fallback that only fires when static reading fails. It is
therefore **in scope**, rationed hard, and never the default path:

- A render is requested only for a page that reached rung 6 with no text.
- The account's 10 minutes are a shared, tracked budget; the DO decrements it
  and refuses further renders when it is spent.
- Renders are capped per crawl (`maxRenderPages`, default 3) and per day.
- If the budget is gone, the page is reported as "needs a browser", not retried
  in a loop.

So the answer to "smart scraping, no money" is: read the free sources first,
and spend the free browser minutes only where nothing else can reach the data.


### Shape

A **pure crawl state machine** lives in `packages/engine`. Given a frontier and
a page's raw input, it returns new frontier entries, extracted page data, and
budget accounting. It performs no I/O. This makes the whole intelligence
testable without a network, and lets the same machine run under a Durable
Object, a test, or a one-shot function.

Around it, thin shells do the I/O: fetching, storing, and scheduling.

```
seed URLs
   │
   ▼
scout/crawl.ts  (pure)  frontier ──► next batch of URLs
   │                                   │
   │                        shell fetches each (robots-checked, SSRF-guarded)
   │                                   │
   ▼                                   ▼
scout/page.ts   (pure)  raw bytes ──► PageDoc { meta, mainText, structured,
   │                                              links, role, signals }
   ▼
scout/site.ts   (pure)  PageDocs ──► SiteModel { pages, entities, relations }
   │                         ▲
   │                         └── AI extracts entities/relations, every one
   │                             citing a crawled page; code validates the cite
   ▼
knowledge base + price list  ──►  the document engine
```

### Modules

All new code is pure functions unless marked *(shell)*.

- `packages/engine/src/scout/urls.ts` — canonicalisation, same-origin test,
  link filtering (skip `mailto:`, `tel:`, `#`, `javascript:`, assets, logout,
  cart, session IDs), robots.txt parsing (`robots-parser`), and the SSRF guard
  reusing `isPrivateAddress`.
- `packages/engine/src/scout/dom.ts` — parse HTML with `linkedom`; a small
  helper layer over CSS selectors.
- `packages/engine/src/scout/page.ts` — `readPage(html, url)`: title, meta,
  OpenGraph, JSON-LD, microdata, canonical, language, main content via
  `@mozilla/readability`, contact details, logo candidates (icon, `og:image`,
  `<img>` in header/nav, inline SVG, base64 data-URI in scripts), colours
  (`theme-color`, CSS custom properties, dominant inline-style colours), fonts
  (Google Fonts links, `font-family`), links, and a **page role** classifier.
- `packages/engine/src/scout/scripts.ts` — mine inline `<script>` bodies for
  embedded JSON and data (A), and detect candidate data endpoints (B).
- `packages/engine/src/scout/crawl.ts` — the pure frontier machine: which URLs
  to fetch next, dedupe, depth, budget, politeness delay accounting.
- `packages/engine/src/scout/render.ts` — *(shell)* the browser adapter:
  given a URL, return rendered HTML through Cloudflare Browser Rendering, with
  the daily budget checked before every call and decremented after.
- `packages/engine/src/scout/site.ts` — assemble `PageDoc[]` into a `SiteModel`:
  merge brand signals, build the page graph (which page links to which), and
  the entity/relationship graph.
- `packages/engine/src/scout/extract_entities.ts` — the AI step. Sends the
  cleaned page text (not raw HTML) to the existing `AgentProvider`, asks for
  entities and relations as JSON with a `sourceUrl` on every one; code then
  drops any entity whose `sourceUrl` is not in the crawled set.
- `packages/engine/src/scout/types.ts` — `PageDoc`, `SiteModel`, `Entity`,
  `Relation`, `PageRole`, `CrawlBudget`.
- *(shell)* `apps/api/src/scout/job.ts` — the Durable Object: holds the
  frontier, runs one batch per invocation, schedules the next via an alarm,
  reuses state between batches.
- *(shell)* `apps/api/src/scout/store.ts` — persist `SiteModel`, entities, and
  price-list entries (D1/Postgres, `org_id`-scoped).
- *(shell)* `apps/api/src/index.ts` — REST: start a crawl, poll status, read the
  model, apply prices.
- *(shell)* `apps/api/src/mcp.ts` — expose `scout.crawl` and `scout.model`.
- *(shell)* `apps/api/src/agent/tools.ts` — agent tools `site.crawl`,
  `site.entities`, `pricelist.import`.

### Page roles

A small, code-side classifier assigns each page a role from its URL, title,
headings, and structured data: `home`, `about`, `services`, `products`,
`pricing`, `contact`, `blog`, `legal`, `other`. Roles steer which pages the
crawler prioritises (home → services/products/pricing → contact → about) and
which text is sent to entity extraction.

### Entities and relationships

An **entity** is `{ type, name, attributes, sourceUrl, confidence }` where
`type ∈ {service, product, category, price, location, person, contact, brand}`.
A **relationship** is `{ from, to, kind, sourceUrl }` where `kind ∈ {has_price,
in_category, offers, located_at, works_at, part_of, mentions}`.

The model proposes entities and relations from the cleaned text. Code then:

1. drops any entity or relation whose `sourceUrl` is not a crawled page;
2. merges duplicates (same type + normalised name) and unions their attributes;
3. attaches price entities to the price list as `{ description, uom, unitPrice,
   currency, sourceUrl }`;
4. records the page graph (which page links to which) as `mentions` relations.

Numbers are never invented. A price entity must quote a currency-bearing string
found on the page; a price the model makes up has no citation and is dropped.

### Budgets and politeness

Defaults, all overridable per job:

| Knob | Default | Why |
|---|---|---|
| `maxPages` | 60 | Bounds cost and time |
| `maxDepth` | 3 | Home → section → detail is enough |
| `sameOrigin` | true | Never wander to other sites |
| `delayMs` | 800 | One request well under a second apart |
| `respectRobots` | true | Non-negotiable |
| `maxPageBytes` | 400 KB | Matches the existing scraper cap |
| `timeoutMs` | 15 000 per page | Give up rather than hang |
| `maxRenderPages` | 3 per crawl | Rations the free browser minutes |
| `renderSeconds` | 20 s/day soft | Leaves room for the next crawl |

If `robots.txt` disallows a path, it is skipped. If a host returns 429/503, the
crawl backs off and stops. If the budget runs out, the crawl ends **partial**,
not failed — the model says what it saw and what it did not.

### Decisions the design settles

**Storage of page text.** `site_pages` keeps the cleaned text, not just a hash.
The knowledge base the agent reads is built from that text, and an entity with
no text behind it cannot be explained or re-checked. Raw HTML is still dropped.
The column is capped (32 KB per page, truncated with a marker); a page longer
than that is rare and the head carries the meaning. A `text_hash` supports
change detection on a later re-crawl without re-reading the body.

**Price landing: a staging list.** Discovered prices go into a price list named
"From your website" with `is_active = false`, so the audit — which compares
against *active* lists — ignores it until the owner approves. This is the
"staging area" the owner review implies, and it needs no new table: a list, its
items, and a provenance column. `price_items` gains `source_url` and
`source_job_id` (nullable, additive) so every discovered price can be traced to
the page it came from. Currency comes from the list, as it does today; if a
crawl sees more than one currency, it creates one staging list per currency
rather than guessing a conversion. Approving a staging list flips `is_active`
and is a gated agent action.

**LLM extraction budget.** Entity extraction runs **only** on pages that reach
rung 5, and at most `maxAiPages` (default 12) per crawl. Pages are batched two
to a call. Extraction uses the existing `AgentProvider` chain (Gemini → Groq →
text protocol), so it costs nothing beyond the keys already configured. A crawl
that never reaches rung 5 makes no model calls at all. The crawl report states
how many pages were read by code versus by the model.

**One Durable Object per org.** Not per crawl. A single DO per org serialises
that org's crawls, which is what enforces politeness to any one host and gives
a natural place to hold the org's crawl quota. A crawl is a record inside the
DO, so an org can queue several and they run one after another. The DO id is
derived from `org_id` (`env.SCOUT.idFromName(orgId)`).

**Per-org crawl quota.** The 100k/day request budget is shared by the whole
Worker, so a crawl quota is required or one tenant can starve the API. A
`scout_pages_per_month` column is added to `plans` (free: 300, pro: 5 000,
agency: null/unlimited), enforced at the start-crawl route exactly like
`consumeDocument`. When an org's quota or the Worker's daily budget is spent,
new crawls are refused with a clear message; in-flight crawls finish.

### Running it on Workers

One **Durable Object per org**, SQLite-backed (available on the free plan):

- Holds the frontier, the visited set, the accumulated `PageDoc`s, and the
  budget counters in DO SQLite.
- Each **alarm** processes one batch (a few pages), then re-schedules itself
  with a delay for politeness. Wall-clock waiting does not consume CPU.
- A page's parse happens inside the invocation; anything heavier than one page
  is spread across alarms. This keeps every invocation near the 10 ms CPU line.
- One DO per org serialises that org's crawls, which is also what keeps us
  polite to any one host. Additional crawls queue behind the running one.
- On completion the DO writes the `SiteModel` to Postgres and marks the job done.

The DO is the only new infrastructure. It is free, and it solves sequencing,
politeness, and progress in one place.

### Data model

New tables (migration `0013_scout.sql`, additive and idempotent like the rest):

- `scout_jobs` — `id, org_id, seed_urls, status, budget, pages_done, pages_ai,
  error, started_at, finished_at`.
- `site_pages` — `id, org_id, job_id, url, role, title, language, text,
  text_hash, fetched_at` (cleaned text, no raw HTML).
- `site_entities` — `id, org_id, job_id, type, name, attributes jsonb,
  source_url, confidence`.
- `site_relations` — `id, org_id, job_id, from_entity, to_entity, kind,
  source_url`.

Plus, additive:

- `price_items` gains `source_url`, `source_job_id` (nullable).
- `plans` gains `scout_pages_per_month` (free 300, pro 5 000, agency null).

Every new table carries `org_id` and gets the same RLS policy as migration 0010.

### Integration with the document engine

- **Price list.** Discovered `price` entities become price-list rows, so
  `NOT_IN_PRICELIST` and `PRICE_MISMATCH` start working from real data.
- **Agent.** New tools let the agent crawl on request ("اعمل لي عرض سعر لموقعهم"),
  list what it found, and import prices — all through the existing gated-action
  machinery for anything that writes.
- **MCP.** `scout.crawl` and `scout.model` are exposed so external agents can
  drive a crawl.
- **Brand kit.** `SiteModel.brand` supersedes the single-page result and can be
  applied through the existing `POST /brands/ingest` merge, which already only
  fills gaps the user did not set.

### Failure modes, stated plainly

- **JS-only page with no embedded data and no reachable API** → rung 6: the
  page is rendered in the browser if the daily minutes allow. If they do not,
  it is recorded with `role: other` and the model reports it as *"needs a
  browser; daily budget spent"*.
- **Site blocks us (403/429)** → crawl stops; the job reports the block.
- **Huge site** → budget ends the crawl partial; the report says how much was
  seen.
- **Non-HTML content** → skipped by content type.
- **Private or internal address** → refused by the SSRF guard before any fetch.
- **Browser minutes exhausted** → renders stop for the day; the crawl finishes
  with what it has and says so.

## What's left to the builder

- Exact CSS selector heuristics for each page role, and the logo-candidate
  ranking (prefer a real logo over `og:image`, prefer SVG/data-URI over raster).
- The entity-extraction prompt and its JSON schema, and the price-table
  detector's column heuristics.
- The precise alarm cadence and batch size that keeps invocations under budget
  on the free plan; this needs measurement against real sites.
- The daily browser-minute accounting: where the counter lives (DO storage) and
  how it is shared across an org's crawls and across the account.
- The UI for starting a crawl and reviewing what was found.

## Deferred (explicitly not in v1)

- Incremental re-crawl and change detection between runs (`text_hash` is stored
  for this).
- Per-page embeddings / semantic search over the knowledge base.
- Non-Latin crawls beyond Arabic and English.
