import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMonarchMcpServer, type McpServices } from '../src/mcp.js';
import { DocumentSpecSchema, type BrandKit, type DocumentSpec } from '@monarch/schema';
import { calc, audit } from '@monarch/engine';

const spec: DocumentSpec = DocumentSpecSchema.parse({
  kind: 'quote',
  title: 'عرض سعر',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة الأمل' },
  items: [
    { description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 1000, total: 2000 },
    { description: 'قطع غيار', qty: 1, uom: 'وحدة', unitPrice: 500, total: 500 },
  ],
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

/** A fake service layer; the point under test is the protocol, not Postgres. */
function fakeServices(overrides: Partial<McpServices> = {}): McpServices {
  const computed = calc(spec);
  return {
    getBrand: async () => brand,
    searchPriceList: async (_org, query) =>
      query === 'none'
        ? []
        : [{ description: 'صيانة', uom: 'وحدة', unitPrice: 1000 }],
    extract: async () => spec,
    audit: async () => ({
      computed,
      audit: audit({ spec, computed, priceList: [], history: [], defaults: { taxRate: 14 } }),
    }),
    render: async () => new Uint8Array([1, 2, 3, 4]),
    listDocuments: async () => [
      { id: 'd1', kind: 'quote', serial: 'Q-1', status: 'ok', created_at: '2026-01-01T00:00:00Z' },
    ],
    crawl: async () => ({ jobId: 'job-1' }),
    siteModel: async () => ({
      seedUrls: ['https://a.example/'],
      brand: {},
      pages: [],
      entities: [{ type: 'service', name: 'صيانة', attributes: {}, sourceUrl: 'https://a.example/', confidence: 1 }],
      relations: [],
      notes: [],
    }),
    ...overrides,
  };
}

/** Connect a real MCP client to the server over an in-memory transport pair. */
async function connect(services: McpServices, orgId = 'org-1') {
  const server = createMonarchMcpServer(services, orgId);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

const payload = (result: any) => JSON.parse(result.content[0].text);

describe('Monarch MCP server', () => {
  it('lists the engine tools and the scout tools', async () => {
    const client = await connect(fakeServices());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'brand.get',
        'doc.audit',
        'doc.extract',
        'doc.list',
        'doc.render',
        'pricelist.search',
        'scout.crawl',
        'scout.model',
      ].sort(),
    );
    await client.close();
  });

  it('scout.crawl starts a job and scout.model reads it back', async () => {
    const client = await connect(fakeServices());
    const started = payload(await client.callTool({ name: 'scout.crawl', arguments: { urls: ['https://a.example/'] } }));
    expect(started.jobId).toBe('job-1');
    const model = payload(await client.callTool({ name: 'scout.model', arguments: { jobId: 'job-1' } }));
    expect(model.model.entities[0].name).toBe('صيانة');
    await client.close();
  });

  it('scout.crawl requires urls', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({ name: 'scout.crawl', arguments: {} });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('brand.get returns the brand kit', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({ name: 'brand.get', arguments: {} });
    expect(payload(res).brand.name).toBe('Monarch');
    await client.close();
  });

  it('pricelist.search filters by query', async () => {
    const client = await connect(fakeServices());
    const hit = payload(await client.callTool({ name: 'pricelist.search', arguments: { query: 'صيانة' } }));
    expect(hit.items).toHaveLength(1);
    const miss = payload(
      await client.callTool({ name: 'pricelist.search', arguments: { query: 'none' } }),
    );
    expect(miss.items).toHaveLength(0);
    await client.close();
  });

  it('doc.extract returns spec, computed totals and an audit verdict', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({ name: 'doc.extract', arguments: { text: 'عرض سعر صيانة' } });
    const body = payload(res);
    expect(body.spec.client.name).toBe('شركة الأمل');
    expect(body.computed).toBeTruthy();
    expect(['ok', 'review', 'blocked']).toContain(body.audit.verdict);
    await client.close();
  });

  it('doc.extract requires text', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({ name: 'doc.extract', arguments: {} });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('doc.render returns base64 bytes and never a file object', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({
      name: 'doc.render',
      arguments: { spec, format: 'docx' },
    });
    const body = payload(res);
    expect(body.encoding).toBe('base64');
    expect(body.bytes).toBe(4);
    expect(Buffer.from(body.base64, 'base64')).toEqual(Buffer.from([1, 2, 3, 4]));
    await client.close();
  });

  it('doc.audit rejects an invalid spec', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({ name: 'doc.audit', arguments: { spec: { kind: 'nope' } } });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('doc.audit names the failing field so a client can fix its spec', async () => {
    const client = await connect(fakeServices());
    // A line item without `uom` is the mistake a model makes most often; the
    // error has to say *which* field, not just "invalid spec".
    const res = await client.callTool({
      name: 'doc.audit',
      arguments: { spec: { ...spec, items: [{ description: 'بند', qty: 1, unitPrice: 10 }] } },
    });
    expect(res.isError).toBe(true);
    const text = res.content[0] && (res.content[0] as { text: string }).text;
    expect(text).toContain('items');
    expect(text).toContain('uom');
    await client.close();
  });

  it('doc.list returns the org documents', async () => {
    const client = await connect(fakeServices());
    const body = payload(await client.callTool({ name: 'doc.list', arguments: { limit: 5 } }));
    expect(body.documents[0].serial).toBe('Q-1');
    await client.close();
  });

  it('unknown tool returns an error result, not a crash', async () => {
    const client = await connect(fakeServices());
    const res = await client.callTool({ name: 'nope', arguments: {} });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('scopes every call to the org the server was built for', async () => {
    const seen: string[] = [];
    const client = await connect(
      fakeServices({
        getBrand: async (orgId) => {
          seen.push(orgId);
          return brand;
        },
      }),
      'org-42',
    );
    await client.callTool({ name: 'brand.get', arguments: {} });
    expect(seen).toEqual(['org-42']);
    await client.close();
  });
});
