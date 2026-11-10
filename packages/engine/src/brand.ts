/**
 * Brand extraction from a business website.
 *
 * Given a URL, fetch the page and infer a brand kit: name, logo, colours, font
 * families and contact details. Runs in a Cloudflare Worker, so it must stay
 * dependency-free and must never reach private address space — not directly,
 * not through a redirect, and not through an IPv4/IPv6 literal trick.
 */
import { BrandKitSchema, type BrandKit } from '@monarch/schema';

export interface BrandSignals {
  title?: string;
  logoCandidates: string[];
  colors: string[];
  fonts: string[];
  contacts?: { email?: string; phone?: string; address?: string };
}

export interface BrandFetchResult {
  brand: Partial<BrandKit>;
  /** What was found, for the UI to explain itself. */
  signals: BrandSignals;
  warnings: string[];
}

function emptySignals(): BrandSignals {
  return { logoCandidates: [], colors: [], fonts: [] };
}

function emptyResult(warnings: string[]): BrandFetchResult {
  return { brand: {}, signals: emptySignals(), warnings };
}

// ------------------------------------------------------------------ SSRF guard

/** Parse a dotted-quad IPv4 literal, or null if it is not one. */
function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => Number.isNaN(n) || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isPrivateIpv4([a, b]: [number, number, number, number]): boolean {
  if (a === 0) return true; // "this network"
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 192 && b === 0) return true; // 192.0.0/24 + test-net
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const h = host.replace(/%.*$/, '').toLowerCase(); // drop any zone id
  if (h === '::' || h === '::1') return true;
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h);
  if (dotted) {
    const v4 = parseIpv4(dotted[1] ?? '');
    return v4 ? isPrivateIpv4(v4) : false;
  }
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1] ?? '0', 16);
    const lo = parseInt(hexMapped[2] ?? '0', 16);
    return isPrivateIpv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
  }
  const first = parseInt(h.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

/**
 * True when a hostname must not be fetched. Covers every encoding the URL
 * parser can produce (the WHATWG parser already normalises `2130706433` and
 * `0x7f.0.0.1` to `127.0.0.1`), plus bracketed IPv6 and internal suffixes.
 */
export function isPrivateAddress(hostname: string): boolean {
  let host = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!host) return true;
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;

  if (host.includes(':')) return isPrivateIpv6(host);

  const v4 = parseIpv4(host);
  if (v4) return isPrivateIpv4(v4);

  // A bare integer is a 32-bit address in the URL parser's eyes.
  if (/^\d+$/.test(host)) {
    const n = Number(host);
    if (n <= 0xffffffff) {
      return isPrivateIpv4([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
    }
  }

  // A single label with no dot is an internal name, never a public host.
  return !host.includes('.');
}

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
  if (!url.hostname) return null;
  if (isPrivateAddress(url.hostname)) return null;
  return url;
}

// ------------------------------------------------------------------ colours

const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000',
  navy: '#000080', teal: '#008080', maroon: '#800000', olive: '#808000', purple: '#800080',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', gold: '#ffd700', orange: '#ffa500',
  crimson: '#dc143c', indigo: '#4b0082', violet: '#ee82ee', pink: '#ffc0cb', brown: '#a52a2a',
};

/** Round a 0-255 channel, clamping out-of-range input. */
function channel(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

export function normalizeHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  const named = NAMED_COLORS[v];
  if (named) return named;

  const short = /^#([0-9a-f]{3})$/i.exec(v);
  if (short) return `#${(short[1] ?? '').split('').map((c) => c + c).join('')}`;

  const full = /^#([0-9a-f]{6})$/i.exec(v);
  if (full) return `#${full[1]?.toLowerCase()}`;

  // #rrggbbaa — drop the alpha channel, the kit has no place for it.
  const withAlpha = /^#([0-9a-f]{6})[0-9a-f]{2}$/i.exec(v);
  if (withAlpha) return `#${withAlpha[1]?.toLowerCase()}`;

  const rgb = /^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)/.exec(v);
  if (rgb) {
    const to = (raw: string) =>
      channel(raw.endsWith('%') ? (parseFloat(raw) / 100) * 255 : parseFloat(raw));
    return `#${to(rgb[1] ?? '0')}${to(rgb[2] ?? '0')}${to(rgb[3] ?? '0')}`;
  }

  const hsl = /^hsla?\(\s*([\d.]+)(?:deg)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%/.exec(v);
  if (hsl) {
    const [r, g, b] = hslToRgb(parseFloat(hsl[1] ?? '0'), parseFloat(hsl[2] ?? '0') / 100, parseFloat(hsl[3] ?? '0') / 100);
    return `#${channel(r)}${channel(g)}${channel(b)}`;
  }
  return null;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255];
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

// ------------------------------------------------------------------ HTML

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

/** Attribute map for one tag, order-independent. */
function parseAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    out[(m[1] ?? '').toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

function tags(html: string, name: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  const re = new RegExp(`<${name}\\b[^>]*>`, 'gi');
  for (const m of html.matchAll(re)) out.push(parseAttrs(m[0]));
  return out;
}

/** Read a `<meta>` by `name` or `property`, regardless of attribute order. */
function metaContent(head: string, key: string): string | null {
  const wanted = key.toLowerCase();
  for (const attrs of tags(head, 'meta')) {
    const id = (attrs.name ?? attrs.property ?? '').toLowerCase();
    if (id === wanted && attrs.content) return attrs.content;
  }
  return null;
}

function resolveUrl(href: string, base: URL): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Pull name/email/phone/address out of JSON-LD, where sites declare them. */
function contactsFromJsonLd(head: string): { email?: string; phone?: string; address?: string } {
  const out: { email?: string; phone?: string; address?: string } = {};
  for (const m of head.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse((m[1] ?? '').trim());
    } catch {
      continue;
    }
    const visit = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object') return;
      const obj = node as Record<string, unknown>;
      if (!out.email && typeof obj.email === 'string') out.email = obj.email.replace(/^mailto:/i, '');
      if (!out.phone && typeof obj.telephone === 'string') out.phone = obj.telephone;
      if (!out.address) {
        const a = obj.address;
        if (typeof a === 'string') out.address = a;
        else if (a && typeof a === 'object') {
          const parts = ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry']
            .map((k) => (a as Record<string, unknown>)[k])
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
          if (parts.length) out.address = parts.join(', ');
        }
      }
      for (const v of Object.values(obj)) if (v && typeof v === 'object') visit(v);
    };
    visit(data);
  }
  return out;
}

export function extractBrandFromHtml(html: string, baseUrl: string): BrandFetchResult {
  const warnings: string[] = [];
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return emptyResult(['invalid_url']);
  }

  const head = html.slice(0, 200_000);

  // ---- Name ----
  const titleTag = /<title[^>]*>([^<]+)<\/title>/i.exec(head);
  const rawTitle = (metaContent(head, 'og:site_name') ?? metaContent(head, 'application-name') ?? titleTag?.[1] ?? '').trim();
  const title = rawTitle
    .split(/[|\-–—·•]/)[0]
    ?.trim()
    .slice(0, 80);

  // ---- Logo ----
  // Ranked, because `og:image` is usually a hero shot: a declared icon or an
  // image that calls itself a logo is a better bet than the share card.
  const logoRank = new Map<string, number>();
  const addLogo = (href: string | undefined | null, rank: number) => {
    if (!href) return;
    const abs = resolveUrl(href, base);
    if (!abs) return;
    const current = logoRank.get(abs);
    if (current === undefined || rank > current) logoRank.set(abs, rank);
  };

  addLogo(metaContent(head, 'og:image') ?? metaContent(head, 'og:image:secure_url'), 10);

  for (const attrs of tags(head, 'link')) {
    const rel = (attrs.rel ?? '').toLowerCase();
    if (!rel) continue;
    if (rel.includes('apple-touch-icon')) addLogo(attrs.href, 45);
    else if (rel.includes('mask-icon')) addLogo(attrs.href, 35);
    else if (rel.includes('icon')) addLogo(attrs.href, 25);
  }
  for (const attrs of tags(head, 'img')) {
    const haystack = `${attrs.src ?? ''} ${attrs['data-src'] ?? ''} ${attrs.alt ?? ''} ${attrs.class ?? ''} ${attrs.id ?? ''}`;
    if (!/(logo|brand|mark|wordmark)/i.test(haystack)) continue;
    addLogo(attrs.src ?? attrs['data-src'], 50);
  }

  const logoCandidates = [...logoRank.entries()].sort((a, b) => b[1] - a[1]).map(([url]) => url);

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

  const colorToken = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)|\b(?:black|white|red|blue|green|navy|teal|maroon|olive|purple|gold|orange|crimson|indigo|violet|pink|brown|silver|gray|grey)\b/g;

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
  const themeHex = normalizeHex(metaContent(head, 'theme-color') ?? '');
  if (themeHex) bump(themeHex, 8);

  const colors = [...colorScore.entries()]
    .filter(([hex]) => isBrandColor(hex))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([hex]) => hex)
    .slice(0, 6);

  if (!themeHex && colors.length === 0) warnings.push('no_brand_colors_found');

  // ---- Fonts ----
  const fonts = [...new Set(extractFontFamilies(head))].slice(0, 8);

  // ---- Contacts ----
  const jsonLd = contactsFromJsonLd(head);
  const mailto = /href=["']mailto:([^"'?]+)/i.exec(head);
  const tel = /href=["']tel:([^"']+)/i.exec(head);
  const addressTag = /<address[^>]*>([\s\S]*?)<\/address>/i.exec(head);
  const contacts = {
    email: jsonLd.email ?? mailto?.[1]?.trim(),
    phone: jsonLd.phone ?? tel?.[1]?.trim(),
    address:
      jsonLd.address ??
      addressTag?.[1]
        ?.replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200),
  };

  const brand: Partial<BrandKit> = {};
  if (title) brand.name = title;
  if (logoCandidates[0]) brand.logoUrl = logoCandidates[0];
  if (themeHex) brand.primaryColor = themeHex;
  else if (colors[0]) brand.primaryColor = colors[0];
  if (colors[1]) brand.accentColor = colors[1];
  if (fonts[0]) brand.fontFamily = fonts[0];
  if (contacts.email) brand.email = contacts.email;
  if (contacts.phone) brand.phone = contacts.phone;
  if (contacts.address) brand.address = contacts.address;
  brand.source = 'website';
  brand.fetchedAt = new Date().toISOString();

  const signals: BrandSignals = {
    title,
    logoCandidates: logoCandidates.slice(0, 5),
    colors,
    fonts,
  };
  if (contacts.email || contacts.phone || contacts.address) signals.contacts = contacts;

  return { brand, signals, warnings };
}

// ------------------------------------------------------------------ fetch

export interface FetchOptions {
  timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/** Hard cap on the HTML we read. Anything past this is discarded unparsed. */
export const MAX_HTML_BYTES = 400_000;
const MAX_REDIRECTS = 4;

function charsetFromContentType(contentType: string): string | null {
  const m = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType);
  return m?.[1]?.toLowerCase() ?? null;
}

/** Read at most `cap` bytes, so a huge body cannot exhaust Worker memory. */
async function readCapped(res: Response, cap: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new TextEncoder().encode((await res.text()).slice(0, cap));
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;
    const remaining = cap - total;
    if (value.byteLength >= remaining) {
      chunks.push(value.subarray(0, remaining));
      total = cap;
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  try {
    await reader.cancel();
  } catch {
    // The stream may already be closed; nothing to clean up.
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** Decode with the declared charset, falling back to a `<meta charset>` sniff. */
function decodeHtml(bytes: Uint8Array, headerCharset: string | null): string {
  let charset = headerCharset;
  if (!charset) {
    const sniff = new TextDecoder('utf-8').decode(bytes.subarray(0, 2048));
    charset = /<meta[^>]+charset=["']?\s*([a-z0-9_-]+)/i.exec(sniff)?.[1]?.toLowerCase() ?? null;
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    // Unknown label: UTF-8 is the only safe assumption.
    return new TextDecoder('utf-8').decode(bytes);
  }
}

export async function fetchBrandFromWebsite(
  input: string,
  options: FetchOptions = {},
): Promise<BrandFetchResult> {
  const start = normalizeUrl(input);
  if (!start) return emptyResult(['invalid_url']);

  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    // Follow redirects by hand so each hop is re-validated. `redirect: 'follow'`
    // would happily land on 127.0.0.1 or the cloud metadata endpoint.
    let current = start;
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await doFetch(current.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'MonarchBrandBot/1.0 (+https://monarch.app)',
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          res = response;
          break;
        }
        const next = normalizeUrl(resolveUrl(location, current) ?? '');
        if (!next) return emptyResult(['redirect_blocked']);
        current = next;
        continue;
      }
      res = response;
      break;
    }
    if (!res) return emptyResult(['too_many_redirects']);

    if (!res.ok) return emptyResult([`http_${res.status}`]);
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('html')) return emptyResult(['not_html']);

    const bytes = await readCapped(res, MAX_HTML_BYTES);
    const html = decodeHtml(bytes, charsetFromContentType(contentType));
    const result = extractBrandFromHtml(html, current.toString());
    if (result.brand.website === undefined) result.brand.website = current.toString();
    return result;
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'fetch_failed';
    return emptyResult([message]);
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
  // A single bad scraped value must not take the whole merge down.
  const parsed = BrandKitSchema.partial().safeParse(merged);
  return parsed.success ? parsed.data : merged;
}
