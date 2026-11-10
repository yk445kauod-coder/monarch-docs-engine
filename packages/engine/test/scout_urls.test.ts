import { describe, expect, it } from 'vitest';
import { canonicalizeUrl, extractLinks, isSameOrigin, isCrawlable, robotsFrom, nextBatch } from '../src/scout/urls.js';
import { DEFAULT_BUDGET } from '../src/scout/types.js';

describe('canonicalizeUrl', () => {
  it('resolves relative URLs against a base and strips fragments', () => {
    expect(canonicalizeUrl('/about#team', 'https://a.example/x')).toBe('https://a.example/about');
  });
  it('refuses a private address', () => {
    expect(canonicalizeUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(canonicalizeUrl('http://localhost:8080/')).toBeNull();
  });
  it('refuses non-http schemes', () => {
    expect(canonicalizeUrl('mailto:hi@a.example')).toBeNull();
    expect(canonicalizeUrl('javascript:void(0)')).toBeNull();
  });
});

describe('isSameOrigin', () => {
  it('ignores www and trailing slash', () => {
    expect(isSameOrigin('https://www.a.example/x', 'https://a.example')).toBe(true);
    expect(isSameOrigin('https://b.example/', 'https://a.example')).toBe(false);
  });
});

describe('isCrawlable', () => {
  it('rejects assets, auth paths and session ids', () => {
    expect(isCrawlable('https://a.example/logo.png')).toBe(false);
    expect(isCrawlable('https://a.example/logout')).toBe(false);
    expect(isCrawlable('https://a.example/about')).toBe(true);
  });
});

describe('extractLinks', () => {
  it('keeps in-page links and drops fragments and mailto', () => {
    const html = `<a href="/services">s</a><a href="#top">t</a><a href="mailto:x@y.z">m</a><a href="/p/1?utm_source=x">p</a>`;
    const links = extractLinks(html, 'https://a.example/');
    expect(links).toContain('https://a.example/services');
    expect(links).toContain('https://a.example/p/1');
    expect(links).not.toContain('mailto:x@y.z');
  });
});

describe('robotsFrom', () => {
  it('disallows a path the file forbids', () => {
    const robots = robotsFrom('User-agent: *\nDisallow: /private\n');
    expect(robots.isAllowed('https://a.example/private/x')).toBe(false);
    expect(robots.isAllowed('https://a.example/public')).toBe(true);
  });
});

describe('nextBatch', () => {
  it('drops links beyond maxDepth and private addresses', () => {
    const frontier = [
      { url: 'https://a.example/deep', depth: 4 },
      { url: 'http://169.254.169.254/', depth: 1 },
      { url: 'https://a.example/ok', depth: 1 },
    ];
    const batch = nextBatch(frontier, new Set(), 'https://a.example/', { ...DEFAULT_BUDGET, maxDepth: 3 });
    expect(batch.map((e) => e.url)).toEqual(['https://a.example/ok']);
  });
  it('never exceeds maxPages across visited plus batch', () => {
    const frontier = Array.from({ length: 10 }, (_, i) => ({ url: `https://a.example/p${i}`, depth: 1 }));
    const batch = nextBatch(frontier, new Set(['https://a.example/']), 'https://a.example/', { ...DEFAULT_BUDGET, maxPages: 4 });
    expect(batch.length).toBe(3);
  });
});
