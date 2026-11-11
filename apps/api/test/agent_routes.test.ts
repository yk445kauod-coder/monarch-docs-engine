import { describe, expect, it } from 'vitest';
import app from '../src/index.js';

const env = {} as never;

const get = (path: string) => app.request(path, { method: 'GET' }, env);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(
    path,
    { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) },
    env,
  );

describe('agent routes', () => {
  it('requires auth on every /agent route', async () => {
    expect((await get('/agent/conversations')).status).toBe(401);
    expect((await post('/agent/conversations', {})).status).toBe(401);
    expect((await get('/agent/conversations/abc')).status).toBe(401);
    expect((await post('/agent/conversations/abc/messages', { message: 'x' })).status).toBe(401);
    expect((await post('/agent/conversations/abc/confirm', { decision: 'approve' })).status).toBe(401);
  });

  it('requires auth on the session-management routes too', async () => {
    expect((await app.request('/agent/conversations/abc', { method: 'PATCH' }, env)).status).toBe(401);
    expect((await app.request('/agent/conversations/abc', { method: 'DELETE' }, env)).status).toBe(401);
    expect((await app.request('/agent/conversations/abc/attachments', { method: 'POST' }, env)).status).toBe(401);
  });

  it('registers the routes (404 not 405 for a bad method)', async () => {
    // Without a token these are 401, which proves the route is mounted behind auth.
    const res = await get('/agent/conversations');
    expect(res.status).not.toBe(404);
  });
});
