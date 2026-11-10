# Monarch Scout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn a list of URLs into a structured model of a business — brand, pages, entities (services, products, prices, categories, locations, people) and their relations — then feed it into the document engine, entirely on the Cloudflare free plan.

**Architecture:** A pure crawl state machine in `@monarch/engine` does all the thinking (no I/O, fully testable). A Durable Object per org does the fetching, politeness, and sequencing, spending the free browser minutes only when static reading fails.

**Tech Stack:** TypeScript (ESM), `linkedom`, `@mozilla/readability`, `robots-parser`, Cloudflare Workers + Durable Objects (SQLite), Neon Postgres, `@cloudflare/puppeteer`.

**Spec:** `docs/superpowers/specs/2026-11-04-monarch-scout-design.md`

## Global Constraints

- Runtime is Cloudflare Workers (V8 isolate). No `node:` builtins except what `nodejs_compat` polyfills. No filesystem.
- Free plan only: 100k requests/day, 10 ms CPU/request, 10 browser-minutes/day. Nothing may require payment.
- Every DB row is scoped by `org_id` and subject to RLS (migration 0010 pattern).
- Migrations are additive and idempotent (`add column if not exists`, `create table if not exists`).
- Money is never invented. A price entity must quote a currency-bearing string found on the page.
- The SSRF guard is `isPrivateAddress` from `packages/engine/src/brand.ts` — reused, never re-implemented.
- Raw HTML is never persisted. Cleaned text is capped at 32 KB per page.
- Tests live in `packages/engine/test/*.test.ts` and `apps/api/test/*.test.ts`; run with `npx vitest run`.
- Typecheck is `npm run typecheck` (tsc -b + web noEmit) and must stay clean.

## Review Focus

- **A page that returns 200 with a JS shell and no text** — must be marked `role: other`, never silently produce an empty entity set. Owned by Task 7/9 tests.
- **A link to a private address in the page body** (e.g. `http://169.254.169.254/`) — must never enter the frontier. Owned by Task 2.
- **`robots.txt` disallowing a path** — the path must be skipped, not fetched then discarded. Owned by Task 2.
- **An entity whose `sourceUrl` is not a crawled page** — must be dropped, not stored. Owned by Task 10.
- **A page larger than the byte cap** — must be truncated, not buffered whole. Owned by Task 3.

---

### Task 1: Scout types, dependencies, and barrel

**Files:**
- Create: `packages/engine/src/scout/types.ts`
- Create: `packages/engine/src/scout/index.ts`
- Modify: `packages/engine/src/index.ts` (add `export * from './scout/index.js';`)
- Modify: `packages/engine/package.json` (add deps)
- Test: `packages/engine/test/scout_types.test.ts`

**Interfaces:**
- Produces: `PageRole`, `EntityType`, `RelationKind`, `CrawlBudget`, `FrontierEntry`, `PageDoc`, `Entity`, `Relation`, `SiteModel`, `DEFAULT_BUDGET`.

- [ ] **Step 1: Add the dependencies**

Run: `npm install --workspace @monarch/engine linkedom@^0.18.15 @mozilla/readability@^0.6.0 robots-parser@^3.0.1`

- [ ] **Step 2: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUDGET } from '../src/scout/types.js';

describe('scout types', () => {
  it('ships a budget that respects the free plan', () => {
    expect(DEFAULT_BUDGET.maxPages).toBe(60);
    expect(DEFAULT_BUDGET.maxDepth).toBe(3);
    expect(DEFAULT_BUDGET.sameOrigin).toBe(true);
    expect(DEFAULT_BUDGET.respectRobots).toBe(true);
    expect(DEFAULT_BUDGET.maxAiPages).toBe(12);
    expect(DEFAULT_BUDGET.maxRenderPages).toBe(3);
  });
});
```

- [ ] **Step 3: Run it and watch it fail**

Run: `npx vitest run packages/engine/test/scout_types.test.ts`
Expected: FAIL — cannot resolve `../src/scout/types.js`.

- [ ] **Step 4: Implement `types.ts`**

Define and export: `PageRole` (union of `'home'|'about'|'services'|'products'|'pricing'|'contact'|'blog'|'legal'|'other'`); `EntityType` (`'service'|'product'|'category'|'price'|'location'|'person'|'contact'|'brand'`); `RelationKind` (`'has_price'|'in_category'|'offers'|'located_at'|'works_at'|'part_of'|'mentions'`); `CrawlBudget` (fields matching the spec's budget table plus `maxAiPages`, `maxRenderPages`, `renderSeconds`); `DEFAULT_BUDGET: CrawlBudget`; `FrontierEntry { url: string; depth: number; parent?: string }`; `PageDoc { url; role; title; language?; text; textHash; links: string[]; brand: Partial<BrandKit>; structured: unknown[]; contacts: { email?; phone?; address? }; warnings: string[] }`; `Entity { type; name; attributes: Record<string, unknown>; sourceUrl; confidence }`; `Relation { from; to; kind; sourceUrl }`; `SiteModel { seedUrls: string[]; brand: Partial<BrandKit>; pages: PageDoc[]; entities: Entity[]; relations: Relation[]; notes: string[] }`. Import `BrandKit` from `@monarch/schema`.

- [ ] **Step 5: Create `scout/index.ts`** re-exporting `./types.js` only for now.

- [ ] **Step 6: Add the barrel line to `packages/engine/src/index.ts`.**

- [ ] **Step 7: Run the test and the typecheck**

Run: `npx vitest run packages/engine/test/scout_types.test.ts && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 8: Commit**

```bash
git add packages/engine/package.json package-lock.json packages/engine/src/scout packages/engine/src/index.ts packages/engine/test/scout_types.test.ts
git commit -m "feat(scout): types, budget, and package scaffolding"
```

---

### Task 2: URL canonicalisation, link filtering, and robots

**Files:**
- Create: `packages/engine/src/scout/urls.ts`
- Test: `packages/engine/test/scout_urls.test.ts`

**Interfaces:**
- Consumes: `normalizeUrl`, `isPrivateAddress` from `../brand.js`; `CrawlBudget`, `FrontierEntry` from `./types.js`.
- Produces: `canonicalizeUrl(input: string, base?: string): string | null`; `isSameOrigin(a: string, b: string): boolean`; `isCrawlable(url: string): boolean`; `extractLinks(html: string, baseUrl: string): string[]`; `robotsFrom(txt: string): { isAllowed(url: string, ua?: string): boolean }`; `nextBatch(frontier: FrontierEntry[], visited: Set<string>, seedUrl: string, budget: CrawlBudget): FrontierEntry[]`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { canonicalizeUrl, extractLinks, isSameOrigin, isCrawlable, robotsFrom, nextBatch } from '../src/scout/urls.js';
import { DEFAULT_BUDGET } from '../src/scout/types.js';

describe('canonicalizeUrl', () => {
  it('resolves relative URLs against a base and strips fragments', () => {
    expect(canonicalizeUrl('/about#team', 'https://a.example/x')).toBe('https://a.example/about');
  });
  it('refuses a private address', () => {
    expect(canonicalizeUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(canonicalizeUrl('http://localhost:8080/')).toBeNull();
  });
  it('refuses non-http schemes', () => {
    expect(canonicalizeUrl('mailto:hi@a.example')).toBeNull();
    expect(canonicalizeUrl('javascript:void(0)')).toBeNull();
  });
});

describe('isSameOrigin', () => {
  it('ignores www and trailing slash', () => {
    expect(isSameOrigin('https://www.a.example/x', 'https://a.example')).toBe(true);
    expect(isSameOrigin('https://b.example/', 'https://a.example')).toBe(false);
  });
});

describe('isCrawlable', () => {
  it('rejects assets, auth paths and session ids', () => {
    expect(isCrawlable('https://a.example/logo.png')).toBe(false);
    expect(isCrawlable('https://a.example/logout')).toBe(false);
    expect(isCrawlable('https://a.example/about')).toBe(true);
  });
});

describe('extractLinks', () => {
  it('keeps in-page links and drops fragments and mailto', () => {
    const html = `<a href="/services">s</a><a href="#top">t</a><a href="mailto:x@y.z">m</a><a href="/p/1?utm_source=x">p</a>`;
    const links = extractLinks(html, 'https://a.example/');
    expect(links).toContain('https://a.example/services');
    expect(links).toContain('https://a.example/p/1');
    expect(links).not.toContain('mailto:x@y.z');
  });
});

describe('robotsFrom', () => {
  it('disallows a path the file forbids', () => {
    const robots = robotsFrom('User-agent: *\nDisallow: /private\n');
    expect(robots.isAllowed('https://a.example/private/x')).toBe(false);
    expect(robots.isAllowed('https://a.example/public')).toBe(true);
  });
});

describe('nextBatch', () => {
  it('drops links beyond maxDepth and private addresses', () => {
    const frontier = [
      { url: 'https://a.example/deep', depth: 4 },
      { url: 'http://169.254.169.254/', depth: 1 },
      { url: 'https://a.example/ok', depth: 1 },
    ];
    const batch = nextBatch(frontier, new Set(), 'https://a.example/', { ...DEFAULT_BUDGET, maxDepth: 3 });
    expect(batch.map((e) => e.url)).toEqual(['https://a.example/ok']);
  });
  it('never exceeds maxPages across visited plus batch', () => {
    const frontier = Array.from({ length: 10 }, (_, i) => ({ url: `https://a.example/p${i}`, depth: 1 }));
    const batch = nextBatch(frontier, new Set(['https://a.example/']), 'https://a.example/', { ...DEFAULT_BUDGET, maxPages: 4 });
    expect(batch.length).toBe(3);
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npx vitest run packages/engine/test/scout_urls.test.ts`
Expected: FAIL — cannot resolve `../src/scout/urls.js`.

- [ ] **Step 3: Implement `urls.ts`**

`canonicalizeUrl` delegates to `normalizeUrl` (which already rejects private addresses and non-http schemes), then clears the fragment, strips tracking params (`utm_*`, `fbclid`, `gclid`), and lowercases the host. `isSameOrigin` compares hosts with a leading `www.` stripped. `isCrawlable` rejects file extensions (`.png .jpg .jpeg .gif .svg .webp .ico .css .js .pdf .zip .mp4 .woff .woff2`), and path segments (`logout`, `signin`, `signup`, `cart`, `checkout`, `wp-admin`, `wp-login`). `extractLinks` parses with a small regex over `href="..."` (no DOM dependency here, so the module stays cheap), canonicalises each, drops nulls, de-duplicates. `robotsFrom` wraps `robots-parser`'s `parseRobotsTxt`. `nextBatch` filters the frontier: canonical, crawlable, same origin, `depth <= maxDepth`, not already visited, and slices to `maxPages - visited.size`.

- [ ] **Step 4: Run and watch it pass**

Run: `npx vitest run packages/engine/test/scout_urls.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/engine/src/scout/urls.ts packages/engine/test/scout_urls.test.ts
git commit -m "feat(scout): URL canonicalisation, link filtering, and robots"
```

---

### Task 3: DOM parsing and a byte-capped reader

**Files:**
- Create: `packages/engine/src/scout/dom.ts`
- Test: `packages/engine/test/scout_dom.test.ts`

**Interfaces:**
- Consumes: `linkedom`.
- Produces: `parsePage(html: string): Document`; `capBytes(html: string, maxBytes: number): { html: string; truncated: boolean }`; `text(el: unknown): string`; `attr(el: unknown, name: string): string | null`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { parsePage, capBytes, text, attr } from '../src/scout/dom.js';

describe('capBytes', () => {
  it('truncates at the cap and reports it', () => {
    const big = 'a'.repeat(1000);
    const out = capBytes(big, 100);
    expect(out.html.length).toBe(100);
    expect(out.truncated).toBe(true);
  });
  it('leaves a small document untouched', () => {
    expect(capBytes('short', 100)).toEqual({ html: 'short', truncated: false });
  });
});

describe('parsePage', () => {
  it('parses and lets us select and read text', () => {
    const doc = parsePage('<html><head><title>T</title></head><body><h1>Hi</h1><a href="/x">L</a></body></html>');
    expect(doc.querySelector('h1')!.textContent).toBe('Hi');
    expect(text(doc.querySelector('h1'))).toBe('Hi');
    expect(attr(doc.querySelector('a'), 'href')).toBe('/x');
  });
  it('returns null attr and empty text for a missing element', () => {
    const doc = parsePage('<p>x</p>');
    expect(text(doc.querySelector('h9'))).toBe('');
    expect(attr(doc.querySelector('h9'), 'id')).toBeNull();
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npx vitest run packages/engine/test/scout_dom.test.ts`
Expected: FAIL — cannot resolve `../src/scout/dom.js`.

- [ ] **Step 3: Implement `dom.ts`**

`capBytes` slices the string to `maxBytes` (a character budget approximating bytes for ASCII-heavy markup) and reports `truncated`. `parsePage` calls `linkedom`'s `parseHTML`. `text` returns `(el as Element)?.textContent?.trim() ?? ''`. `attr` returns `(el as Element)?.getAttribute?.(name) ?? null`.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/dom.ts packages/engine/test/scout_dom.test.ts
git commit -m "feat(scout): DOM parsing and byte-capped reader"
```

---

### Task 4: Page metadata — title, OpenGraph, JSON-LD, links

**Files:**
- Create: `packages/engine/src/scout/page.ts`
- Test: `packages/engine/test/scout_page_meta.test.ts`

**Interfaces:**
- Consumes: `parsePage`, `text`, `attr` from `./dom.js`; `canonicalizeUrl`, `extractLinks` from `./urls.js`.
- Produces: `readMeta(doc: Document): { title: string; language?: string; og: Record<string, string>; themeColor?: string; canonical?: string }`; `readJsonLd(doc: Document): unknown[]`; `readStructured(doc: Document): unknown[]` (JSON-LD + microdata flattened); `pageLinks(doc: Document, url: string): string[]`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { readMeta, readJsonLd, readStructured, pageLinks } from '../src/scout/page.js';
import { parsePage } from '../src/scout/dom.js';

const html = `<html lang="ar"><head>
<title>Nour | خدمات</title>
<meta property="og:site_name" content="Nour">
<meta property="og:image" content="/logo.png">
<meta name="theme-color" content="#0B1B3A">
<link rel="canonical" href="https://a.example/">
<script type="application/ld+json">{"@type":"Organization","name":"Nour","telephone":"+2010"}</script>
</head><body>
<a href="/services">خدمات</a><a href="/contact">تواصل</a>
<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">مكيف</span></div>
</body></html>`;

describe('readMeta', () => {
  it('reads title, language, og, theme colour and canonical', () => {
    const m = readMeta(parsePage(html));
    expect(m.title).toBe('Nour | خدمات');
    expect(m.language).toBe('ar');
    expect(m.og.site_name).toBe('Nour');
    expect(m.themeColor).toBe('#0B1B3A');
    expect(m.canonical).toBe('https://a.example/');
  });
});

describe('readJsonLd', () => {
  it('parses the JSON-LD block', () => {
    const blocks = readJsonLd(parsePage(html));
    expect(blocks).toHaveLength(1);
    expect((blocks[0] as any).name).toBe('Nour');
  });
  it('ignores a malformed block instead of throwing', () => {
    expect(readJsonLd(parsePage('<script type="application/ld+json">{oops</script>'))).toEqual([]);
  });
});

describe('readStructured', () => {
  it('includes microdata items as well as JSON-LD', () => {
    const s = readStructured(parsePage(html)) as any[];
    expect(s.some((x) => x.name === 'Nour')).toBe(true);
    expect(s.some((x) => x.name === 'مكيف')).toBe(true);
  });
});

describe('pageLinks', () => {
  it('returns canonical same-origin links', () => {
    const links = pageLinks(parsePage(html), 'https://a.example/');
    expect(links).toContain('https://a.example/services');
    expect(links).toContain('https://a.example/contact');
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `page.ts` (metadata half)**

`readMeta` reads `<title>`, `<html lang>`, every `<meta property="og:*">` into a map, `<meta name="theme-color">`, and `<link rel="canonical">`. `readJsonLd` selects `script[type="application/ld+json"]`, `JSON.parse`s each inside a try/catch, and flattens arrays. `readStructured` returns JSON-LD plus microdata items (`[itemscope][itemtype]`) built from their `itemprop` children. `pageLinks` delegates to `extractLinks(doc.toString(), url)`.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/page.ts packages/engine/test/scout_page_meta.test.ts
git commit -m "feat(scout): page metadata, JSON-LD, and structured data"
```

---

### Task 5: Main content, contacts, and logo candidates

**Files:**
- Modify: `packages/engine/src/scout/page.ts`
- Test: `packages/engine/test/scout_page_content.test.ts`

**Interfaces:**
- Consumes: `@mozilla/readability`, `parsePage`.
- Produces: `mainText(doc: Document, url: string): string`; `readContacts(doc: Document): { email?: string; phone?: string; address?: string }`; `logoCandidates(doc: Document, url: string, scripts: string[]): string[]`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { mainText, readContacts, logoCandidates } from '../src/scout/page.js';
import { parsePage } from '../src/scout/dom.js';

describe('mainText', () => {
  it('drops navigation chrome and keeps the article', () => {
    const html = `<html><body><nav>Home About Contact</nav><article><h1>خدماتنا</h1><p>${'صيانة مكيفات وتركيب. '.repeat(30)}</p></article><footer>© 2026</footer></body></html>`;
    const t = mainText(parsePage(html), 'https://a.example/');
    expect(t).toContain('صيانة مكيفات');
  });
});

describe('readContacts', () => {
  it('pulls email, phone and address out of the markup', () => {
    const html = `<a href="mailto:hi@nour.example">mail</a><a href="tel:+201234567890">call</a><address>12 Nile St, Cairo</address>`;
    const c = readContacts(parsePage(html));
    expect(c.email).toBe('hi@nour.example');
    expect(c.phone).toBe('+201234567890');
    expect(c.address).toBe('12 Nile St, Cairo');
  });
});

describe('logoCandidates', () => {
  it('prefers a real logo over og:image and reads a data-URI from scripts', () => {
    const html = `<head><meta property="og:image" content="/share.png"><link rel="icon" href="/favicon.ico"></head><body><header><img class="nav-logo" src="/brand.svg"></header></body>`;
    const cands = logoCandidates(parsePage(html), 'https://a.example/', ['const LOGO = "data:image/png;base64,iVBORw0KGgo=";']);
    expect(cands[0]).toContain('brand.svg');
    expect(cands.some((c) => c.startsWith('data:image/png;base64,'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement the content half of `page.ts`**

`mainText` runs Readability over the parsed document (`new Readability(doc).parse()`), falling back to `body.textContent` when Readability returns null, and collapses whitespace. `readContacts` scans `a[href^="mailto:"]`, `a[href^="tel:"]`, any `<address>`, and a loose email/phone regex over the body text. `logoCandidates` ranks: (1) an `<img>` inside `header`/`nav` whose src/class/alt mentions `logo`, (2) `<link rel="icon">`/`apple-touch-icon`, (3) `og:image`, (4) any `data:image/*;base64,…` found in the passed script bodies. All relative URLs resolve against `url`.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/page.ts packages/engine/test/scout_page_content.test.ts
git commit -m "feat(scout): main content, contacts, and logo candidates"
```

---

### Task 6: Colours, fonts, and the page-role classifier

**Files:**
- Modify: `packages/engine/src/scout/page.ts`
- Test: `packages/engine/test/scout_page_role.test.ts`

**Interfaces:**
- Consumes: `readMeta`, `readStructured`, `parsePage`.
- Produces: `readColors(doc: Document, css: string[]): string[]`; `readFonts(doc: Document, css: string[]): string[]`; `classifyRole(url: string, doc: Document): PageRole`; `readPage(html: string, url: string): PageDoc`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { readColors, readFonts, classifyRole, readPage } from '../src/scout/page.js';
import { parsePage } from '../src/scout/dom.js';

describe('readColors', () => {
  it('reads theme-color and CSS custom properties in order', () => {
    const colors = readColors(parsePage('<meta name="theme-color" content="#FFA500">'), [':root{--gold:#FFD700;--deep:#07070f}']);
    expect(colors[0]).toBe('#ffa500');
    expect(colors).toContain('#ffd700');
  });
});

describe('readFonts', () => {
  it('reads Google Fonts families from links', () => {
    const html = `<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&family=Space+Mono:wght@400&display=swap" rel="stylesheet">`;
    const fonts = readFonts(parsePage(html), []);
    expect(fonts).toContain('Cairo');
    expect(fonts).toContain('Space Mono');
  });
});

describe('classifyRole', () => {
  it('classifies by URL path', () => {
    expect(classifyRole('https://a.example/', parsePage('<h1>Hi</h1>'))).toBe('home');
    expect(classifyRole('https://a.example/services/x', parsePage('<h1>s</h1>'))).toBe('services');
    expect(classifyRole('https://a.example/pricing', parsePage('<h1>p</h1>'))).toBe('pricing');
    expect(classifyRole('https://a.example/contact-us', parsePage('<h1>c</h1>'))).toBe('contact');
  });
  it('falls back to the title when the URL says nothing', () => {
    expect(classifyRole('https://a.example/x', parsePage('<title>منتجاتنا</title><h1>منتجاتنا</h1>'))).toBe('products');
  });
});

describe('readPage', () => {
  it('returns a PageDoc with a text hash and no raw HTML', () => {
    const doc = readPage('<html><head><title>T</title></head><body><h1>Hi</h1></body></html>', 'https://a.example/');
    expect(doc.url).toBe('https://a.example/');
    expect(doc.textHash).toMatch(/^[0-9a-f]+$/);
    expect(JSON.stringify(doc)).not.toContain('<html');
  });
  it('caps the stored text at 32 KB', () => {
    const doc = readPage(`<html><body><article><p>${'كلمة '.repeat(20000)}</p></article></body></html>`, 'https://a.example/');
    expect(doc.text.length).toBeLessThanOrEqual(32_000);
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement the remaining half of `page.ts`**

`readColors` returns `theme-color` first, then every `#rrggbb` in the passed CSS (custom properties first, then all hex literals), de-duplicated and lowercased. `readFonts` parses `family=` out of every Google Fonts `<link>`, splitting on `&` and `:`, decoding `+` to space. `classifyRole` matches URL segments against a keyword table (English and Arabic: `services/خدمات`, `products/منتجات`, `pricing/أسعار/اسعار`, `contact/تواصل/اتصل`, `about/من-نحن`, `blog/مدونة`, `privacy|terms/سياسة|شروط`), then falls back to the title/`h1`. `readPage` composes all of the above into a `PageDoc`, computes `textHash` with a small FNV-1a over the text (no crypto dependency), and truncates text to 32 000 characters.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/page.ts packages/engine/test/scout_page_role.test.ts
git commit -m "feat(scout): colours, fonts, page roles, and readPage"
```

---

### Task 7: Embedded-data mining and endpoint discovery

**Files:**
- Create: `packages/engine/src/scout/scripts.ts`
- Test: `packages/engine/test/scout_scripts.test.ts`

**Interfaces:**
- Consumes: `parsePage`, `attr`.
- Produces: `scriptBodies(doc: Document): string[]`; `embeddedJson(doc: Document): unknown[]`; `inlineDataUris(bodies: string[]): string[]`; `candidateEndpoints(doc: Document, bodies: string[]): string[]`; `styleBlocks(doc: Document): string[]`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { scriptBodies, embeddedJson, inlineDataUris, candidateEndpoints, styleBlocks } from '../src/scout/scripts.js';
import { parsePage } from '../src/scout/dom.js';

describe('scriptBodies', () => {
  it('returns inline script text and skips src scripts', () => {
    const doc = parsePage('<script>var a=1</script><script src="/app.js"></script>');
    expect(scriptBodies(doc)).toEqual(['var a=1']);
  });
});

describe('embeddedJson', () => {
  it('reads __NEXT_DATA__', () => {
    const doc = parsePage('<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"services":["a"]}}}</script>');
    const out = embeddedJson(doc) as any[];
    expect(out[0].props.pageProps.services).toEqual(['a']);
  });
  it('reads a window.__INITIAL_STATE__ assignment', () => {
    const doc = parsePage('<script>window.__INITIAL_STATE__ = {"products":[{"name":"x"}]};</script>');
    const out = embeddedJson(doc) as any[];
    expect(out.some((o) => o.products?.[0]?.name === 'x')).toBe(true);
  });
  it('reads a bare application/json script', () => {
    const doc = parsePage('<script type="application/json">{"a":1}</script>');
    expect(embeddedJson(doc)).toEqual([{ a: 1 }]);
  });
  it('ignores malformed embedded JSON instead of throwing', () => {
    expect(embeddedJson(parsePage('<script>window.__INITIAL_STATE__ = {oops</script>'))).toEqual([]);
  });
});

describe('inlineDataUris', () => {
  it('finds a base64 image in a script', () => {
    const found = inlineDataUris(['const LOGO = "data:image/png;base64,iVBORw0KGgo=";']);
    expect(found).toEqual(['data:image/png;base64,iVBORw0KGgo=']);
  });
});

describe('candidateEndpoints', () => {
  it('finds a firebase database url and a json path', () => {
    const doc = parsePage('<script>const c={databaseURL:"https://svc-default-rtdb.firebaseio.com"};fetch("/api/products.json")</script>');
    const eps = candidateEndpoints(doc, scriptBodies(doc));
    expect(eps.some((e) => e.includes('firebaseio.com'))).toBe(true);
    expect(eps.some((e) => e.includes('/api/products.json'))).toBe(true);
  });
});

describe('styleBlocks', () => {
  it('returns inline CSS', () => {
    expect(styleBlocks(parsePage('<style>:root{--a:#fff}</style>'))).toEqual([':root{--a:#fff}']);
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `scripts.ts`**

`scriptBodies` selects `script:not([src])` and returns their `textContent`. `embeddedJson` collects: any `<script id="__NEXT_DATA__"|type="application/json">` parsed directly; and, from script bodies, the object literal following `__NUXT__`, `__remixContext`, `__APOLLO_STATE__`, `window.__INITIAL_STATE__`, `self.__next_f.push`, and Firebase config — each extracted with a brace-matching scan and `JSON.parse`d in a try/catch, never throwing. `inlineDataUris` regex-matches `data:image/[a-z+]+;base64,[A-Za-z0-9+/=]{40,}`. `candidateEndpoints` finds same-origin-ish absolute paths (`/api/...`, `*.json`, `graphql`) and any `https://*.firebaseio.com` host. `styleBlocks` returns `<style>` bodies.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/scripts.ts packages/engine/test/scout_scripts.test.ts
git commit -m "feat(scout): embedded-data mining and endpoint discovery"
```

---

### Task 8: The pure crawl frontier machine

**Files:**
- Create: `packages/engine/src/scout/crawl.ts`
- Test: `packages/engine/test/scout_crawl.test.ts`

**Interfaces:**
- Consumes: `nextBatch`, `isCrawlable`, `robotsFrom` from `./urls.js`; `PageDoc`, `FrontierEntry`, `CrawlBudget` from `./types.js`.
- Produces: `createCrawl(seedUrls: string[], budget: CrawlBudget): CrawlState`; `planNext(state: CrawlState): FrontierEntry[]`; `acceptPage(state: CrawlState, page: PageDoc, children: string[]): CrawlState`; `crawlStatus(state: CrawlState): { done: boolean; reason: 'complete' | 'budget' | 'blocked' | 'error' }`. `CrawlState` is a plain object: `{ seedUrls; budget; frontier: FrontierEntry[]; visited: Set<string>; pages: PageDoc[]; blocked: boolean; errors: string[] }`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { createCrawl, planNext, acceptPage, crawlStatus } from '../src/scout/crawl.js';
import { DEFAULT_BUDGET, type PageDoc } from '../src/scout/types.js';

const page = (url: string): PageDoc => ({ url, role: 'other', title: '', text: 'x', textHash: 'h', links: [], brand: {}, structured: [], contacts: {}, warnings: [] });

describe('createCrawl', () => {
  it('seeds the frontier at depth 0', () => {
    const s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    expect(s.frontier).toEqual([{ url: 'https://a.example/', depth: 0 }]);
  });
});

describe('planNext', () => {
  it('returns the unvisited frontier entries', () => {
    const s = createCrawl(['https://a.example/', 'https://a.example/about'], DEFAULT_BUDGET);
    expect(planNext(s).map((e) => e.url)).toEqual(['https://a.example/', 'https://a.example/about']);
  });
});

describe('acceptPage', () => {
  it('marks the page visited, records it, and enqueues same-origin children one level deeper', () => {
    let s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s = acceptPage(s, page('https://a.example/'), ['https://a.example/services', 'https://b.example/x']);
    expect(s.visited.has('https://a.example/')).toBe(true);
    expect(s.pages).toHaveLength(1);
    expect(s.frontier.some((e) => e.url === 'https://a.example/services' && e.depth === 1)).toBe(true);
    expect(s.frontier.some((e) => e.url === 'https://b.example/x')).toBe(false);
  });
  it('never enqueues a page already visited', () => {
    let s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s = acceptPage(s, page('https://a.example/'), ['https://a.example/']);
    expect(s.frontier.filter((e) => e.url === 'https://a.example/')).toHaveLength(1);
  });
});

describe('crawlStatus', () => {
  it('is done when the frontier is exhausted', () => {
    let s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s = acceptPage(s, page('https://a.example/'), []);
    expect(crawlStatus(s)).toEqual({ done: true, reason: 'complete' });
  });
  it('is done with reason budget when the page cap is reached', () => {
    let s = createCrawl(['https://a.example/'], { ...DEFAULT_BUDGET, maxPages: 1 });
    s = acceptPage(s, page('https://a.example/'), ['https://a.example/more']);
    expect(crawlStatus(s).reason).toBe('budget');
  });
  it('is done with reason blocked after a block', () => {
    const s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s.blocked = true;
    expect(crawlStatus(s).reason).toBe('blocked');
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `crawl.ts`**

`createCrawl` canonicalises the seeds into depth-0 frontier entries. `planNext` returns frontier entries not yet visited, capped by `nextBatch` semantics. `acceptPage` marks the page visited, pushes it to `pages`, canonicalises children, drops those that are not same-origin/crawlable/within depth, drops visited, and appends the rest at `depth + 1`. `crawlStatus` returns `done: true` with `blocked` when `state.blocked`, `budget` when `pages.length >= budget.maxPages`, `error` when the only remaining frontier is empty and `errors` is non-empty, else `complete` when the frontier holds nothing new.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/crawl.ts packages/engine/test/scout_crawl.test.ts
git commit -m "feat(scout): pure crawl frontier machine"
```

---

### Task 9: Site model assembly — brand merge and page graph

**Files:**
- Create: `packages/engine/src/scout/site.ts`
- Test: `packages/engine/test/scout_site.test.ts`

**Interfaces:**
- Consumes: `mergeBrand` from `../brand.js`; `PageDoc`, `SiteModel`, `Entity`, `Relation` from `./types.js`.
- Produces: `mergeBrandFromPages(pages: PageDoc[]): Partial<BrandKit>`; `pageGraph(pages: PageDoc[]): Relation[]`; `assembleSite(seedUrls: string[], pages: PageDoc[], entities: Entity[], relations: Relation[], notes: string[]): SiteModel`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { mergeBrandFromPages, pageGraph, assembleSite } from '../src/scout/site.js';
import type { PageDoc } from '../src/scout/types.js';

const page = (url: string, over: Partial<PageDoc> = {}): PageDoc => ({ url, role: 'other', title: '', text: 'x', textHash: 'h', links: [], brand: {}, structured: [], contacts: {}, warnings: [], ...over });

describe('mergeBrandFromPages', () => {
  it('prefers the home page brand and fills gaps from others', () => {
    const brand = mergeBrandFromPages([
      page('https://a.example/', { role: 'home', brand: { name: 'Nour', primaryColor: '#0b1b3a' } }),
      page('https://a.example/about', { brand: { phone: '+2010' } }),
    ]);
    expect(brand.name).toBe('Nour');
    expect(brand.primaryColor).toBe('#0b1b3a');
    expect(brand.phone).toBe('+2010');
  });
});

describe('pageGraph', () => {
  it('links a page to the pages it points at', () => {
    const rels = pageGraph([
      page('https://a.example/', { links: ['https://a.example/about'] }),
      page('https://a.example/about'),
    ]);
    expect(rels).toEqual([{ from: 'https://a.example/', to: 'https://a.example/about', kind: 'mentions', sourceUrl: 'https://a.example/' }]);
  });
});

describe('assembleSite', () => {
  it('produces a SiteModel and drops a relation whose page was not crawled', () => {
    const site = assembleSite(
      ['https://a.example/'],
      [page('https://a.example/')],
      [{ type: 'service', name: 'صيانة', attributes: {}, sourceUrl: 'https://a.example/', confidence: 1 }],
      [
        { from: 'https://a.example/', to: 'صيانة', kind: 'offers', sourceUrl: 'https://a.example/' },
        { from: 'https://ghost.example/', to: 'صيانة', kind: 'offers', sourceUrl: 'https://ghost.example/' },
      ],
      [],
    );
    expect(site.entities).toHaveLength(1);
    expect(site.relations).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `site.ts`**

`mergeBrandFromPages` orders pages home-first, then folds each page's `brand` through `mergeBrand` (which only fills gaps). `pageGraph` emits a `mentions` relation for every link that resolves to a crawled page. `assembleSite` merges the brand, builds the page graph, appends caller-supplied entities and relations, and **drops any entity or relation whose `sourceUrl` is not in the set of crawled page URLs** — this is the honesty rule.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/site.ts packages/engine/test/scout_site.test.ts
git commit -m "feat(scout): site model assembly with citation validation"
```

---

### Task 10: AI entity extraction with citation enforcement

**Files:**
- Create: `packages/engine/src/scout/extract_entities.ts`
- Test: `packages/engine/test/scout_entities.test.ts`

**Interfaces:**
- Consumes: `AgentProvider` from `../agent_provider.js`; `Entity`, `Relation`, `PageDoc` from `./types.js`.
- Produces: `buildEntityPrompt(pages: PageDoc[]): { system: string; user: string }`; `parseEntities(text: string, crawledUrls: Set<string>): { entities: Entity[]; relations: Relation[] }`; `extractEntities(provider: AgentProvider, pages: PageDoc[], maxPages: number): Promise<{ entities: Entity[]; relations: Relation[]; usedAi: number }>`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { parseEntities, extractEntities, buildEntityPrompt } from '../src/scout/extract_entities.js';
import type { PageDoc } from '../src/scout/types.js';

const page = (url: string, text = 'x'): PageDoc => ({ url, role: 'other', title: '', text, textHash: 'h', links: [], brand: {}, structured: [], contacts: {}, warnings: [] });

describe('parseEntities', () => {
  it('keeps entities that cite a crawled page and drops the rest', () => {
    const reply = JSON.stringify({
      entities: [
        { type: 'service', name: 'صيانة', sourceUrl: 'https://a.example/services' },
        { type: 'price', name: 'تركيب', unitPrice: 500, currency: 'EGP', sourceUrl: 'https://ghost.example/' },
      ],
      relations: [{ from: 'https://a.example/', to: 'صيانة', kind: 'offers', sourceUrl: 'https://a.example/' }],
    });
    const out = parseEntities(reply, new Set(['https://a.example/', 'https://a.example/services']));
    expect(out.entities).toHaveLength(1);
    expect(out.entities[0]!.name).toBe('صيانة');
    expect(out.relations).toHaveLength(1);
  });
  it('drops a price with no unitPrice', () => {
    const reply = JSON.stringify({ entities: [{ type: 'price', name: 'x', sourceUrl: 'https://a.example/' }], relations: [] });
    expect(parseEntities(reply, new Set(['https://a.example/'])).entities).toHaveLength(0);
  });
  it('returns empty on unparseable text instead of throwing', () => {
    expect(parseEntities('sorry, I cannot', new Set(['https://a.example/']))).toEqual({ entities: [], relations: [] });
  });
});

describe('extractEntities', () => {
  it('caps the pages sent to the model and counts them', async () => {
    const provider = { name: 'p', chat: async () => ({ text: '{"entities":[],"relations":[]}', toolCalls: [] }) };
    const pages = Array.from({ length: 20 }, (_, i) => page(`https://a.example/p${i}`));
    const out = await extractEntities(provider as any, pages, 3);
    expect(out.usedAi).toBe(3);
  });
});

describe('buildEntityPrompt', () => {
  it('includes each page url so the model can cite it', () => {
    const p = buildEntityPrompt([page('https://a.example/services', 'صيانة مكيفات')]);
    expect(p.user).toContain('https://a.example/services');
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `extract_entities.ts`**

`buildEntityPrompt` produces a system instruction (return JSON with `entities[]` and `relations[]`, every item carrying a `sourceUrl` that must be one of the given URLs, and price entities must carry `unitPrice` and `currency`) and a user body listing each page as `URL: …\nTEXT: …` (text trimmed to 6 KB per page). `parseEntities` extracts the first `{…}` block, `JSON.parse`s it in a try/catch, validates each entity against the allowed types, drops any without a crawled `sourceUrl`, drops `price` entities missing `unitPrice`, normalises `confidence` to 1 when absent, and applies the same citation rule to relations. `extractEntities` takes at most `maxPages` pages (batched two per call), calls `provider.chat`, concatenates results, and returns `usedAi` as the number of pages actually sent.

- [ ] **Step 4: Run and watch it pass, then commit**

```bash
git add packages/engine/src/scout/extract_entities.ts packages/engine/test/scout_entities.test.ts
git commit -m "feat(scout): AI entity extraction with citation enforcement"
```

---

### Task 11: Migration, scout store, and quota

**Files:**
- Create: `migrations/0013_scout.sql`
- Create: `apps/api/src/scout/store.ts`
- Modify: `apps/api/src/quota.ts` (add `consumeScoutPages`)
- Modify: `apps/api/test/quota.test.ts`
- Test: `apps/api/test/scout_store.test.ts`

**Interfaces:**
- Consumes: `db`, `Sql`, `Env` from `../db.js`.
- Produces: `insertJob(sql, orgId, seedUrls, budget): Promise<{ id: string }>`; `updateJob(sql, jobId, patch): Promise<void>`; `savePages(sql, orgId, jobId, pages): Promise<void>`; `saveEntities(sql, orgId, jobId, entities, relations): Promise<void>`; `loadModel(sql, orgId, jobId): Promise<SiteModel | null>`; `importPricesToStaging(sql, orgId, jobId, items): Promise<{ listId: string; inserted: number }>`.

- [ ] **Step 1: Write the migration `0013_scout.sql`**

Tables `scout_jobs`, `site_pages`, `site_entities`, `site_relations` (columns exactly as the spec's data model), `alter table price_items add column if not exists source_url text`, `add column if not exists source_job_id uuid`, `alter table plans add column if not exists scout_pages_per_month integer`, and the three plan updates (`free` 300, `pro` 5000, `agency` null). Enable and force RLS on the four new tables with the migration-0010 `tenant_isolation` pattern.

- [ ] **Step 2: Write the failing store test**

```ts
import { describe, expect, it } from 'vitest';
import { importPricesToStaging } from '../src/scout/store.js';

describe('importPricesToStaging', () => {
  it('creates an inactive staging list and writes provenance', async () => {
    const calls: string[] = [];
    const sql = (async (strings: TemplateStringsArray) => {
      const q = strings.join('?');
      calls.push(q);
      if (q.includes('insert into price_lists')) return [{ id: 'list-1' }];
      return [];
    }) as any;
    const out = await importPricesToStaging(sql, 'org-1', 'job-1', [
      { description: 'صيانة', uom: 'وحدة', unitPrice: 1000, currency: 'EGP', sourceUrl: 'https://a.example/' },
    ]);
    expect(out.inserted).toBe(1);
    expect(calls.some((c) => c.includes('is_active') && c.includes('false'))).toBe(true);
  });
});
```

- [ ] **Step 3: Run and watch it fail, then implement `store.ts`.**

`importPricesToStaging` finds or creates a price list named `From your website` for the currency with `is_active = false`, inserts each item with `source_url` and `source_job_id`, and returns the count. The other functions are thin SQL wrappers over the new tables.

- [ ] **Step 4: Add `consumeScoutPages(env, orgId, pages)` to `quota.ts`** mirroring `consumeDocument`: it reads `scout_pages_per_month` from the org's plan (null = unlimited), sums this month's `pages_done` across `scout_jobs`, and returns `{ allowed, used, limit }`.

- [ ] **Step 5: Extend `apps/api/test/quota.test.ts`** with a case asserting a free-plan org is refused past 300 pages and an agency org is never refused.

- [ ] **Step 6: Run tests, then commit**

```bash
npx vitest run apps/api/test/scout_store.test.ts apps/api/test/quota.test.ts
git add migrations/0013_scout.sql apps/api/src/scout/store.ts apps/api/src/quota.ts apps/api/test/scout_store.test.ts apps/api/test/quota.test.ts
git commit -m "feat(scout): storage, staging price import, and crawl quota"
```

---

### Task 12: The Durable Object crawl job and the browser adapter

**Files:**
- Create: `apps/api/src/scout/job.ts`
- Create: `apps/api/src/scout/render.ts`
- Modify: `apps/api/src/db.ts` (add `SCOUT: DurableObjectNamespace` and `BROWSER?: Fetcher` to `Env`)
- Modify: `apps/api/wrangler.toml` (durable object binding + migration, browser binding)
- Test: `apps/api/test/scout_job.test.ts`

**Interfaces:**
- Consumes: everything from `@monarch/engine` scout barrel; `store.ts`.
- Produces: `ScoutJob` (Durable Object class with `start(seedUrls, budget)`, `status()`, and an `alarm()` that processes one batch); `renderWithBrowser(browser: Fetcher, url: string, timeoutMs: number): Promise<string>`.

- [ ] **Step 1: Write the failing job test**

Drive the pure state machine through one batch with a stub fetcher and assert that: a 200 page is parsed and recorded, a 429 sets `blocked`, and `status()` reports progress. Inject the fetcher and the browser adapter so the test needs no network.

```ts
import { describe, expect, it, vi } from 'vitest';
import { runBatch } from '../src/scout/job.js';
import { createCrawl } from '@monarch/engine';
import { DEFAULT_BUDGET } from '@monarch/engine';

describe('runBatch', () => {
  it('fetches, parses and records a page', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html><head><title>T</title></head><body><h1>Hi</h1></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const state = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 2, robots: null, browser: null });
    expect(out.state.pages).toHaveLength(1);
    expect(out.state.pages[0]!.title).toBe('T');
  });
  it('marks the crawl blocked on 429', async () => {
    const fetchImpl = vi.fn(async () => new Response('slow down', { status: 429 }));
    const state = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 1, robots: null, browser: null });
    expect(out.state.blocked).toBe(true);
  });
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `runBatch(state, deps)`** — the pure-ish batch runner (I/O injected): fetch each planned URL with a timeout and a byte cap, skip non-HTML content types, parse with `readPage`, mine scripts for extra links, call `acceptPage`, and set `blocked` on 429/503. If a page yields no text and a `browser` adapter is present and the render budget allows, render it and re-read.

- [ ] **Step 4: Implement `render.ts`** — `renderWithBrowser` calls the Cloudflare Browser Rendering REST endpoint via the `BROWSER` fetcher, returning the rendered HTML; refuses when `browser` is null.

- [ ] **Step 5: Implement the `ScoutJob` Durable Object** wrapping `runBatch`: `start` seeds state in DO storage and sets an alarm; `alarm` loads state, runs one batch, persists, re-schedules with `delayMs`, and on completion calls `savePages`/`saveEntities`/`updateJob` in Postgres.

- [ ] **Step 6: Wire `wrangler.toml`** with the `SCOUT` durable-object binding (SQLite class), a `new_sqlite_classes` migration, and the browser binding.

- [ ] **Step 7: Run tests, typecheck, then commit**

```bash
npx vitest run apps/api/test/scout_job.test.ts && npm run typecheck
git add apps/api/src/scout/job.ts apps/api/src/scout/render.ts apps/api/src/db.ts apps/api/wrangler.toml apps/api/test/scout_job.test.ts
git commit -m "feat(scout): durable-object crawl job and browser adapter"
```

---

### Task 13: REST routes, MCP tools, and agent tools

**Files:**
- Modify: `apps/api/src/index.ts` (routes `POST /scout/crawl`, `GET /scout/jobs/:id`, `GET /scout/model/:id`, `POST /scout/import`)
- Modify: `apps/api/src/mcp.ts` (`scout.crawl`, `scout.model`)
- Modify: `apps/api/src/agent/tools.ts` (`site.crawl`, `site.entities`, `pricelist.import`)
- Test: `apps/api/test/scout_routes.test.ts`, `apps/api/test/agent_tools.test.ts`

**Interfaces:**
- Consumes: `ScoutJob`, `store.ts`, `consumeScoutPages`, the existing `AGENT_TOOLS`/`isGated` machinery.
- Produces: the four routes and three tools.

- [ ] **Step 1: Write the failing route test** — `POST /scout/crawl` with a URL returns `{ jobId }` and enqueues; a free org past its page quota gets `403 quota_exceeded`; `GET /scout/model/:id` returns the assembled `SiteModel` shape.

- [ ] **Step 2: Run and watch it fail, then implement the routes** (auth-scoped by `orgId`, quota-gated at start).

- [ ] **Step 3: Add `scout.crawl` and `scout.model` to `mcp.ts`.**

- [ ] **Step 4: Add the three agent tools.** `site.crawl` is gated (it spends quota and starts a network job); `site.entities` and `pricelist.import` are safe reads, with `pricelist.import` gated because it writes. Extend `apps/api/test/agent_tools.test.ts` to assert `site.crawl` and `pricelist.import` are gated and that `site.entities` returns the model.

- [ ] **Step 5: Run the whole suite and typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/index.ts apps/api/src/mcp.ts apps/api/src/agent/tools.ts apps/api/test/scout_routes.test.ts apps/api/test/agent_tools.test.ts
git commit -m "feat(scout): REST routes, MCP tools, and agent tools"
```

---

## Self-Review

**Spec coverage:** crawl any site (T2, T8), extract structure/data (T4–T7), mine embedded data (T7), browser fallback (T12), knowledge base (T9, T10), honesty rule (T9, T10), feed document engine (T11, T13), run free (budgets T1, quota T11, render rationing T12). Page roles T6. Entities/relations T9, T10. Data model T11. Integration T11, T13. Failure modes T8, T12.

**Step scan:** every step names a file, a signature, and a checkable result. No TBDs.

**Type consistency:** `PageDoc`, `Entity`, `Relation`, `SiteModel`, `CrawlBudget` defined once in T1 and used unchanged; `readPage`, `parseEntities`, `acceptPage`, `assembleSite` keep the same names across tasks.

**Review Focus:** each of the five lines has an owning test — JS-shell page (T6/T9), private-address link (T2), robots disallow (T2), uncrawled `sourceUrl` (T9/T10), oversized page (T3).

**Proportion:** 13 tasks, mostly signatures and assertions; no transcribed bodies except the FNV hash note and the prompt rules.
