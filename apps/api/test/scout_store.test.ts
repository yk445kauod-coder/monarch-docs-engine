import { describe, expect, it } from 'vitest';
import { importPricesToStaging } from '../src/scout/store.js';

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
