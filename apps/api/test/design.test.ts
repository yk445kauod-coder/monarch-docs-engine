import { describe, expect, it, vi } from 'vitest';

// The design routes are behind auth, and planning spends AI neurons. The DB is
// mocked so the session check is deterministic and no Postgres is involved.
// The brands query returns one row so the org-brand fallback can be asserted.
const brandRow = {
  name: 'شركة النور',
  colors: { primary: '#0B1B3A', accent: '#F59E0B' },
  logo_url: null,
  source: 'manual',
};
vi.mock('../src/db.js', () => ({
  db: () => (strings: TemplateStringsArray) => {
    const sql = strings.join(' ');
    if (sql.includes('from brands')) return Promise.resolve([brandRow]);
    return Promise.resolve([]);
  },
  adminDb: () => () =>
    Promise.resolve([{ user_id: 'u1', org_id: 'o1', expires_at: new Date(Date.now() + 3_600_000).toISOString() }]),
  type: {},
}));

const { default: app } = await import('../src/index.js');

/** No provider keys in the env, so the deterministic designer runs. */
const env = {} as never;
const auth = { Authorization: 'Bearer test-session' };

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

const post = (body: unknown, headers: Record<string, string> = auth) =>
  app.request(
    '/design/plan',
    { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) },
    env,
  );

describe('POST /design/plan', () => {
  it('requires auth — planning spends the AI allowance', async () => {
    const res = await post({ spec }, {});
    expect(res.status).toBe(401);
  });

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

  it("falls back to the org's saved brand when the caller sends none", async () => {
    const res = await post({ spec });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.html).toContain('--primary: #0B1B3A');
  });

  it('lets an explicit brand override the org default', async () => {
    const res = await post({ spec, brand: { name: 'مخصص', primaryColor: '#123456' } });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.html).toContain('--primary: #123456');
  });
});

describe('POST /design/preview', () => {
  const preview = (body: unknown, headers: Record<string, string> = auth) =>
    app.request(
      '/design/preview',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) },
      env,
    );

  const plan = {
    direction: 'editorial',
    rationale: 'سبب',
    skills: ['layout'],
    theme: { background: 'solid', titleWeight: 800, scale: 1, radius: 12, decoration: 'bar' },
    slides: [{ title: 'الغلاف', bullets: ['نقطة أولى', 'نقطة ثانية'] }],
  };

  it('requires auth', async () => {
    const res = await preview({ plan }, {});
    expect(res.status).toBe(401);
  });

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

  it("renders with the org's saved brand when the caller sends none", async () => {
    const res = await preview({ plan });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.html).toContain('--primary: #0B1B3A');
  });
});
