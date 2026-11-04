/**
 * Brand extraction from a business website.
 *
 * Given a URL, fetch the page and infer a brand kit: name, logo, colours and
 * font families. Runs in a Cloudflare Worker, so it must stay dependency-free
 * and must not follow arbitrary redirects into private address space.
 */
import { BrandKitSchema, type BrandKit } from '@monarch/schema';

export interface BrandFetchResult {
  brand: Partial<BrandKit>;
  /** What was found, for the UI to explain itself. */
  signals: {
    title?: string;
    logoCandidates: string[];
    colors: string[];
    fonts: string[];
  };
  warnings: string[];
}

const PRIVATE_HOST = /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$)/i;

export function normalizeUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (PRIVATE_HOST.test(url.hostname)) return null;
  if (!url.hostname.includes('.')) return null;
  return url;
}

const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000',
  navy: '#000080', teal: '#008080', maroon: '#800000', olive: '#808000', purple: '#800080',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', gold: '#ffd700', orange: '#ffa500',
  crimson: '#dc143c', indigo: '#4b0082', violet: '#ee82ee', pink: '#ffc0cb', brown: '#a52a2a',
};

function normalizeHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  const named = NAMED_COLORS[v];
  if (named) return named;
  const short = /^#([0-9a-f]{3})$/.exec(v);
  if (short) return `#${(short[1] ?? '').split('').map((c) => c + c).join('')}`;
  const full = /^#([0-9a-f]{6})$/.exec(v);
  if (full) return v;
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (rgb) {
    const to = (n: string) => Math.min(255, parseInt(n, 10)).toString(16).padStart(2, '0');
    return `#${to(rgb[1] ?? '0')}${to(rgb[2] ?? '0')}${to(rgb[3] ?? '0')}`;
  }
  return null;
}

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, s, l];
}

/** Brand colours are the saturated ones; near-black and near-white are text. */
function isBrandColor(hex: string): boolean {
  const [, s, l] = hexToHsl(hex);
  return s > 0.15 && l > 0.12 && l < 0.9;
}

const GENERIC_FONT_WORDS = /^(sans-serif|serif|monospace|system-ui|-apple-system|blinkmacsystemfont|inherit|initial|unset|ui-sans-serif|ui-serif)$/i;

function extractFontFamilies(css: string): string[] {
  const found: string[] = [];
  const re = /font-family\s*:\s*([^;}]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    for (const raw of (m[1] ?? '').split(',')) {
      const name = raw.trim().replace(/^['"]|['"]$/g, '');
      if (!name || GENERIC_FONT_WORDS.test(name)) continue;
      found.push(name);
    }
  }
  return found;
}

function resolveUrl(href: string, base: URL): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function extractBrandFromHtml(html: string, baseUrl: string): BrandFetchResult {
  const warnings: string[] = [];
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return { brand: {}, signals: { logoCandidates: [], colors: [], fonts: [] }, warnings: ['invalid_url'] };
  }

  const head = html.slice(0, 200_000);

  // ---- Name ----
  const ogSite = /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i.exec(head);
  const titleTag = /<title[^>]*>([^<]+)<\/title>/i.exec(head);
  const appName = /<meta[^>]+name=["']application-name["'][^>]+content=["']([^"']+)["']/i.exec(head);
  const rawTitle = (ogSite?.[1] ?? appName?.[1] ?? titleTag?.[1] ?? '').trim();
  const title = rawTitle
    .split(/[|\-–—·•]/)[0]
    ?.trim()
    .slice(0, 80);

  // ---- Logo ----
  const logoCandidates: string[] = [];
  const push = (href?: string | null) => {
    if (!href) return;
    const abs = resolveUrl(href, base);
    if (abs && !logoCandidates.includes(abs)) logoCandidates.push(abs);
  };

  for (const m of head.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi)) push(m[1]);
  for (const m of head.matchAll(/<link[^>]+rel=["'][^"']*(?:apple-touch-icon|icon|mask-icon)[^"']*["'][^>]*>/gi)) {
    const href = /href=["']([^"']+)["']/i.exec(m[0]);
    push(href?.[1]);
  }
  for (const m of head.matchAll(/<img[^>]+>/gi)) {
    const tag = m[0];
    if (!/(logo|brand|mark|wordmark)/i.test(tag)) continue;
    const src = /(?:src|data-src)=["']([^"']+)["']/i.exec(tag);
    push(src?.[1]);
  }

  // ---- Colours ----
  // Frequency alone is a poor signal: text colours repeat everywhere. Weight
  // by the CSS property a colour appears in, and by how deliberately it was set.
  const colorScore = new Map<string, number>();
  const bump = (hex: string, weight = 1) => colorScore.set(hex, (colorScore.get(hex) ?? 0) + weight);

  const COLOR_PROP_WEIGHTS: [RegExp, number][] = [
    [/^\s*--[\w-]*(?:color|colour|brand|primary|accent|bg|background)/i, 3],
    [/^\s*background(?:-color|-image)?\s*$/i, 3],
    [/^\s*border(?:-(?:top|right|bottom|left))?-color\s*$/i, 2],
    [/^\s*(?:fill|stroke|outline-color|box-shadow)\s*$/i, 2],
    [/^\s*color\s*$/i, 1],
  ];

  const colorToken = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|\b(?:black|white|red|blue|green|navy|teal|maroon|olive|purple|gold|orange|crimson|indigo|violet|pink|brown|silver|gray|grey)\b/g;

  const scoreDeclaration = (declaration: string) => {
    const colon = declaration.indexOf(':');
    if (colon < 0) return;
    const prop = declaration.slice(0, colon);
    const value = declaration.slice(colon + 1);
    let weight = 1;
    for (const [re, w] of COLOR_PROP_WEIGHTS) {
      if (re.test(prop)) {
        weight = w;
        break;
      }
    }
    for (const token of value.match(colorToken) ?? []) {
      const hex = normalizeHex(token);
      if (hex) bump(hex, weight);
    }
  };

  for (const block of head.matchAll(/\{([^{}]*)\}/g)) {
    for (const declaration of (block[1] ?? '').split(';')) scoreDeclaration(declaration);
  }
  // Inline styles carry the same weight as a background declaration.
  for (const m of head.matchAll(/style=["']([^"']+)["']/gi)) {
    for (const declaration of (m[1] ?? '').split(';')) scoreDeclaration(declaration);
  }

  // The theme-color meta tag is a strong, deliberate signal.
  const themeColor = /<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)["']/i.exec(head);
  const themeHex = themeColor ? normalizeHex(themeColor[1] ?? '') : null;
  if (themeHex) bump(themeHex, 8);

  const colors = [...colorScore.entries()]
    .filter(([hex]) => isBrandColor(hex))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([hex]) => hex)
    .slice(0, 6);

  if (!themeHex && colors.length === 0) warnings.push('no_brand_colors_found');

  // ---- Fonts ----
  const fonts = [...new Set(extractFontFamilies(head))].slice(0, 8);

  const brand: Partial<BrandKit> = {};
  if (title) brand.name = title;
  if (logoCandidates[0]) brand.logoUrl = logoCandidates[0];
  if (themeHex) brand.primaryColor = themeHex;
  else if (colors[0]) brand.primaryColor = colors[0];
  if (colors[1]) brand.accentColor = colors[1];
  if (fonts[0]) brand.fontFamily = fonts[0];
  brand.source = 'website';
  brand.fetchedAt = new Date().toISOString();

  return {
    brand,
    signals: { title, logoCandidates: logoCandidates.slice(0, 5), colors, fonts },
    warnings,
  };
}

export interface FetchOptions {
  timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export async function fetchBrandFromWebsite(
  input: string,
  options: FetchOptions = {},
): Promise<BrandFetchResult> {
  const url = normalizeUrl(input);
  if (!url) {
    return { brand: {}, signals: { logoCandidates: [], colors: [], fonts: [] }, warnings: ['invalid_url'] };
  }

  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    const res = await doFetch(url.toString(), {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'MonarchBrandBot/1.0 (+https://monarch.app)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) {
      return { brand: {}, signals: { logoCandidates: [], colors: [], fonts: [] }, warnings: [`http_${res.status}`] };
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('html')) {
      return { brand: {}, signals: { logoCandidates: [], colors: [], fonts: [] }, warnings: ['not_html'] };
    }
    const html = (await res.text()).slice(0, 400_000);
    const result = extractBrandFromHtml(html, url.toString());
    if (result.brand.website === undefined) result.brand.website = url.toString();
    return result;
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'fetch_failed';
    return { brand: {}, signals: { logoCandidates: [], colors: [], fonts: [] }, warnings: [message] };
  } finally {
    clearTimeout(timer);
  }
}

/** Merge a fetched kit into an existing one without losing manual choices. */
export function mergeBrand(existing: Partial<BrandKit>, fetched: Partial<BrandKit>): Partial<BrandKit> {
  const merged: Partial<BrandKit> = { ...existing };
  for (const [key, value] of Object.entries(fetched)) {
    const current = (merged as Record<string, unknown>)[key];
    if (current !== undefined && current !== null && current !== '') continue;
    if (value === undefined || value === null || value === '') continue;
    (merged as Record<string, unknown>)[key] = value;
  }
  return BrandKitSchema.partial().parse(merged);
}
