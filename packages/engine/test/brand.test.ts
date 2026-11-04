import { describe, expect, it } from 'vitest';
import { normalizeUrl, extractBrandFromHtml, fetchBrandFromWebsite, mergeBrand } from '../src/brand.js';

const PAGE = `<!doctype html>
<html>
<head>
  <title>Nour Trading | HVAC &amp; Maintenance</title>
  <meta property="og:site_name" content="Nour Trading" />
  <meta property="og:image" content="/assets/logo.png" />
  <meta name="theme-color" content="#0B1B3A" />
  <link rel="icon" href="/favicon.ico" />
  <link rel="apple-touch-icon" href="/apple-touch.png" />
  <style>
    body { font-family: 'Cairo', sans-serif; color: #111827; background: #f8fafc; }
    .btn { background-color: #F59E0B; color: #ffffff; }
    .brand { color: rgb(11, 27, 58); }
  </style>
</head>
<body><img src="/img/company-logo-dark.svg" alt="logo" /></body>
</html>`;

describe('normalizeUrl', () => {
  it('adds a scheme when missing', () => {
    expect(normalizeUrl('example.com')?.toString()).toBe('https://example.com/');
  });

  it('rejects private and loopback hosts', () => {
    expect(normalizeUrl('http://localhost:3000')).toBeNull();
    expect(normalizeUrl('http://127.0.0.1')).toBeNull();
    expect(normalizeUrl('http://192.168.1.10')).toBeNull();
    expect(normalizeUrl('http://10.0.0.5')).toBeNull();
  });

  it('rejects non-http protocols and bare words', () => {
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeUrl('notahost')).toBeNull();
  });

  it('accepts a normal https url', () => {
    expect(normalizeUrl('https://nour.example/about')?.hostname).toBe('nour.example');
  });
});

describe('extractBrandFromHtml', () => {
  const result = extractBrandFromHtml(PAGE, 'https://nour.example/');

  it('takes the site name over the title tag', () => {
    expect(result.brand.name).toBe('Nour Trading');
  });

  it('resolves the logo to an absolute url', () => {
    expect(result.brand.logoUrl).toBe('https://nour.example/assets/logo.png');
  });

  it('prefers the theme-color meta as the primary colour', () => {
    expect(result.brand.primaryColor).toBe('#0b1b3a');
  });

  it('finds a second brand colour for the accent', () => {
    expect(result.signals.colors).toContain('#f59e0b');
  });

  it('ignores near-black and near-white as brand colours', () => {
    expect(result.signals.colors).not.toContain('#111827');
    expect(result.signals.colors).not.toContain('#ffffff');
  });

  it('ranks a background colour above a repeated text colour', () => {
    const page = `<html><head><style>
      body { color: #cc0000; }
      p { color: #cc0000; }
      a { color: #cc0000; }
      .cta { background-color: #0055aa; }
    </style></head></html>`;
    const out = extractBrandFromHtml(page, 'https://x.example/');
    expect(out.brand.primaryColor).toBe('#0055aa');
  });

  it('treats a css custom property as a brand signal', () => {
    const page = `<html><head><style>:root { --brand-primary: #0f766e; }</style></head></html>`;
    const out = extractBrandFromHtml(page, 'https://x.example/');
    expect(out.brand.primaryColor).toBe('#0f766e');
  });

  it('collects font families and drops generic keywords', () => {
    expect(result.signals.fonts).toContain('Cairo');
    expect(result.signals.fonts).not.toContain('sans-serif');
  });

  it('collects several logo candidates', () => {
    expect(result.signals.logoCandidates.length).toBeGreaterThan(1);
  });

  it('marks the kit as website sourced', () => {
    expect(result.brand.source).toBe('website');
  });

  it('returns an empty kit for a url it cannot parse', () => {
    const bad = extractBrandFromHtml('<html></html>', 'not a url');
    expect(bad.warnings).toContain('invalid_url');
  });

  it('warns when no brand colours exist', () => {
    const plain = extractBrandFromHtml('<html><head><title>X</title></head></html>', 'https://x.example');
    expect(plain.warnings).toContain('no_brand_colors_found');
  });
});

describe('fetchBrandFromWebsite', () => {
  it('does not call the network for an invalid url', async () => {
    let called = false;
    const res = await fetchBrandFromWebsite('http://localhost', {
      fetchImpl: (async () => { called = true; return new Response(''); }) as typeof fetch,
    });
    expect(called).toBe(false);
    expect(res.warnings).toContain('invalid_url');
  });

  it('parses a successful response', async () => {
    const res = await fetchBrandFromWebsite('https://nour.example', {
      fetchImpl: (async () =>
        new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })) as typeof fetch,
    });
    expect(res.brand.name).toBe('Nour Trading');
    expect(res.brand.website).toBe('https://nour.example/');
  });

  it('reports a non-html response instead of throwing', async () => {
    const res = await fetchBrandFromWebsite('https://nour.example/logo.png', {
      fetchImpl: (async () =>
        new Response('binary', { headers: { 'content-type': 'image/png' } })) as typeof fetch,
    });
    expect(res.warnings).toContain('not_html');
  });

  it('reports http failures', async () => {
    const res = await fetchBrandFromWebsite('https://nour.example', {
      fetchImpl: (async () => new Response('nope', { status: 500 })) as typeof fetch,
    });
    expect(res.warnings).toContain('http_500');
  });

  it('reports a network error instead of throwing', async () => {
    const res = await fetchBrandFromWebsite('https://nour.example', {
      fetchImpl: (async () => { throw new Error('boom'); }) as typeof fetch,
    });
    expect(res.warnings).toContain('fetch_failed');
  });
});

describe('mergeBrand', () => {
  it('keeps manual values and fills the gaps', () => {
    const merged = mergeBrand({ name: 'Manual', primaryColor: '#123456' }, { name: 'Fetched', accentColor: '#abcdef' });
    expect(merged.name).toBe('Manual');
    expect(merged.primaryColor).toBe('#123456');
    expect(merged.accentColor).toBe('#abcdef');
  });

  it('ignores empty fetched values', () => {
    const merged = mergeBrand({ name: 'Manual' }, { name: '', primaryColor: undefined });
    expect(merged.name).toBe('Manual');
  });
});
