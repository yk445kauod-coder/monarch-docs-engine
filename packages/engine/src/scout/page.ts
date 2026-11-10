/**
 * Reading a page: metadata, structured data, content, contacts, brand signals,
 * and its role.
 *
 * The readers here are deliberately independent of the crawler — each takes a
 * parsed document and returns plain data, so they can be tested with a string
 * of markup and no network.
 */
import { attr, text, type Doc } from './dom.js';
import { extractLinks } from './urls.js';
import { canonicalizeUrl } from './urls.js';
import { Readability } from '@mozilla/readability';
import type { PageRole } from './types.js';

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
