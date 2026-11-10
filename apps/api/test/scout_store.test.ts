import { describe, expect, it } from 'vitest';
import { importPricesToStaging, saveEntities } from '../src/scout/store.js';

describe('importPricesToStaging', () => {
  it('creates an inactive staging list and writes provenance', async () => {
    const calls: string[] = [];
    const sql = (async (strings: TemplateStringsArray) => {
      const q = strings.join('?');
      calls.push(q);
      if (q.includes('insert into price_lists')) return [{ id: 'list-1' }];
      return [];
    }) as any;
    const out = await importPricesToStaging(sql, 'org-1', 'job-1', [
      { description: 'صيانة', uom: 'وحدة', unitPrice: 1000, currency: 'EGP', sourceUrl: 'https://a.example/' },
    ]);
    expect(out.inserted).toBe(1);
    expect(calls.some((c) => c.includes('is_active') && c.includes('false'))).toBe(true);
  });
});

describe('saveEntities', () => {
  it('writes every entity and relation with its citation', async () => {
    const calls: string[] = [];
    const sql = (async (strings: TemplateStringsArray) => {
      calls.push(strings.join('?'));
      return [];
    }) as any;
    await saveEntities(
      sql,
      'org-1',
      'job-1',
      [{ type: 'service', name: 'تركيب', attributes: {}, sourceUrl: 'https://a.example/', confidence: 0.9 }],
      [{ from: 'تركيب', to: 'صيانة', kind: 'related', sourceUrl: 'https://a.example/' }],
    );
    const entityWrites = calls.filter((c) => c.includes('insert into site_entities'));
    const relationWrites = calls.filter((c) => c.includes('insert into site_relations'));
    expect(entityWrites).toHaveLength(1);
    expect(relationWrites).toHaveLength(1);
    expect(entityWrites[0]).toContain('source_url');
  });
});

