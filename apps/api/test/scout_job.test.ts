import { describe, expect, it, vi } from 'vitest';
import { runBatch } from '../src/scout/job.js';
import { createCrawl, DEFAULT_BUDGET } from '@monarch/engine';

describe('runBatch', () => {
  it('fetches, parses and records a page', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html><head><title>T</title></head><body><h1>Hi</h1></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const state = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 2, robots: null, browser: null });
    expect(out.state.pages).toHaveLength(1);
    expect(out.state.pages[0]!.title).toBe('T');
  });
  it('marks the crawl blocked on 429', async () => {
    const fetchImpl = vi.fn(async () => new Response('slow down', { status: 429 }));
    const state = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 1, robots: null, browser: null });
    expect(out.state.blocked).toBe(true);
  });
  it('skips a non-HTML response', async () => {
    const fetchImpl = vi.fn(async () => new Response('%PDF-1.4', { status: 200, headers: { 'content-type': 'application/pdf' } }));
    const state = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 1, robots: null, browser: null });
    expect(out.state.pages).toHaveLength(0);
    expect(out.state.visited.size).toBe(1);
  });
  it('renders a text-less page when a browser is available', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html><body><div id="app"></div></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const render = vi.fn(async () => '<html><head><title>R</title></head><body><article><p>rendered text here</p></article></body></html>');
    const state = createCrawl(['https://a.example/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 1, robots: null, browser: { render } as any });
    expect(render).toHaveBeenCalled();
    expect(out.state.pages[0]!.text).toContain('rendered text');
  });
  it('never fetches a private address', async () => {
    const fetchImpl = vi.fn(async () => new Response('x', { status: 200, headers: { 'content-type': 'text/html' } }));
    const state = createCrawl(['http://169.254.169.254/latest/meta-data/'], DEFAULT_BUDGET);
    const out = await runBatch(state, { fetchImpl: fetchImpl as any, maxPagesPerBatch: 1, robots: null, browser: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(out.state.pages).toHaveLength(0);
  });
});
