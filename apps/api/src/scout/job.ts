/**
 * One batch of the crawl.
 *
 * The state machine in `@monarch/engine` decides *what* to fetch; this decides
 * *how* — the network, the politeness, and the ladder of reading strategies.
 * All I/O is injected, so this file is exercised in tests with a stub fetcher
 * and no network at all.
 */
import {
  acceptPage,
  planNext,
  skipUrl,
  readPage,
  isPrivateAddress,
  scriptBodies,
  parsePage,
  type CrawlState,
  type PageDoc,
} from '@monarch/engine';
import type { BrowserAdapter } from './render.js';

export interface BatchDeps {
  fetchImpl: typeof fetch;
  maxPagesPerBatch: number;
  /** Rules for the seed origin, or null to skip the check. */
  robots: { isAllowed(url: string, ua?: string): boolean } | null;
  browser: BrowserAdapter | null;
  userAgent?: string;
}

export interface BatchResult {
  state: CrawlState;
  fetched: number;
  rendered: number;
}

const DEFAULT_UA = 'MonarchScout/1.0 (+https://monarch.app/bot)';

/** True when the URL may be fetched at all: public address, allowed path. */
function allowed(url: string, deps: BatchDeps): boolean {
  try {
    if (isPrivateAddress(new URL(url).hostname)) return false;
  } catch {
    return false;
  }
  if (deps.robots && !deps.robots.isAllowed(url, deps.userAgent ?? DEFAULT_UA)) return false;
  return true;
}

const HTML_TYPES = ['text/html', 'application/xhtml+xml'];

function isHtml(response: Response): boolean {
  const type = response.headers.get('content-type') ?? '';
  return HTML_TYPES.some((t) => type.includes(t));
}

/**
 * Run up to `maxPagesPerBatch` fetches, feeding each result back into the
 * state machine. Returns the new state; the caller persists it.
 */
export async function runBatch(state: CrawlState, deps: BatchDeps): Promise<BatchResult> {
  const ua = deps.userAgent ?? DEFAULT_UA;
  // Detach from `deps` so the call is a bare function call. Workers' `fetch`
  // rejects being invoked as a method (`this` would be `deps`), which is the
  // "Illegal invocation" error.
  const doFetch = deps.fetchImpl;
  let current = state;
  let fetched = 0;
  let rendered = 0;

  const planned = planNext(current).slice(0, deps.maxPagesPerBatch);

  for (const entry of planned) {
    if (current.blocked) break;

    if (!allowed(entry.url, deps)) {
      // Not fetchable: mark it seen so it is not retried forever.
      current = skipUrl(current, entry.url);
      continue;
    }

    let html = '';
    try {
      const response = await doFetch(entry.url, {
        headers: { 'user-agent': ua, accept: 'text/html,application/xhtml+xml' },
        redirect: 'follow',
        signal: AbortSignal.timeout(current.budget.timeoutMs),
      });

      if (response.status === 429 || response.status === 503) {
        current = { ...current, blocked: true, errors: [...current.errors, `blocked:${response.status}`] };
        break;
      }
      if (!response.ok || !isHtml(response)) {
        // A 404 or a PDF is not a page: seen, but not part of the model.
        current = skipUrl(current, entry.url);
        continue;
      }
      html = await response.text();
    } catch (error) {
      current = skipUrl(current, entry.url);
      current = { ...current, errors: [...current.errors, `error:${entry.url}:${String(error)}`] };
      continue;
    }

    fetched++;
    let page = readPage(html, entry.url, current.budget.maxPageBytes);

    // The ladder: if static reading found nothing and a browser is available,
    // climb one rung.
    if (!page.text.trim() && deps.browser && rendered < current.budget.maxRenderPages) {
      try {
        const renderedHtml = await deps.browser.render(entry.url);
        const reread = readPage(renderedHtml, entry.url, current.budget.maxPageBytes);
        if (reread.text.trim()) {
          page = { ...reread, warnings: [...reread.warnings, 'rendered'] };
          rendered++;
        }
      } catch {
        page = { ...page, warnings: [...page.warnings, 'render_failed'] };
      }
    }

    const extraLinks = mineLinks(html, entry.url, page.links);
    current = acceptPage(current, page, extraLinks);
  }

  return { state: current, fetched, rendered };
}

/** Links the markup's anchors missed, found inside inline scripts. */
function mineLinks(html: string, url: string, known: string[]): string[] {
  const doc = parsePage(html);
  const out = [...known];
  for (const body of scriptBodies(doc)) {
    for (const match of body.matchAll(/["'`](\/[a-z0-9\-_/]{2,})["'`]/gi)) {
      const path = match[1];
      if (!path) continue;
      const absolute = new URL(path, url).toString();
      if (!out.includes(absolute)) out.push(absolute);
    }
  }
  return out;
}
