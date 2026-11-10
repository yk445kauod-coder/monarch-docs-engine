/**
 * URL handling for the crawler: canonicalisation, same-origin tests, link
 * filtering, robots.txt, and batch selection.
 *
 * The SSRF guard is not re-implemented here — `normalizeUrl` in `brand.ts`
 * already rejects private and internal addresses, so every URL that enters the
 * frontier has passed it.
 */
import robotsParser from 'robots-parser';
import { normalizeUrl } from '../brand.js';
import type { CrawlBudget, FrontierEntry } from './types.js';

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
]);

const ASSET_EXT =
  /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp|css|js|mjs|json|xml|txt|pdf|zip|gz|tgz|rar|7z|mp3|mp4|webm|mov|avi|wav|ogg|woff2?|ttf|otf|eot|dmg|exe|apk)(\?|$)/i;

const SKIP_SEGMENTS = new Set([
  'logout',
  'log-out',
  'signin',
  'sign-in',
  'login',
  'signup',
  'sign-up',
  'register',
  'cart',
  'checkout',
  'basket',
  'wp-admin',
  'wp-login',
  'wp-json',
  'feed',
  'rss',
  'print',
  'share',
]);

/** Canonical form of a URL, or null when it is unusable or unsafe. */
export function canonicalizeUrl(input: string, base?: string): string | null {
  const trimmed = (input ?? '').trim();
  if (!trimmed) return null;

  // Reject an explicit non-http(s) scheme before any base is applied, or the
  // scheme word becomes a hostname ("mailto:x@y" -> host "y").
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return null;
  }

  // Fragments and tracking params never identify a different page.
  const withoutHash = trimmed.split('#')[0] ?? '';
  if (!withoutHash) return null;

  let resolved = withoutHash;
  if (base) {
    try {
      resolved = new URL(withoutHash, base).toString();
    } catch {
      return null;
    }
  }

  const url = normalizeUrl(resolved);
  if (!url) return null;

  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key) || key.toLowerCase().startsWith('utm_')) {
      url.searchParams.delete(key);
    }
  }

  url.hostname = url.hostname.toLowerCase();
  url.hash = '';

  // A trailing slash on a bare path is noise; "/x/" and "/x" are one page.
  let out = url.toString();
  if (url.pathname !== '/' && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

const hostOf = (value: string): string | null => {
  const url = normalizeUrl(value);
  if (url) return url.hostname.replace(/^www\./, '').toLowerCase();
  try {
    return new URL(value).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
};

export function isSameOrigin(a: string, b: string): boolean {
  const ha = hostOf(a);
  const hb = hostOf(b);
  return !!ha && !!hb && ha === hb;
}

/** False for assets, auth/cart paths, and anything that is not a page. */
export function isCrawlable(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (ASSET_EXT.test(parsed.pathname)) return false;
  const segments = parsed.pathname.split('/').filter(Boolean).map((s) => s.toLowerCase());
  return !segments.some((s) => SKIP_SEGMENTS.has(s));
}

/** Every canonical, crawlable link in the markup, de-duplicated. */
export function extractLinks(html: string, baseUrl: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const raw = match[1];
    if (!raw) continue;
    const scheme = raw.trim().toLowerCase();
    if (scheme.startsWith('mailto:') || scheme.startsWith('tel:') || scheme.startsWith('javascript:')) continue;
    const canonical = canonicalizeUrl(raw, baseUrl);
    if (!canonical || seen.has(canonical) || !isCrawlable(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

export interface RobotsRules {
  isAllowed(url: string, ua?: string): boolean;
}

/**
 * Wrap robots-parser so a malformed file allows everything rather than blocking.
 *
 * robots-parser only answers for URLs on the origin its robots.txt came from,
 * returning `undefined` otherwise. The crawl fetches one robots.txt and asks
 * about URLs on that origin, but tests and callers may ask about any URL, so
 * the parser is keyed by the URL's own origin and created on demand.
 */
export function robotsFrom(txt: string): RobotsRules {
  const parsers = new Map<string, ReturnType<typeof robotsParser>>();
  const parserFor = (origin: string) => {
    let parser = parsers.get(origin);
    if (!parser) {
      parser = robotsParser(`${origin}/robots.txt`, txt);
      parsers.set(origin, parser);
    }
    return parser;
  };

  return {
    isAllowed: (url: string, ua = 'MonarchScout') => {
      try {
        const origin = new URL(url).origin;
        const allowed = parserFor(origin).isAllowed(url, ua);
        return allowed === undefined ? true : allowed;
      } catch {
        return true;
      }
    },
  };
}

/**
 * The next pages to fetch: in the frontier, not yet visited, same origin,
 * crawlable, within the depth cap, and never more than the page budget allows.
 */
export function nextBatch(
  frontier: FrontierEntry[],
  visited: Set<string>,
  seedUrl: string,
  budget: CrawlBudget,
): FrontierEntry[] {
  const remaining = budget.maxPages - visited.size;
  if (remaining <= 0) return [];

  const batch: FrontierEntry[] = [];
  const queued = new Set<string>();
  for (const entry of frontier) {
    if (batch.length >= remaining) break;
    if (entry.depth > budget.maxDepth) continue;
    if (visited.has(entry.url) || queued.has(entry.url)) continue;
    const canonical = canonicalizeUrl(entry.url);
    if (!canonical || !isCrawlable(canonical)) continue;
    if (budget.sameOrigin && !isSameOrigin(canonical, seedUrl)) continue;
    queued.add(canonical);
    batch.push({ ...entry, url: canonical });
  }
  return batch;
}
