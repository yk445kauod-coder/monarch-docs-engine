import { describe, it, expect, vi } from 'vitest';

// Capture every tenant-scoped statement so we can assert on the release SQL
// without a live database. `db()` returns a tagged template; we record the
// interpolated values and the query text.
const calls: { text: string; values: unknown[] }[] = [];
vi.mock('../src/db.js', () => ({
  db: (_env: unknown, _orgId: string) => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?'), values });
    return Promise.resolve([]);
  },
  adminDb: () => () => Promise.resolve([]),
}));

const { releaseDocument } = await import('../src/quota.js');

describe('releaseDocument', () => {
  it('decrements the document counter for the current period, never below zero', async () => {
    calls.length = 0;
    await releaseDocument({} as never, 'org-1');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain('greatest(documents_created - 1, 0)');
    expect(calls[0]!.text).toContain('usage_counters');
    expect(calls[0]!.values).toContain('org-1');
  });
});
