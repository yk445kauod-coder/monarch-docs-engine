import { describe, expect, it } from 'vitest';
import { readMeta, readJsonLd, readStructured, pageLinks } from '../src/scout/page.js';
import { parsePage } from '../src/scout/dom.js';

const html = `<html lang="ar"><head>
<title>Nour | خدمات</title>
<meta property="og:site_name" content="Nour">
<meta property="og:image" content="/logo.png">
<meta name="theme-color" content="#0B1B3A">
<link rel="canonical" href="https://a.example/">
<script type="application/ld+json">{"@type":"Organization","name":"Nour","telephone":"+2010"}</script>
</head><body>
<a href="/services">خدمات</a><a href="/contact">تواصل</a>
<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">مكيف</span></div>
</body></html>`;

describe('readMeta', () => {
  it('reads title, language, og, theme colour and canonical', () => {
    const m = readMeta(parsePage(html));
    expect(m.title).toBe('Nour | خدمات');
    expect(m.language).toBe('ar');
    expect(m.og.site_name).toBe('Nour');
    expect(m.themeColor).toBe('#0B1B3A');
    expect(m.canonical).toBe('https://a.example/');
  });
});

describe('readJsonLd', () => {
  it('parses the JSON-LD block', () => {
    const blocks = readJsonLd(parsePage(html));
    expect(blocks).toHaveLength(1);
    expect((blocks[0] as any).name).toBe('Nour');
  });
  it('ignores a malformed block instead of throwing', () => {
    expect(readJsonLd(parsePage('<script type="application/ld+json">{oops</script>'))).toEqual([]);
  });
});

describe('readStructured', () => {
  it('includes microdata items as well as JSON-LD', () => {
    const s = readStructured(parsePage(html)) as any[];
    expect(s.some((x) => x.name === 'Nour')).toBe(true);
    expect(s.some((x) => x.name === 'مكيف')).toBe(true);
  });
});

describe('pageLinks', () => {
  it('returns canonical same-origin links', () => {
    const links = pageLinks(parsePage(html), 'https://a.example/');
    expect(links).toContain('https://a.example/services');
    expect(links).toContain('https://a.example/contact');
  });
});
