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

  const brief = {
    kind: 'slides',
    language: 'ar',
    currency: 'EGP',
    title: 'قالب',
    client: { name: '' },
    items: [],
    requirements: [],
    assumptions: [],
    slides: [],
  };

  it('plans a deck from a client-less design brief', async () => {
    const res = await post({ spec: brief });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.source).toBe('rules');
    expect((body.plan as { slides: unknown[] }).slides.length).toBeGreaterThan(0);
  });

  it('rejects a spec missing required fields', async () => {
    const res = await post({ spec: { kind: 'slides' } });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_spec' });
  });
});

describe('POST /design/preview', () => {
  const preview = (body: unknown) =>
    app.request(
      '/design/preview',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      env,
    );

  const plan = {
    direction: 'editorial',
    rationale: 'سبب',
    skills: ['layout'],
    theme: { background: 'solid', titleWeight: 800, scale: 1, radius: 12, decoration: 'bar' },
    slides: [{ title: 'الغلاف', bullets: ['نقطة أولى', 'نقطة ثانية'] }],
  };

  it('renders the edited plan to HTML without re-planning', async () => {
    const res = await preview({ plan, language: 'ar', brand: { name: 'النور' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.html).toContain('dir="rtl"');
    expect(body.html).toContain('الغلاف');
    expect(body.slideCount).toBe(1);
  });

  it('rejects an empty plan (a deck needs at least one slide)', async () => {
    const res = await preview({ plan: { ...plan, slides: [] } });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_plan' });
  });
});
