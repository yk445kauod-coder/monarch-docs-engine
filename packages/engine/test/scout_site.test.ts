import { describe, expect, it } from 'vitest';
import { mergeBrandFromPages, pageGraph, assembleSite } from '../src/scout/site.js';
import type { PageDoc } from '../src/scout/types.js';

const page = (url: string, over: Partial<PageDoc> = {}): PageDoc => ({ url, role: 'other', title: '', text: 'x', textHash: 'h', links: [], brand: {}, structured: [], contacts: {}, warnings: [], ...over });

describe('mergeBrandFromPages', () => {
  it('prefers the home page brand and fills gaps from others', () => {
    const brand = mergeBrandFromPages([
      page('https://a.example/', { role: 'home', brand: { name: 'Nour', primaryColor: '#0b1b3a' } }),
      page('https://a.example/about', { brand: { phone: '+2010' } }),
    ]);
    expect(brand.name).toBe('Nour');
    expect(brand.primaryColor).toBe('#0b1b3a');
    expect(brand.phone).toBe('+2010');
  });
});

describe('pageGraph', () => {
  it('links a page to the pages it points at', () => {
    const rels = pageGraph([
      page('https://a.example/', { links: ['https://a.example/about'] }),
      page('https://a.example/about'),
    ]);
    expect(rels).toEqual([{ from: 'https://a.example/', to: 'https://a.example/about', kind: 'mentions', sourceUrl: 'https://a.example/' }]);
  });
});

describe('assembleSite', () => {
  it('produces a SiteModel and drops a relation whose page was not crawled', () => {
    const site = assembleSite(
      ['https://a.example/'],
      [page('https://a.example/')],
      [{ type: 'service', name: 'صيانة', attributes: {}, sourceUrl: 'https://a.example/', confidence: 1 }],
      [
        { from: 'https://a.example/', to: 'صيانة', kind: 'offers', sourceUrl: 'https://a.example/' },
        { from: 'https://ghost.example/', to: 'صيانة', kind: 'offers', sourceUrl: 'https://ghost.example/' },
      ],
      [],
    );
    expect(site.entities).toHaveLength(1);
    expect(site.relations).toHaveLength(1);
  });
});
