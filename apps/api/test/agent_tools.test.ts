import { describe, expect, it } from 'vitest';
import { DocumentSpecSchema, type BrandKit, type DocumentSpec } from '@monarch/schema';
import { AGENT_TOOLS, GATED_TOOLS, isGated, summarizeAction, executeTool } from '../src/agent/tools.js';
import type { AgentServices } from '../src/agent/tools.js';

const spec: DocumentSpec = DocumentSpecSchema.parse({
  kind: 'quote',
  title: 'عرض سعر',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة الأمل' },
  items: [{ description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 1000, total: 2000 }],
  taxRate: 14,
});

const brand: BrandKit = {
  name: 'Monarch',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  inkColor: '#111827',
  surfaceColor: '#F8FAFC',
  arabicFont: 'ibm-plex-arabic',
  latinFont: 'inter',
  fontFamily: 'Reem Kufi',
  templateId: 'professional',
  source: 'manual',
};

/** Fake service layer; the point under test is the tool dispatch, not Postgres. */
function fakeAgentServices(overrides: Partial<AgentServices> = {}): AgentServices {
  return {
    getBrand: async () => brand,
    searchPriceList: async () => [{ description: 'صيانة', uom: 'وحدة', unitPrice: 1000 }],
    findClient: async () => null,
    createClient: async () => ({ id: 'c-new' }),
    extract: async () => spec,
    audit: async () => ({ computed: {} as any, audit: { verdict: 'ok', findings: [] } as any }),
    createDocument: async () => ({ id: 'd-new', serial: 'QT-1' }),
    getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'QT-1' }),
    updateDocument: async () => ({ id: 'd1' }),
    render: async () => new Uint8Array([1, 2, 3]),
    listDocuments: async () => [],
    send: async () => ({ ok: true }),
    deleteDocument: async () => true,
    ...overrides,
  };
}

const env = {} as any;

describe('agent tools', () => {
  it('marks send and delete gated, the rest safe', () => {
    expect(isGated('doc.send')).toBe(true);
    expect(isGated('doc.delete')).toBe(true);
    expect(isGated('doc.create')).toBe(false);
    expect([...GATED_TOOLS]).toEqual(['doc.send', 'doc.delete']);
    expect(AGENT_TOOLS.map((t) => t.name)).toContain('doc.update');
    expect(AGENT_TOOLS.map((t) => t.name)).toContain('doc.create');
  });

  it('renders the summary from args in code, not from the model', () => {
    const args = { id: 'd1', serial: 'QT-1', to: 'شركة النور' };
    const ctx = { documentSerial: 'QT-1', recipient: 'شركة النور' };
    expect(summarizeAction('doc.send', args, ctx)).toContain('QT-1');
    expect(summarizeAction('doc.send', args, ctx)).toContain('شركة النور');
    expect(summarizeAction('doc.delete', { serial: 'QT-2' }, {})).toContain('QT-2');
  });

  it('never touches another org: a foreign document id resolves to not-found', async () => {
    const services = fakeAgentServices({
      getDocument: async (orgId, id) =>
        orgId === 'org-1' && id === 'mine' ? { id, spec, status: 'draft', serial: 'Q-1' } : null,
    });
    const mine = await executeTool(services, env, 'org-1', 'doc.get', { id: 'mine' });
    const theirs = await executeTool(services, env, 'org-1', 'doc.get', { id: 'theirs' });
    expect(mine.ok).toBe(true);
    expect(theirs).toMatchObject({ ok: false });
  });

  it('gates doc.send behind decideSend: a blocked document cannot be sent', async () => {
    let sendCalled = false;
    const services = fakeAgentServices({
      getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'Q-1' }),
      audit: async () => ({
        computed: {} as any,
        audit: { verdict: 'blocked', findings: [{ code: 'TOTAL_MISMATCH', level: 'error', message: 'x' }] } as any,
      }),
      send: async () => {
        sendCalled = true;
        return { ok: true };
      },
    });
    const out = await executeTool(services, env, 'org-1', 'doc.send', { id: 'd1', acknowledge: true });
    expect(out.ok).toBe(false);
    expect(sendCalled).toBe(false);
  });

  it('a review document needs acknowledge: true', async () => {
    const services = fakeAgentServices({
      getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'Q-1' }),
      audit: async () => ({
        computed: {} as any,
        audit: { verdict: 'review', findings: [{ code: 'NO_VALIDITY', level: 'warn', message: 'x' }] } as any,
      }),
    });
    const without = await executeTool(services, env, 'org-1', 'doc.send', { id: 'd1' });
    const with_ = await executeTool(services, env, 'org-1', 'doc.send', { id: 'd1', acknowledge: true });
    expect(without.ok).toBe(false);
    expect(with_.ok).toBe(true);
  });
});
