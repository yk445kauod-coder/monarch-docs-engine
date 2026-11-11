import { describe, expect, it, vi } from 'vitest';

/** Records the org row the register route inserts, to assert the plan chosen. */
const inserted: { name: string; plan: string }[] = [];

function fakeSql(strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, unknown>[]> {
  const text = strings.join('?').replace(/\s+/g, ' ').trim();
  if (text.startsWith('select id from users')) return Promise.resolve([]);
  if (text.startsWith('insert into orgs')) {
    inserted.push({ name: values[0] as string, plan: values[1] as string });
    return Promise.resolve([{ id: 'org-1', name: values[0], plan: values[1] }]);
  }
  if (text.startsWith('insert into users')) {
    return Promise.resolve([{ id: 'user-1', org_id: 'org-1', email: values[1], role: 'owner' }]);
  }
  return Promise.resolve([]);
}

vi.mock('../src/db.js', () => ({ adminDb: () => fakeSql, db: () => fakeSql }));

const { default: app } = await import('../src/index.js');

function envWith(testingAllPro: string | undefined) {
  return { ENVIRONMENT: 'test', DEFAULT_TAX_RATE: '14', APP_ORIGIN: '', TESTING_ALL_PRO: testingAllPro } as never;
}

async function register(env: unknown) {
  const res = await app.request(
    '/auth/register',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgName: 'Acme', email: `t${Date.now()}@example.com`, password: 'password123' }),
    },
    env as never,
  );
  return res;
}

describe('signup plan while testing', () => {
  it('places a new org on pro when TESTING_ALL_PRO is "true"', async () => {
    inserted.length = 0;
    const res = await register(envWith('true'));
    expect(res.status).toBe(201);
    expect(inserted.at(-1)?.plan).toBe('pro');
    expect((await res.json()).org.plan).toBe('pro');
  });

  it('places a new org on free when TESTING_ALL_PRO is absent', async () => {
    inserted.length = 0;
    const res = await register(envWith(undefined));
    expect(res.status).toBe(201);
    expect(inserted.at(-1)?.plan).toBe('free');
  });

  it('places a new org on free when TESTING_ALL_PRO is "false"', async () => {
    inserted.length = 0;
    const res = await register(envWith('false'));
    expect(res.status).toBe(201);
    expect(inserted.at(-1)?.plan).toBe('free');
  });
});
