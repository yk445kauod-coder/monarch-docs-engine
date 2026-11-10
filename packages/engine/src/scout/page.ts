/**
 * Reading a page: metadata, structured data, content, contacts, brand signals,
 * and its role.
 *
 * The readers here are deliberately independent of the crawler — each takes a
 * parsed document and returns plain data, so they can be tested with a string
 * of markup and no network.
 */
import { attr, text, capBytes, parsePage, type Doc } from './dom.js';
import { extractLinks } from './urls.js';
import { canonicalizeUrl } from './urls.js';
import { scriptBodies, styleBlocks } from './scripts.js';
import { Readability } from '@mozilla/readability';
import type { BrandKit } from '@monarch/schema';
import type { PageDoc, PageRole } from './types.js';

export interface PageMeta {
  title: string;
  language?: string;
  og: Record<string, string>;
  themeColor?: string;
  canonical?: string;
}

export function readMeta(doc: Doc): PageMeta {
  const title = text(doc.querySelector('title'));
  const language = attr(doc.querySelector('html'), 'lang') ?? undefined;

  const og: Record<string, string> = {};
  for (const el of doc.querySelectorAll('meta[property^="og:"]')) {
    const key = attr(el, 'property')!.slice('og:'.length);
    const content = attr(el, 'content');
    if (key && content !== null) og[key] = content;
  }

  const themeColor = attr(doc.querySelector('meta[name="theme-color"]'), 'content') ?? undefined;
  const canonical = attr(doc.querySelector('link[rel="canonical"]'), 'href') ?? undefined;

  return { title, language, og, themeColor, canonical };
}

export function readJsonLd(doc: Doc): unknown[] {
  const out: unknown[] = [];
  for (const el of doc.querySelectorAll('script[type="application/ld+json"]')) {
    const raw = text(el);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) out.push(...parsed);
      else out.push(parsed);
    } catch {
      // A malformed block is one page's loss, not the crawl's.
    }
  }
  return out;
}

/** Microdata items: elements carrying both itemscope and itemtype. */
function readMicrodata(doc: Doc): unknown[] {
  const out: unknown[] = [];
  for (const el of doc.querySelectorAll('[itemscope][itemtype]')) {
    const item: Record<string, unknown> = { '@type': attr(el, 'itemtype') };
    for (const prop of el.querySelectorAll('[itemprop]')) {
      const name = attr(prop, 'itemprop');
      if (!name) continue;
      const value = attr(prop, 'content') ?? attr(prop, 'href') ?? text(prop);
      if (value) item[name] = value;
    }
    if (Object.keys(item).length > 1) out.push(item);
  }
  return out;
}

/** JSON-LD and microdata together — every structured claim the page makes. */
export function readStructured(doc: Doc): unknown[] {
  return [...readJsonLd(doc), ...readMicrodata(doc)];
}

/** Canonical, crawlable links found in the markup. */
export function pageLinks(doc: Doc, url: string): string[] {
  const root = doc.documentElement as unknown as { outerHTML?: string };
  const html = root?.outerHTML ?? '';
  return extractLinks(html, url);
}

// -------------------------------------------------------------- main content

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * The readable text of the page, with navigation and footer chrome removed.
 *
 * Readability wants a real document; linkedom's is close enough. When it
 * declines (a page with no article), fall back to the body text rather than
 * returning nothing — a page of only headings still has something to say.
 */
export function mainText(doc: Doc, url: string): string {
  try {
    // Readability's types assume the DOM lib; linkedom's document is a
    // structural match at runtime, so the cast is deliberate and local.
    const cloned = doc.cloneNode(true) as unknown;
    const article = new Readability(cloned as never, { charThreshold: 0 }).parse();
    if (article?.textContent) return collapse(article.textContent);
  } catch {
    // fall through to the body text
  }
  void url;
  const body = doc.querySelector('body');
  return collapse(text(body));
}

// ------------------------------------------------------------------ contacts

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PHONE_RE = /\+?\d[\d\s().-]{7,}\d/;

export function readContacts(doc: Doc): { email?: string; phone?: string; address?: string } {
  const out: { email?: string; phone?: string; address?: string } = {};

  const mailto = attr(doc.querySelector('a[href^="mailto:"]'), 'href');
  if (mailto) out.email = mailto.slice('mailto:'.length).split('?')[0]?.trim() || undefined;

  const tel = attr(doc.querySelector('a[href^="tel:"]'), 'href');
  if (tel) out.phone = tel.slice('tel:'.length).trim() || undefined;

  const address = text(doc.querySelector('address'));
  if (address) out.address = address;

  const body = text(doc.querySelector('body'));
  if (!out.email) out.email = EMAIL_RE.exec(body)?.[0];
  if (!out.phone) out.phone = PHONE_RE.exec(body)?.[0]?.trim();

  return out;
}

// --------------------------------------------------------------------- logos

// The `data:image/…;base64,` prefix is already specific enough; the tail just
// needs to look like base64.
const DATA_URI_RE = /data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]{4,}/gi;

const resolve = (value: string | null, base: string): string | null => {
  if (!value) return null;
  if (value.startsWith('data:')) return value;
  const canonical = canonicalizeUrl(value, base);
  if (canonical) return canonical;
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
};

/**
 * Logo candidates, best first.
 *
 * A logo in the header beats a favicon, which beats a social share image. A
 * data-URI mined out of a script is a real logo too, and often the only one a
 * JS-built site ships.
 */
export function logoCandidates(doc: Doc, url: string, scripts: string[] = []): string[] {
  const out: string[] = [];
  const push = (value: string | null) => {
    if (value && !out.includes(value)) out.push(value);
  };

  for (const img of doc.querySelectorAll('header img, nav img, img[class*="logo" i], img[alt*="logo" i]')) {
    push(resolve(attr(img, 'src'), url));
  }

  push(resolve(attr(doc.querySelector('link[rel="icon"]'), 'href'), url));
  push(resolve(attr(doc.querySelector('link[rel="apple-touch-icon"]'), 'href'), url));

  const og = attr(doc.querySelector('meta[property="og:image"]'), 'content');
  push(resolve(og, url));

  for (const body of scripts) {
    for (const match of body.matchAll(DATA_URI_RE)) push(match[0]);
  }

  return out;
}

// ------------------------------------------------------------ colours & fonts

const HEX_RE = /#([0-9a-f]{3}|[0-9a-f]{6})\b/gi;

/** Normalise `#abc` / `#AABBCC` to lowercase `#aabbcc`. */
function normalizeHexColor(value: string): string | null {
  const raw = value.trim().toLowerCase();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(raw);
  if (!match) return null;
  const hex = match[1]!;
  if (hex.length === 3) return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  return `#${hex}`;
}

/**
 * Brand colours, best first: the declared theme colour, then CSS custom
 * properties, then every other hex literal. Declared beats incidental.
 */
export function readColors(doc: Doc, css: string[] = []): string[] {
  const out: string[] = [];
  const push = (value: string | null) => {
    const hex = value && normalizeHexColor(value);
    if (hex && !out.includes(hex)) out.push(hex);
  };

  push(attr(doc.querySelector('meta[name="theme-color"]'), 'content'));

  for (const block of css) {
    const vars = block.match(/--[a-z0-9-]+\s*:\s*[^;}]+/gi) ?? [];
    for (const line of vars) push(line.split(':')[1] ?? '');
  }
  for (const block of css) {
    for (const match of block.matchAll(HEX_RE)) push(match[0]);
  }
  for (const match of text(doc.querySelector('body')).matchAll(HEX_RE)) push(match[0]);

  return out;
}

/** Font families named by Google Fonts links, and any `font-family` in CSS. */
export function readFonts(doc: Doc, css: string[] = []): string[] {
  const out: string[] = [];
  const push = (value: string) => {
    const family = value.replace(/\+/g, ' ').trim();
    if (family && !out.includes(family)) out.push(family);
  };

  for (const link of doc.querySelectorAll('link[href*="fonts.googleapis.com"]')) {
    const href = attr(link, 'href') ?? '';
    const query = href.split('?')[1] ?? '';
    for (const param of query.split('&')) {
      if (!param.startsWith('family=')) continue;
      const value = param.slice('family='.length).split(':')[0] ?? '';
      for (const family of value.split('|')) push(family);
    }
  }

  for (const block of css) {
    for (const match of block.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
      const first = (match[1] ?? '').split(',')[0] ?? '';
      push(first.replace(/["']/g, ''));
    }
  }

  return out;
}

// --------------------------------------------------------------------- roles

const ROLE_KEYWORDS: Array<[PageRole, RegExp]> = [
  ['contact', /(^|\/)(contact|contact-us|اتصل|تواصل|تواصل-معنا)/i],
  ['pricing', /(^|\/)(pricing|prices|plans|أسعار|اسعار|الأسعار|الاسعار)/i],
  ['services', /(^|\/)(services|service|خدمات|الخدمات)/i],
  ['products', /(^|\/)(products|product|shop|store|منتجات|المنتجات|متجر)/i],
  ['about', /(^|\/)(about|about-us|who-we-are|من-نحن|عن-الشركة|عنّا)/i],
  ['blog', /(^|\/)(blog|news|articles|مدونة|المدونة|أخبار|اخبار|مقالات)/i],
  ['legal', /(^|\/)(privacy|terms|legal|سياسة|الشروط|شروط|قانوني)/i],
];

/**
 * What this page is for. The URL is the strongest signal; the title and the
 * first heading are the fallback for a site that uses opaque paths.
 */
export function classifyRole(url: string, doc: Doc): PageRole {
  let path = '/';
  try {
    path = new URL(url).pathname;
  } catch {
    path = url;
  }
  if (path === '/' || path === '') return 'home';

  for (const [role, re] of ROLE_KEYWORDS) {
    if (re.test(path)) return role;
  }

  const haystack = `${text(doc.querySelector('title'))} ${text(doc.querySelector('h1'))}`;
  for (const [role, re] of ROLE_KEYWORDS) {
    if (re.test(haystack)) return role;
  }
  return 'other';
}

// ------------------------------------------------------------------ readPage

const MAX_TEXT = 32_000;
const TRUNCATION_MARK = ' …[truncated]';

/** FNV-1a, 32-bit, hex. Change detection only — not a security hash. */
export function hashText(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Read a page into the shape the rest of the crawler speaks.
 *
 * Everything expensive (main text, colours, fonts) is computed once here, and
 * the raw markup is dropped: only the cleaned text and its hash survive.
 */
export function readPage(html: string, url: string, maxBytes = 400_000): PageDoc {
  const { html: capped, truncated } = capBytes(html, maxBytes);
  const doc = parsePage(capped);

  const meta = readMeta(doc);
  const scripts = scriptBodies(doc);
  const styles = styleBlocks(doc);

  let body = mainText(doc, url);
  if (body.length > MAX_TEXT) body = `${body.slice(0, MAX_TEXT - TRUNCATION_MARK.length)}${TRUNCATION_MARK}`;

  const contacts = readContacts(doc);
  const colors = readColors(doc, styles);
  const fonts = readFonts(doc, styles);
  const logos = logoCandidates(doc, url, scripts);

  const brand: Partial<BrandKit> = {};
  const name = meta.og.site_name ?? meta.title.split(/[|\-–—:]/)[0]?.trim();
  if (name) brand.name = name;
  if (logos[0]) brand.logoUrl = logos[0];
  if (colors[0]) brand.primaryColor = colors[0];
  if (colors[1]) brand.accentColor = colors[1];
  if (fonts[0]) brand.fontFamily = fonts[0];
  if (contacts.email) brand.email = contacts.email;
  if (contacts.phone) brand.phone = contacts.phone;
  if (contacts.address) brand.address = contacts.address;

  const warnings: string[] = [];
  if (truncated) warnings.push('page_truncated');
  if (!body.trim()) warnings.push('no_text');

  return {
    url,
    role: classifyRole(url, doc),
    title: meta.title,
    language: meta.language,
    text: body,
    textHash: hashText(body),
    links: pageLinks(doc, url),
    brand,
    structured: readStructured(doc),
    contacts,
    warnings,
  };
}


