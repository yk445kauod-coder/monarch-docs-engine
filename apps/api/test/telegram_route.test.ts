import { describe, expect, it, vi } from 'vitest';

// The webhook is the only public surface of the channel door, so it is worth a
// route test. The DB is mocked: the point is the routing, the secret check, and
// the "no bot token" short-circuit — not Postgres.
let channel: unknown = null;
let delivery: unknown = null;
vi.mock('../src/db.js', () => ({
  db: () => () => Promise.resolve(delivery ? [delivery] : []),
  adminDb: () => () => Promise.resolve(channel ? [channel] : []),
  type: {},
}));

const { default: app } = await import('../src/index.js');

const channelRow = {
  id: 'ch-1',
  org_id: 'org-1',
  type: 'telegram',
  label: null,
  config: { source: 'tg', signingSecret: 's', webhookSecret: 'secret123' },
  enabled: true,
  last_used_at: null,
};

const post = (path: string, body: unknown, env: unknown = {}) =>
  app.request(
    path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env as never,
  );

describe('telegram webhook route', () => {
  it('404s an unknown secret', async () => {
    channel = null;
    delivery = null;
    const res = await post('/channels/telegram/nope', { update_id: 1, message: { chat: { id: 5 }, text: 'hi' } });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('unknown_channel');
  });

  it('acknowledges a non-text update without running a turn', async () => {
    channel = channelRow;
    delivery = { id: 'd1' };
    const res = await post('/channels/telegram/secret123', { update_id: 2, message: { chat: { id: 5 }, sticker: {} } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('reports not_configured when the bot token is absent', async () => {
    channel = channelRow;
    delivery = { id: 'd1' };
    const res = await post(
      '/channels/telegram/secret123',
      { update_id: 3, message: { chat: { id: 5 }, text: 'اعمل عرض سعر' } },
      {},
    );
    expect(res.status).toBe(200);
    expect((await res.json()).error).toBe('not_configured');
  });
});
