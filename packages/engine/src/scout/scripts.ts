/**
 * Mining inline scripts.
 *
 * Modern sites ship their data inside the HTML as JSON the framework will
 * hydrate from. Reading it is far cheaper and more reliable than rendering the
 * page, so this is the first place the crawler looks after structured data.
 *
 * Nothing here executes JavaScript. It reads the source, extracts balanced
 * object literals, and parses them. Anything malformed is dropped, never
 * thrown.
 */
import { attr, text, type Doc } from './dom.js';

/** Inline script bodies, in document order. `src` scripts are skipped. */
export function scriptBodies(doc: Doc): string[] {
  const out: string[] = [];
  for (const el of doc.querySelectorAll('script')) {
    if (attr(el, 'src')) continue;
    const body = el.textContent ?? '';
    if (body.trim()) out.push(body);
  }
  return out;
}

/** Inline `<style>` bodies, in document order. */
export function styleBlocks(doc: Doc): string[] {
  const out: string[] = [];
  for (const el of doc.querySelectorAll('style')) {
    const body = el.textContent ?? '';
    if (body.trim()) out.push(body);
  }
  return out;
}

/** The balanced `{…}` (or `[…]`) run starting at the first opening bracket. */
function balancedFrom(source: string, start: number): string | null {
  const open = source[start];
  if (open !== '{' && open !== '[') return null;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString: string | null = null;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

const ASSIGNMENTS = [
  '__NEXT_DATA__',
  '__NUXT__',
  '__remixContext',
  '__APOLLO_STATE__',
  '__PRELOADED_STATE__',
  '__INITIAL_STATE__',
];

function parseSafe(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Every embedded data object the page carries: framework state blobs, bare
 * `application/json` scripts, and Firebase config.
 */
export function embeddedJson(doc: Doc): unknown[] {
  const out: unknown[] = [];

  for (const el of doc.querySelectorAll('script[type="application/json"]')) {
    const value = parseSafe(text(el));
    if (value !== undefined) out.push(value);
  }

  const bodies = scriptBodies(doc);
  for (const body of bodies) {
    for (const name of ASSIGNMENTS) {
      const at = body.indexOf(name);
      if (at < 0) continue;
      const brace = body.indexOf('{', at);
      if (brace < 0) continue;
      const value = parseSafe(balancedFrom(body, brace));
      if (value !== undefined) out.push(value);
    }
    // Firebase config objects show up as plain object literals.
    const fb = body.indexOf('databaseURL');
    if (fb >= 0) {
      const brace = body.lastIndexOf('{', fb);
      if (brace >= 0) {
        const value = parseSafe(balancedFrom(body, brace));
        if (value !== undefined) out.push(value);
      }
    }
  }

  return out;
}

const DATA_URI_RE = /data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]{4,}/gi;

/** Inline base64 images carried in script source. */
export function inlineDataUris(bodies: string[]): string[] {
  const out: string[] = [];
  for (const body of bodies) {
    for (const match of body.matchAll(DATA_URI_RE)) {
      if (!out.includes(match[0])) out.push(match[0]);
    }
  }
  return out;
}

/**
 * Data endpoints the page hints at: same-origin API paths, JSON feeds, and a
 * Firebase realtime-database URL. Candidates only — the caller decides whether
 * to call them.
 */
export function candidateEndpoints(doc: Doc, bodies: string[]): string[] {
  const out: string[] = [];
  const push = (value: string) => {
    if (value && !out.includes(value)) out.push(value);
  };

  for (const body of bodies) {
    for (const match of body.matchAll(/["'`](\/api\/[^"'`\s)]+)["'`]/gi)) push(match[1]!);
    for (const match of body.matchAll(/["'`]([^"'`\s)]+\.json)["'`]/gi)) push(match[1]!);
    for (const match of body.matchAll(/["'`](https:\/\/[a-z0-9-]+\.firebaseio\.com)["'`]/gi)) push(match[1]!);
  }

  for (const match of text(doc.querySelector('body')).matchAll(/["'`](\/api\/[^"'`\s)]+)["'`]/gi)) {
    push(match[1]!);
  }

  return out;
}
