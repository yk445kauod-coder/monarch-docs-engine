import { describe, expect, it } from 'vitest';
import app from '../src/index.js';

/** No provider keys in the env, so the deterministic designer runs. */
const env = {} as never;

const spec = {
  kind: 'slides',
  title: 'عرض سعر صيانة مكيفات',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة الأمل' },
  items: [
    { description: 'صيانة مكيفات', qty: 2, uom: 'وحدة', unitPrice: 1500, total: 3000 },
    { description: 'تركيب مروحة', qty: 1, uom: 'وحدة', unitPrice: 850, total: 850 },
  ],
  taxRate: 14,
  paymentTerms: '50% مقدم',
};

const post = (body: unknown) =>
  app.request(
    '/design/plan',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );

describe('POST /design/plan', () => {
  it('plans a deck and returns a preview without persisting anything', async () => {
    const res = await post({ spec, brand: { name: 'النور', primaryColor: '#0B1B3A' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.source).toBe('rules');
    expect(typeof body.direction).toBe('string');
    expect((body.archetypes as string[]).length).toBeGreaterThan(2);
    expect((body.html as string)).toContain('dir="rtl"');
  });

  it('omits the preview when preview is false', async () => {
    const res = await post({ spec, preview: false });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.html).toBeUndefined();
    expect(body.plan).toBeDefined();
  });

  it('rejects a malformed spec', async () => {
    const res = await post({ spec: { kind: 'slides' } });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_spec' });
  });
});
