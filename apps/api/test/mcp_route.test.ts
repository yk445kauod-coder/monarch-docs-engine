import { describe, expect, it, vi } from 'vitest';

// The transport is the part real clients tripped on, so it gets a route test:
// GET must not hang, a bare `Accept: application/json` must not 406, and CORS
// preflight must answer. The DB is mocked — the point is the HTTP behaviour.
const channel = { org_id: 'org-1' };
const plan = {
  id: 'agency',
  name: 'Agency',
  price_monthly_usd: 99,
  price_monthly_egp: 0,
  tagline: null,
  documents_per_month: null,
  seats: null,
  whatsapp_enabled: true,
  webhooks_enabled: true,
  mcp_enabled: true,
  telegram_enabled: true,
  scout_pages_per_month: null,
};

vi.mock('../src/db.js', () => ({
  // resolveMcpOrg reads the channel through adminDb, then loadOrgPlan reads the
  // plan through db; the two calls are told apart by which helper was used.
  adminDb: () => () => Promise.resolve([channel]),
  db: () => () => Promise.resolve([plan]),
  type: {},
}));

const { default: app } = await import('../src/index.js');

const KEY = 'test-key';
const AUTH = { Authorization: `Bearer ${KEY}` };
const ENV = { ENVIRONMENT: 'test', DEFAULT_TAX_RATE: '14', APP_ORIGIN: '' };
const INIT = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } },
});

describe('MCP route transport', () => {
  it('answers CORS preflight without auth', async () => {
    const res = await app.request('/mcp', { method: 'OPTIONS' }, ENV as never);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('answers GET with a live SSE stream that flushes immediately', async () => {
    const res = await app.request('/mcp', { method: 'GET', headers: AUTH }, ENV as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    // The first chunk must arrive without waiting for a server-initiated
    // message; clients hang on a stream that opens with no bytes.
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain(': connected');
    await reader.cancel();
  });

  it('rejects a missing key with 401', async () => {
    const res = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: INIT,
      },
      ENV as never,
    );
    expect(res.status).toBe(401);
  });

  it('accepts a bare `Accept: application/json` instead of returning 406', async () => {
    const res = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...AUTH },
        body: INIT,
      },
      ENV as never,
    );
    expect(res.status).toBe(200);
    expect((await res.json()).result.serverInfo.name).toBe('monarch');
  });

  it('accepts the spec-correct Accept header', async () => {
    const res = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...AUTH },
        body: INIT,
      },
      ENV as never,
    );
    expect(res.status).toBe(200);
    expect((await res.json()).result.serverInfo.name).toBe('monarch');
  });
});
