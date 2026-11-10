import { describe, expect, it } from 'vitest';
import app from '../src/index.js';
import { parseSeedUrls } from '../src/scout/routes.js';

const env = {} as never;

const get = (path: string) => app.request(path, { method: 'GET' }, env);
const post = (path: string, body: unknown) =>
  app.request(
    path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );

describe('scout routes', () => {
  it('requires auth on every scout route', async () => {
    expect((await post('/scout/crawl', { urls: ['https://a.example/'] })).status).toBe(401);
    expect((await get('/scout/jobs/abc')).status).toBe(401);
    expect((await get('/scout/model/abc')).status).toBe(401);
    expect((await post('/scout/import', { items: [] })).status).toBe(401);
  });

  it('rejects an import without a valid jobId before touching the database', async () => {
    // The schema must require jobId: zod strips unknown keys, so an unvalidated
    // body would pass `''` into a uuid column.
    const { importInput } = await import('../src/scout/routes.js');
    expect(importInput.safeParse({ items: [{ description: 'x', unitPrice: 1, currency: 'EGP', sourceUrl: 'u' }] }).success).toBe(false);
    expect(importInput.safeParse({ jobId: 'not-a-uuid', items: [] }).success).toBe(false);
    expect(
      importInput.safeParse({
        jobId: '00000000-0000-0000-0000-000000000000',
        items: [{ description: 'x', unitPrice: 1, currency: 'EGP', sourceUrl: 'u' }],
      }).success,
    ).toBe(true);
  });

  it('registers the routes (401, not 404)', async () => {
    expect((await get('/scout/model/abc')).status).not.toBe(404);
  });

  it('guards the profile and apply routes too', async () => {
    expect((await get('/scout/profile/abc')).status).toBe(401);
    expect((await post('/scout/apply', { jobId: '00000000-0000-0000-0000-000000000000' })).status).toBe(401);
  });
});

describe('parseSeedUrls', () => {
  it('canonicalises, de-duplicates, and refuses private addresses', () => {
    const seeds = parseSeedUrls([
      'https://a.example/',
      'https://a.example',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:8080/',
      'not a url at all',
    ]);
    expect(seeds).toEqual(['https://a.example/']);
  });
  it('caps the seed list', () => {
    const many = Array.from({ length: 20 }, (_, i) => `https://a.example/p${i}`);
    expect(parseSeedUrls(many)).toHaveLength(5);
  });
});
