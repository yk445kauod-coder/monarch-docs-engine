import { describe, expect, it } from 'vitest';
import { DocumentSpecSchema, type BrandKit, type DocumentSpec } from '@monarch/schema';
import { AGENT_TOOLS, ALL_AGENT_TOOLS, EXTRA_TOOL_DEFS, LIST_TOOLS_TOOL, GATED_TOOLS, isGated, summarizeAction, executeTool } from '../src/agent/tools.js';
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
    listClients: async () => [{ id: 'c1', name: 'شركة النور' }],
    findClient: async () => null,
    createClient: async () => ({ id: 'c-new' }),
    extract: async () => spec,
    audit: async () => ({ computed: {} as any, audit: { verdict: 'ok', findings: [] } as any }),
    createDocument: async () => ({ id: 'd-new', serial: 'QT-1' }),
    getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'QT-1', archived: false }),
    updateDocument: async () => ({
      ok: true,
      document: { id: 'd1', kind: 'quote', spec, status: 'ok', serial: 'QT-1', archived: false },
    }),
    render: async () => ({ ok: true, bytes: 3, key: 'k' }),
    listDocuments: async () => [],
    send: async () => ({ ok: true }),
    setArchived: async () => true,
    deleteDocument: async () => true,
    crawlSite: async () => ({ jobId: 'job-1' }),
    siteModel: async () => ({
      seedUrls: ['https://a.example/'],
      brand: {},
      pages: [],
      entities: [{ type: 'service', name: 'صيانة', attributes: {}, sourceUrl: 'https://a.example/', confidence: 1 }],
      relations: [],
      notes: [],
    }),
    importPrices: async () => ({ listId: 'list-1', inserted: 2 }),
    ...overrides,
  };
}

const env = {} as any;

describe('agent tools', () => {
  it('marks send and delete gated, the rest safe', () => {
    expect(isGated('doc.send')).toBe(true);
    expect(isGated('doc.delete')).toBe(true);
    expect(isGated('doc.create')).toBe(false);
    expect([...GATED_TOOLS]).toEqual(['doc.send', 'doc.delete', 'site.crawl', 'pricelist.import']);
    expect(ALL_AGENT_TOOLS.map((t) => t.name)).toContain('doc.update');
    expect(ALL_AGENT_TOOLS.map((t) => t.name)).toContain('doc.create');
  });

  it('offers a lean first-step catalogue and holds the rest behind list_tools', () => {
    // The provider is billed for the whole catalogue on every step, so the
    // first step must not carry all twenty tools.
    expect(AGENT_TOOLS.length).toBeLessThan(ALL_AGENT_TOOLS.length);
    expect(AGENT_TOOLS.map((t) => t.name)).toContain('list_tools');
    expect(AGENT_TOOLS.map((t) => t.name)).toContain('doc.create');
    // Nothing is lost: every tool is either core or held back.
    const offered = new Set([...AGENT_TOOLS, ...EXTRA_TOOL_DEFS].map((t) => t.name));
    for (const t of ALL_AGENT_TOOLS) expect(offered.has(t.name)).toBe(true);
    expect(EXTRA_TOOL_DEFS.map((t) => t.name)).toContain('doc.send');
  });

  it('list_tools returns the held-back catalogue without executing anything', async () => {
    const out = await executeTool(fakeAgentServices(), env, 'org-1', LIST_TOOLS_TOOL.name, {});
    expect(out.ok).toBe(true);
    const names = (out.result as { name: string }[]).map((t) => t.name);
    expect(names).toContain('doc.send');
    expect(names).toContain('doc.render');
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
      getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'Q-1', archived: false }),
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

  it('exposes the new tools and does not gate them', () => {
    const names = ALL_AGENT_TOOLS.map((t) => t.name);
    for (const name of ['client.list', 'doc.list', 'doc.duplicate', 'doc.render', 'doc.archive']) {
      expect(names).toContain(name);
      expect(isGated(name)).toBe(false);
    }
  });

  it('gates site.crawl and pricelist.import, leaves site.entities safe', () => {
    const names = ALL_AGENT_TOOLS.map((t) => t.name);
    for (const name of ['site.crawl', 'site.entities', 'pricelist.import']) {
      expect(names).toContain(name);
    }
    expect(isGated('site.crawl')).toBe(true);
    expect(isGated('pricelist.import')).toBe(true);
    expect(isGated('site.entities')).toBe(false);
  });

  it('site.entities returns the model', async () => {
    const out = await executeTool(fakeAgentServices(), env, 'org-1', 'site.entities', { jobId: 'job-1' });
    expect(out.ok).toBe(true);
    expect((out as any).result.entities[0].name).toBe('صيانة');
  });

  it('site.crawl refuses an empty url list', async () => {
    const out = await executeTool(fakeAgentServices(), env, 'org-1', 'site.crawl', { urls: [] });
    expect(out.ok).toBe(false);
  });

  it('rejects an invalid spec instead of writing it to the database', async () => {
    let created = false;
    const services = fakeAgentServices({
      createDocument: async () => {
        created = true;
        return { id: 'x', serial: 'X' };
      },
    });
    const out = await executeTool(services, env, 'org-1', 'doc.create', { spec: { kind: 'not-a-kind' } });
    expect(out.ok).toBe(false);
    expect(out.error).toBe('invalid_spec');
    expect(created).toBe(false);
  });

  it('rejects an invalid spec on update too', async () => {
    let updated = false;
    const services = fakeAgentServices({
      updateDocument: async () => {
        updated = true;
        return { ok: true, document: { id: 'd1', kind: 'quote', spec, status: 'ok', serial: 'Q', archived: false } };
      },
    });
    const out = await executeTool(services, env, 'org-1', 'doc.update', { id: 'd1', spec: null });
    expect(out.ok).toBe(false);
    expect(updated).toBe(false);
  });

  it('surfaces already_sent from update rather than pretending it worked', async () => {
    const services = fakeAgentServices({
      updateDocument: async () => ({ ok: false, error: 'already_sent' }),
    });
    const out = await executeTool(services, env, 'org-1', 'doc.update', { id: 'd1', spec });
    expect(out).toMatchObject({ ok: false, error: 'already_sent' });
  });

  it('duplicates a sent document into a new draft without its serial', async () => {
    let sent: unknown;
    const services = fakeAgentServices({
      getDocument: async () => ({ id: 'd1', spec: { ...spec, serial: 'QT-9' }, status: 'sent', serial: 'QT-9', archived: false }),
      createDocument: async (_org, incoming) => {
        sent = incoming;
        return { id: 'd-new', serial: 'QT-10' };
      },
    });
    const out = await executeTool(services, env, 'org-1', 'doc.duplicate', { id: 'd1' });
    expect(out.ok).toBe(true);
    expect((sent as { serial?: string }).serial).toBeUndefined();
  });

  it('refuses to render an unknown format', async () => {
    let rendered = false;
    const services = fakeAgentServices({
      render: async () => {
        rendered = true;
        return { ok: true, bytes: 1, key: null };
      },
    });
    const out = await executeTool(services, env, 'org-1', 'doc.render', { id: 'd1', format: 'exe' });
    expect(out.ok).toBe(false);
    expect(out.error).toBe('invalid_format');
    expect(rendered).toBe(false);
  });

  it('refuses to send an archived document', async () => {
    let sendCalled = false;
    const services = fakeAgentServices({
      getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'Q-1', archived: true }),
      send: async () => {
        sendCalled = true;
        return { ok: true };
      },
    });
    const out = await executeTool(services, env, 'org-1', 'doc.send', { id: 'd1', acknowledge: true });
    expect(out).toMatchObject({ ok: false, error: 'document_archived' });
    expect(sendCalled).toBe(false);
  });

  it('clamps a model-supplied list limit', async () => {
    let seen = 0;
    const services = fakeAgentServices({
      listDocuments: async (_org, opts) => {
        seen = opts.limit;
        return [];
      },
    });
    await executeTool(services, env, 'org-1', 'doc.list', { limit: 1e9 });
    expect(seen).toBe(100);
    await executeTool(services, env, 'org-1', 'doc.list', { limit: -5 });
    expect(seen).toBe(1);
  });
});
