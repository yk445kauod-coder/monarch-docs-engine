/**
 * A thin layer over linkedom. Everything that needs to look at markup goes
 * through here, so there is one place that knows which DOM library we use.
 */
import { parseHTML } from 'linkedom';

export type Doc = ReturnType<typeof parseHTML>['document'];

/** Parse markup into a queryable document. */
export function parsePage(html: string): Doc {
  return parseHTML(html).document as Doc;
}

/**
 * Trim markup to a character budget before parsing.
 *
 * A character budget, not a byte budget, because the cap exists to bound parse
 * cost and memory, and for markup the two are close enough. The caller records
 * that a page was truncated rather than pretending it read the whole thing.
 */
export function capBytes(html: string, maxBytes: number): { html: string; truncated: boolean } {
  if (html.length <= maxBytes) return { html, truncated: false };
  return { html: html.slice(0, maxBytes), truncated: true };
}

/** Trimmed text of an element, or '' when it is missing. */
export function text(el: unknown): string {
  const content = (el as { textContent?: string | null } | null)?.textContent;
  return typeof content === 'string' ? content.trim() : '';
}

/** An attribute value, or null when the element or attribute is missing. */
export function attr(el: unknown, name: string): string | null {
  const get = (el as { getAttribute?: (n: string) => string | null } | null)?.getAttribute;
  if (typeof get !== 'function') return null;
  const value = get.call(el, name);
  return value === undefined ? null : value;
}
