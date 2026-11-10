import { describe, expect, it } from 'vitest';
import { parseEntities, extractEntities, buildEntityPrompt } from '../src/scout/extract_entities.js';
import type { PageDoc } from '../src/scout/types.js';

const page = (url: string, text = 'x'): PageDoc => ({ url, role: 'other', title: '', text, textHash: 'h', links: [], brand: {}, structured: [], contacts: {}, warnings: [] });

describe('parseEntities', () => {
  it('keeps entities that cite a crawled page and drops the rest', () => {
    const reply = JSON.stringify({
      entities: [
        { type: 'service', name: 'صيانة', sourceUrl: 'https://a.example/services' },
        { type: 'price', name: 'تركيب', unitPrice: 500, currency: 'EGP', sourceUrl: 'https://ghost.example/' },
      ],
      relations: [{ from: 'https://a.example/', to: 'صيانة', kind: 'offers', sourceUrl: 'https://a.example/' }],
    });
    const out = parseEntities(reply, new Set(['https://a.example/', 'https://a.example/services']));
    expect(out.entities).toHaveLength(1);
    expect(out.entities[0]!.name).toBe('صيانة');
    expect(out.relations).toHaveLength(1);
  });
  it('drops a price with no unitPrice', () => {
    const reply = JSON.stringify({ entities: [{ type: 'price', name: 'x', sourceUrl: 'https://a.example/' }], relations: [] });
    expect(parseEntities(reply, new Set(['https://a.example/'])).entities).toHaveLength(0);
  });
  it('returns empty on unparseable text instead of throwing', () => {
    expect(parseEntities('sorry, I cannot', new Set(['https://a.example/']))).toEqual({ entities: [], relations: [] });
  });
});

describe('extractEntities', () => {
  it('caps the pages sent to the model and counts them', async () => {
    const provider = { name: 'p', chat: async () => ({ text: '{"entities":[],"relations":[]}', toolCalls: [] }) };
    const pages = Array.from({ length: 20 }, (_, i) => page(`https://a.example/p${i}`));
    const out = await extractEntities(provider as any, pages, 3);
    expect(out.usedAi).toBe(3);
  });
});

describe('buildEntityPrompt', () => {
  it('includes each page url so the model can cite it', () => {
    const p = buildEntityPrompt([page('https://a.example/services', 'صيانة مكيفات')]);
    expect(p.user).toContain('https://a.example/services');
  });
});
