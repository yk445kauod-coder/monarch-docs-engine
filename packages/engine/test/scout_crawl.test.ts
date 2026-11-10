import { describe, expect, it } from 'vitest';
import { createCrawl, planNext, acceptPage, crawlStatus } from '../src/scout/crawl.js';
import { DEFAULT_BUDGET, type PageDoc } from '../src/scout/types.js';

const page = (url: string): PageDoc => ({ url, role: 'other', title: '', text: 'x', textHash: 'h', links: [], brand: {}, structured: [], contacts: {}, warnings: [] });

describe('createCrawl', () => {
  it('seeds the frontier at depth 0', () => {
    const s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    expect(s.frontier).toEqual([{ url: 'https://a.example/', depth: 0 }]);
  });
});

describe('planNext', () => {
  it('returns the unvisited frontier entries', () => {
    const s = createCrawl(['https://a.example/', 'https://a.example/about'], DEFAULT_BUDGET);
    expect(planNext(s).map((e) => e.url)).toEqual(['https://a.example/', 'https://a.example/about']);
  });
});

describe('acceptPage', () => {
  it('marks the page visited, records it, and enqueues same-origin children one level deeper', () => {
    let s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s = acceptPage(s, page('https://a.example/'), ['https://a.example/services', 'https://b.example/x']);
    expect(s.visited.has('https://a.example/')).toBe(true);
    expect(s.pages).toHaveLength(1);
    expect(s.frontier.some((e) => e.url === 'https://a.example/services' && e.depth === 1)).toBe(true);
    expect(s.frontier.some((e) => e.url === 'https://b.example/x')).toBe(false);
  });
  it('never enqueues a page already visited', () => {
    let s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s = acceptPage(s, page('https://a.example/'), ['https://a.example/']);
    expect(s.frontier.filter((e) => e.url === 'https://a.example/')).toHaveLength(1);
  });
});

describe('crawlStatus', () => {
  it('is done when the frontier is exhausted', () => {
    let s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s = acceptPage(s, page('https://a.example/'), []);
    expect(crawlStatus(s)).toEqual({ done: true, reason: 'complete' });
  });
  it('is done with reason budget when the page cap is reached', () => {
    let s = createCrawl(['https://a.example/'], { ...DEFAULT_BUDGET, maxPages: 1 });
    s = acceptPage(s, page('https://a.example/'), ['https://a.example/more']);
    expect(crawlStatus(s).reason).toBe('budget');
  });
  it('is done with reason blocked after a block', () => {
    const s = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    s.blocked = true;
    expect(crawlStatus(s).reason).toBe('blocked');
  });
});
