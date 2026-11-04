import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { calc, audit, extractDocument, renderQuoteDocx, ruleBasedProvider, type ExtractProvider } from '@monarch/engine';
import { BrandKitSchema, DocumentSpecSchema, type DocumentSpec, type HistoryLine, type PriceItem } from '@monarch/schema';
import { db, type Env } from './db.js';
import {
  hashPassword,
  newSerial,
  newSessionToken,
  sha256Hex,
  verifyPassword,
} from './auth.js';

type AppEnv = { Bindings: Env; Variables: { userId: string; orgId: string } };
type Ctx = Context<AppEnv>;

const app = new Hono<AppEnv>();

app.use('*', cors());

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------- health

app.get('/health', (c) => c.json({ ok: true, env: c.env.ENVIRONMENT, ts: nowIso() }));

// ------------------------------------------------------------------ auth

const registerSchema = z.object({
  orgName: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
});

app.post('/auth/register', async (c) => {
  const body = registerSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const { orgName, email, password } = body.data;
  const sql = db(c.env);

  const existing = await sql`select id from users where email = ${email} limit 1`;
  if (existing.length > 0) return c.json({ error: 'email_taken' }, 409);

  const [org] = await sql`insert into orgs (name) values (${orgName}) returning id, name, plan`;
  const passwordHash = await hashPassword(password);
  const [user] = await sql`
    insert into users (org_id, email, password_hash, role)
    values (${org!.id}, ${email}, ${passwordHash}, 'owner')
    returning id, org_id, email, role`;

  const token = newSessionToken();
  const tokenHash = await sha256Hex(token);
  await sql`
    insert into sessions (user_id, token_hash, expires_at)
    values (${user!.id}, ${tokenHash}, ${new Date(Date.now() + SESSION_TTL_MS).toISOString()})`;

  return c.json(
    { token, user: { id: user!.id, email: user!.email, role: user!.role }, org },
    201,
  );
});

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

app.post('/auth/login', async (c) => {
  const body = loginSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env);
  const rows = await sql`
    select u.id, u.org_id, u.email, u.role, u.password_hash, o.name as org_name, o.plan
    from users u join orgs o on o.id = u.org_id
    where u.email = ${body.data.email} limit 1`;
  const user = rows[0];
  if (!user) return c.json({ error: 'invalid_credentials' }, 401);
  if (!(await verifyPassword(body.data.password, user.password_hash as string))) {
    return c.json({ error: 'invalid_credentials' }, 401);
  }
  const token = newSessionToken();
  await sql`
    insert into sessions (user_id, token_hash, expires_at)
    values (${user.id}, ${await sha256Hex(token)}, ${new Date(Date.now() + SESSION_TTL_MS).toISOString()})`;
  return c.json({
    token,
    user: { id: user.id, email: user.email, role: user.role },
    org: { id: user.org_id, name: user.org_name, plan: user.plan },
  });
});

app.post('/auth/logout', async (c) => {
  const token = bearer(c.req.header('Authorization'));
  if (token) await db(c.env)`delete from sessions where token_hash = ${await sha256Hex(token)}`;
  return c.json({ ok: true });
});

function bearer(header: string | undefined): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  return header.slice(7);
}

/** Pins userId + orgId from the session. Every downstream query filters on orgId. */
app.use('/me', authMiddleware);
app.use('/brands/*', authMiddleware);
app.use('/brands', authMiddleware);
app.use('/clients/*', authMiddleware);
app.use('/clients', authMiddleware);
app.use('/price-lists/*', authMiddleware);
app.use('/price-lists', authMiddleware);
app.use('/documents/*', authMiddleware);
app.use('/documents', authMiddleware);

async function authMiddleware(c: Ctx, next: () => Promise<void>): Promise<Response | void> {
  const token = bearer(c.req.header('Authorization'));
  if (!token) return c.json({ error: 'unauthorized' }, 401);
  const rows = await db(c.env)`
    select u.id as user_id, u.org_id, s.expires_at
    from sessions s join users u on u.id = s.user_id
    where s.token_hash = ${await sha256Hex(token)} limit 1`;
  const session = rows[0];
  if (!session) return c.json({ error: 'unauthorized' }, 401);
  if (new Date(session.expires_at as string).getTime() < Date.now()) {
    return c.json({ error: 'session_expired' }, 401);
  }
  c.set('userId', session.user_id as string);
  c.set('orgId', session.org_id as string);
  await next();
}

app.get('/me', async (c) => {
  const sql = db(c.env);
  const rows = await sql`
    select u.id, u.email, u.role, o.id as org_id, o.name as org_name, o.plan
    from users u join orgs o on o.id = u.org_id
    where u.id = ${c.get('userId')} limit 1`;
  return c.json(rows[0] ?? {});
});

// ---------------------------------------------------------------- brands

const brandInput = z.object({
  name: z.string().min(1),
  primaryColor: z.string().default('#0B1B3A'),
  accentColor: z.string().default('#F59E0B'),
  fontFamily: z.string().default('Reem Kufi'),
  templateId: z.string().default('professional'),
  isDefault: z.boolean().default(false),
});

app.get('/brands', async (c) => {
  const rows = await db(c.env)`
    select id, name, colors, font, template_id, is_default, created_at
    from brands where org_id = ${c.get('orgId')} order by created_at desc`;
  return c.json({ brands: rows });
});

app.post('/brands', async (c) => {
  const body = brandInput.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const b = body.data;
  const colors = JSON.stringify({ primary: b.primaryColor, accent: b.accentColor });
  const [row] = await db(c.env)`
    insert into brands (org_id, name, colors, font, template_id, is_default)
    values (${c.get('orgId')}, ${b.name}, ${colors}::jsonb, ${b.fontFamily}, ${b.templateId}, ${b.isDefault})
    returning id, name, colors, font, template_id, is_default`;
  return c.json({ brand: row }, 201);
});

// --------------------------------------------------------------- clients

app.get('/clients', async (c) => {
  const rows = await db(c.env)`
    select id, name, address, email, phone, tax_id from clients
    where org_id = ${c.get('orgId')} order by created_at desc`;
  return c.json({ clients: rows });
});

app.post('/clients', async (c) => {
  const body = z
    .object({
      name: z.string().min(1),
      address: z.string().optional(),
      email: z.string().optional(),
      phone: z.string().optional(),
      taxId: z.string().optional(),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const d = body.data;
  const [row] = await db(c.env)`
    insert into clients (org_id, name, address, email, phone, tax_id)
    values (${c.get('orgId')}, ${d.name}, ${d.address ?? null}, ${d.email ?? null}, ${d.phone ?? null}, ${d.taxId ?? null})
    returning id, name, address, email, phone, tax_id`;
  return c.json({ client: row }, 201);
});

// ------------------------------------------------------------ price lists

app.get('/price-lists', async (c) => {
  const sql = db(c.env);
  const orgId = c.get('orgId');
  const lists = await sql`
    select id, name, currency, is_active from price_lists
    where org_id = ${orgId} order by created_at desc`;
  const items = await sql`
    select pi.id, pi.price_list_id, pi.description, pi.uom, pi.unit_price, pi.sku
    from price_items pi join price_lists pl on pl.id = pi.price_list_id
    where pl.org_id = ${orgId}`;
  return c.json({ priceLists: lists, items });
});

app.post('/price-lists', async (c) => {
  const body = z
    .object({
      name: z.string().min(1),
      currency: z.string().min(1),
      items: z
        .array(z.object({ description: z.string(), uom: z.string(), unitPrice: z.number(), sku: z.string().optional() }))
        .default([]),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env);
  const orgId = c.get('orgId');
  const [list] = await sql`
    insert into price_lists (org_id, name, currency) values (${orgId}, ${body.data.name}, ${body.data.currency})
    returning id, name, currency`;
  for (const it of body.data.items) {
    await sql`
      insert into price_items (price_list_id, description, uom, unit_price, sku)
      values (${list!.id}, ${it.description}, ${it.uom}, ${it.unitPrice}, ${it.sku ?? null})`;
  }
  return c.json({ priceList: list, items: body.data.items.length }, 201);
});

// ------------------------------------------------------------- documents

/** Loads the org's price list and prior quotes for audit comparisons. */
async function auditContext(env: Env, orgId: string) {
  const sql = db(env);
  const priceRows = await sql`
    select pi.description, pi.uom, pi.unit_price from price_items pi
    join price_lists pl on pl.id = pi.price_list_id
    where pl.org_id = ${orgId} and pl.is_active = true`;
  const historyRows = await sql`
    select d.spec, c.name as client_name from documents d
    left join clients c on c.id = d.client_id
    where d.org_id = ${orgId} and d.kind = 'quote'
    order by d.created_at desc limit 50`;

  const priceList: PriceItem[] = priceRows.map((r) => ({
    description: r.description as string,
    uom: r.uom as string,
    unitPrice: Number(r.unit_price),
  }));

  const history: HistoryLine[] = [];
  for (const row of historyRows) {
    const spec = row.spec as DocumentSpec | null;
    if (!spec?.items) continue;
    for (const item of spec.items) {
      if (item.unitPrice === null || item.unitPrice === undefined) continue;
      history.push({
        clientName: (row.client_name as string) ?? spec.client?.name ?? '',
        description: item.description,
        unitPrice: item.unitPrice,
      });
    }
  }
  return { priceList, history };
}

const extractSchema = z.object({
  kind: z.enum(['quote', 'slides', 'sheet']).default('quote'),
  language: z.enum(['ar', 'en']).default('ar'),
  currency: z.string().default('EGP'),
  text: z.string().default(''),
});

app.post('/documents/extract', async (c) => {
  const body = extractSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env);

  const provider = geminiProvider(c.env) ?? ruleBasedProvider;
  const spec = await extractDocument(body.data, provider);
  const computed = calc(spec);
  const { priceList, history } = await auditContext(c.env, c.get('orgId'));
  const report = audit({
    spec,
    computed,
    priceList,
    history,
    defaults: {
      taxRate: Number(c.env.DEFAULT_TAX_RATE || '14'),
      highDiscountThreshold: 20,
    },
  });

  return c.json({ spec, computed, audit: report });
});

const createSchema = z.object({ spec: z.unknown(), clientId: z.string().uuid().optional() });

app.post('/documents', async (c) => {
  const body = createSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const parsed = DocumentSpecSchema.safeParse(body.data.spec);
  if (!parsed.success) return c.json({ error: 'invalid_spec', details: parsed.error.issues }, 400);

  const spec = parsed.data;
  const computed = calc(spec);
  const { priceList, history } = await auditContext(c.env, c.get('orgId'));
  const report = audit({
    spec,
    computed,
    priceList,
    history,
    defaults: { taxRate: Number(c.env.DEFAULT_TAX_RATE || '14'), highDiscountThreshold: 20 },
  });

  const serial = spec.serial ?? newSerial(spec.kind);
  const [row] = await db(c.env)`
    insert into documents (org_id, kind, serial, client_id, status, spec, computed, audit, created_by)
    values (${c.get('orgId')}, ${spec.kind}, ${serial}, ${body.data.clientId ?? null},
            ${report.verdict}, ${JSON.stringify(spec)}::jsonb, ${JSON.stringify(computed)}::jsonb,
            ${JSON.stringify(report)}::jsonb, ${c.get('userId')})
    returning id, kind, serial, status, created_at`;

  return c.json({ document: row, spec, computed, audit: report }, 201);
});

app.get('/documents', async (c) => {
  const rows = await db(c.env)`
    select d.id, d.kind, d.serial, d.status, d.created_at, c.name as client_name
    from documents d left join clients c on c.id = d.client_id
    where d.org_id = ${c.get('orgId')} order by d.created_at desc limit 100`;
  return c.json({ documents: rows });
});

app.get('/documents/:id', async (c) => {
  const rows = await db(c.env)`
    select id, kind, serial, status, spec, computed, audit, created_at
    from documents where id = ${c.req.param('id')} and org_id = ${c.get('orgId')} limit 1`;
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ document: rows[0] });
});

const renderSchema = z.object({
  formats: z.array(z.enum(['docx'])).default(['docx']),
  brandId: z.string().uuid().optional(),
});

app.post('/documents/:id/render', async (c) => {
  const body = renderSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env);
  const orgId = c.get('orgId');

  const rows = await sql`
    select id, kind, serial, status, spec, computed from documents
    where id = ${c.req.param('id')} and org_id = ${orgId} limit 1`;
  const doc = rows[0];
  if (!doc) return c.json({ error: 'not_found' }, 404);

  const brandRows = body.data.brandId
    ? await sql`select name, colors, font, template_id from brands where id = ${body.data.brandId} and org_id = ${orgId} limit 1`
    : await sql`select name, colors, font, template_id from brands where org_id = ${orgId} order by is_default desc, created_at desc limit 1`;
  const brandRow = brandRows[0];
  const colors = (brandRow?.colors ?? {}) as { primary?: string; accent?: string };
  const brand = BrandKitSchema.parse({
    name: (brandRow?.name as string) ?? 'Monarch',
    primaryColor: colors.primary ?? '#0B1B3A',
    accentColor: colors.accent ?? '#F59E0B',
    fontFamily: (brandRow?.font as string) ?? 'Reem Kufi',
    templateId: (brandRow?.template_id as string) ?? 'professional',
  });

  const spec = { ...(doc.spec as DocumentSpec), serial: (doc.serial as string) ?? undefined };
  const bytes = await renderQuoteDocx(spec, doc.computed as never, brand);

  const key = `orgs/${orgId}/documents/${doc.id}/${doc.serial ?? 'doc'}.docx`;
  if (c.env.R2) {
    await c.env.R2.put(key, bytes, {
      httpMetadata: {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
    });
    await sql`
      insert into document_files (document_id, r2_key, format, bytes)
      values (${doc.id}, ${key}, 'docx', ${bytes.length})`;
  }

  return new Response(bytes, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${doc.serial ?? 'document'}.docx"`,
      'X-Monarch-R2-Key': key,
    },
  });
});

// ------------------------------------------------------- gemini provider

const GEMINI_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    currency: { type: 'string' },
    client: { type: 'object', properties: { name: { type: 'string' }, address: { type: 'string' } } },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          qty: { type: 'number' },
          uom: { type: 'string' },
          unitPrice: { type: 'number', nullable: true },
        },
        required: ['description', 'qty', 'uom'],
      },
    },
    taxRate: { type: 'number', nullable: true },
    discount: { type: 'number', nullable: true },
    paymentTerms: { type: 'string' },
    validityDays: { type: 'number', nullable: true },
    notes: { type: 'string' },
    requirements: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } } },
  },
  required: ['title', 'items'],
} as const;

/**
 * Gemini-backed extraction. Returns JSON only — the prompt forbids totals,
 * and the caller re-validates and strips anything extra.
 */
function geminiProvider(env: Env): ExtractProvider | null {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return {
    name: 'gemini',
    async extract(input) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;
      const prompt = [
        'Extract a structured business document from the text below.',
        'Return JSON only. Never compute or include totals, subtotals, tax amounts, or files.',
        'Leave unitPrice null when the text does not state a price.',
        `Document kind: ${input.kind}. Language: ${input.language}. Currency: ${input.currency}.`,
        '---',
        input.text,
      ].join('\n');
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: GEMINI_SCHEMA,
          },
        }),
      });
      if (!res.ok) throw new Error(`gemini ${res.status}`);
      const json = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      };
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return {
        ...parsed,
        kind: input.kind,
        language: input.language,
        currency: (parsed.currency as string) ?? input.currency,
      };
    },
  };
}

export default app;
