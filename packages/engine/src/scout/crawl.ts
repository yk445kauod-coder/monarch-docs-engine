/**
 * The crawl state machine.
 *
 * Pure: it takes state in and returns new state out, with no fetching, no
 * clock, and no storage. The shell that owns the network calls `planNext`,
 * fetches, and feeds results back through `acceptPage`. This is what makes the
 * crawler testable without a network and runnable under a Durable Object, a
 * test, or a one-shot function alike.
 */
import { canonicalizeUrl, isCrawlable, isSameOrigin } from './urls.js';
import type { CrawlBudget, FrontierEntry, PageDoc } from './types.js';

export interface CrawlState {
  seedUrls: string[];
  budget: CrawlBudget;
  frontier: FrontierEntry[];
  visited: Set<string>;
  pages: PageDoc[];
  blocked: boolean;
  errors: string[];
}

export interface CrawlStatus {
  done: boolean;
  reason: 'complete' | 'budget' | 'blocked' | 'error';
}

/** Start a crawl from one or more seeds, canonicalised at depth 0. */
export function createCrawl(seedUrls: string[], budget: CrawlBudget): CrawlState {
  const seeds = seedUrls
    .map((url) => canonicalizeUrl(url))
    .filter((url): url is string => !!url);

  const frontier: FrontierEntry[] = [];
  const seen = new Set<string>();
  for (const url of seeds) {
    if (seen.has(url)) continue;
    seen.add(url);
    frontier.push({ url, depth: 0 });
  }

  return {
    seedUrls: seeds,
    budget,
    frontier,
    visited: new Set(),
    pages: [],
    blocked: false,
    errors: [],
  };
}

/**
 * The entries to fetch next: in the frontier, not visited, and within the page
 * and depth budget. Order is frontier order, so breadth-first from the seeds.
 */
export function planNext(state: CrawlState): FrontierEntry[] {
  const remaining = state.budget.maxPages - state.visited.size;
  if (remaining <= 0) return [];

  const out: FrontierEntry[] = [];
  const queued = new Set<string>();
  for (const entry of state.frontier) {
    if (out.length >= remaining) break;
    if (entry.depth > state.budget.maxDepth) continue;
    if (state.visited.has(entry.url) || queued.has(entry.url)) continue;
    if (!isCrawlable(entry.url)) continue;
    if (state.budget.sameOrigin && state.seedUrls[0] && !isSameOrigin(entry.url, state.seedUrls[0])) continue;
    queued.add(entry.url);
    out.push(entry);
  }
  return out;
}

/**
 * Record a page that was read, and enqueue the links it offered.
 *
 * Children are filtered here rather than in the shell so that "what may enter
 * the frontier" has exactly one definition.
 */
export function acceptPage(state: CrawlState, page: PageDoc, children: string[]): CrawlState {
  const frontier = [...state.frontier];
  const visited = new Set(state.visited);
  const pages = [...state.pages, page];

  visited.add(page.url);

  const enqueued = new Set(frontier.map((e) => e.url));
  const depth = (state.frontier.find((e) => e.url === page.url)?.depth ?? 0) + 1;

  if (depth <= state.budget.maxDepth) {
    for (const child of children) {
      const url = canonicalizeUrl(child);
      if (!url || visited.has(url) || enqueued.has(url)) continue;
      if (!isCrawlable(url)) continue;
      if (state.budget.sameOrigin && state.seedUrls[0] && !isSameOrigin(url, state.seedUrls[0])) continue;
      enqueued.add(url);
      frontier.push({ url, depth, parent: page.url });
    }
  }

  return { ...state, frontier, visited, pages };
}

/**
 * Record a URL as seen and dismissed: marked visited so it is never retried,
 * but kept out of `pages` because it was not a page we can read (a non-HTML
 * response, or a URL that was filtered out before fetching).
 */
export function skipUrl(state: CrawlState, url: string): CrawlState {
  const visited = new Set(state.visited);
  visited.add(url);
  return { ...state, visited };
}

/** Whether the crawl is finished, and why. */
export function crawlStatus(state: CrawlState): CrawlStatus {
  if (state.blocked) return { done: true, reason: 'blocked' };
  if (state.pages.length >= state.budget.maxPages) return { done: true, reason: 'budget' };
  if (planNext(state).length === 0) {
    return { done: true, reason: state.errors.length > 0 && state.pages.length === 0 ? 'error' : 'complete' };
  }
  return { done: false, reason: 'complete' };
}
