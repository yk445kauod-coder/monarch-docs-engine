import { describe, it, expect, vi } from 'vitest';
import type { DocumentSpec } from '@monarch/schema';

// A create that spends a quota credit but then fails to insert must hand the
// credit back, or the owner silently loses one of their monthly documents.
const released: string[] = [];

vi.mock('../src/quota.js', () => ({
  consumeDocument: async () => ({ allowed: true, used: 1, limit: 10, plan: 'free' }),
  releaseDocument: async (_env: unknown, orgId: string) => {
    released.push(orgId);
  },
  consumeScoutPages: async () => ({ allowed: true, used: 1, limit: 100, plan: 'free' }),
  loadOrgPlan: async () => ({ id: 'free', documentsPerMonth: 10 }),
}));

vi.mock('../src/db.js', () => ({
  db: () => () => Promise.resolve([]),
  adminDb: () => () => Promise.resolve([]),
}));

vi.mock('../src/services.js', () => ({
  CONTENT_TYPES: {},
  loadBrand: async () => ({}),
  auditContext: async () => ({ priceList: [], history: [], brand: {} }),
  extractSpec: async () => ({}),
  computeAndAudit: async () => ({ computed: {}, report: { verdict: 'ok', findings: [] } }),
  insertDocument: async () => {
    throw new Error('insert boom');
  },
  resolveClientId: async () => null,
  resolveDesign: async () => ({ design: {} }),
  emptyDesign: () => ({}),
  renderOne: async () => new Uint8Array(),
}));

const { agentServices } = await import('../src/agent/tools.js');

describe('agent createDocument quota release', () => {
  it('returns the credit when the insert throws', async () => {
    released.length = 0;
    const services = agentServices({} as never, 'org-1');
    const spec = { kind: 'quote', items: [] } as unknown as DocumentSpec;
    await expect(services.createDocument('org-1', spec, null)).rejects.toThrow('insert boom');
    expect(released).toEqual(['org-1']);
  });
});
