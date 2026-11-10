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
