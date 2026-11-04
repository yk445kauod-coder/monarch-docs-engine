import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import {
  calc,
  audit,
  extractDocument,
  renderQuoteDocx,
  renderQuotePdf,
  renderDeckPptx,
  renderSheetXlsx,
  renderDeckHtml,
  planDeckDetailed,
  composeDesign,
  defaultDesignProviders,
  chainDesignProvider,
  ruleBasedProvider,
  defaultProviders,
  chainProvider,
  fetchBrandFromWebsite,
  mergeBrand,
  readTextFile,
  isAudioFile,
  contextFor,
  describeSkills,
  skillCatalog,
  type ExtractInput,
  type ExtractProvider,
} from '@monarch/engine';
import {
  ALL_FONTS,
  ARABIC_FONTS,
  LATIN_FONTS,
  BrandKitSchema,
  DocumentSpecSchema,
  DeckPlanSchema,
  googleFontsUrl,
  type BrandKit,
  type DeckDesign,
  type DeckPlan,
  type DocumentSpec,
  type HistoryLine,
  type PriceItem,
} from '@monarch/schema';
import { db, type Env, type Sql } from './db.js';
import { blobStore } from './storage.js';
import { listPlans, loadOrgPlan, loadUsage, consumeDocument, consumeRender } from './quota.js';
import {
  listChannels,
  createChannel,
  deleteChannel,
  findChannelBySource,
  claimDelivery,
  completeDelivery,
  touchChannel,
  signPayload,
  parseSignatureHeader,
  safeEqual,
  waLink,
  sha256,
  type ChannelType,
} from './channels.js';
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
app.use('/files', authMiddleware);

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
  const user = rows[0];
  if (!user) return c.json({});

  const [plan, usage, seats] = await Promise.all([
    loadOrgPlan(c.env, c.get('orgId')),
    loadUsage(c.env, c.get('orgId')),
    sql`select count(*)::int as count from users where org_id = ${c.get('orgId')}`,
  ]);
  return c.json({ ...user, usage, plan: { ...plan, seatsUsed: Number(seats[0]?.count ?? 1) } });
});

// --------------------------------------------------------------- pricing

/** The public plan catalogue, read from the DB so pricing needs no deploy. */
app.get('/pricing', async (c) => {
  const plans = await listPlans(c.env);
  return c.json({ plans });
});

// ---------------------------------------------------------------- brands

const brandInput = z.object({
  name: z.string().min(1),
  website: z.string().optional(),
  logoUrl: z.string().optional(),
  logoDarkUrl: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  taxId: z.string().optional(),
  primaryColor: z.string().default('#0B1B3A'),
  accentColor: z.string().default('#F59E0B'),
  inkColor: z.string().default('#111827'),
  surfaceColor: z.string().default('#F8FAFC'),
  arabicFont: z.string().default('ibm-plex-arabic'),
  latinFont: z.string().default('inter'),
  templateId: z.string().default('professional'),
  isDefault: z.boolean().default(false),
});

/** Map a DB row onto the BrandKit the engine and renderers expect. */
function toBrandKit(row: Record<string, any> | undefined): BrandKit {
  const colors = (row?.colors ?? {}) as { primary?: string; accent?: string };
  return BrandKitSchema.parse({
    name: row?.name ?? 'Monarch',
    website: row?.website ?? undefined,
    logoUrl: row?.logo_url ?? undefined,
    logoDarkUrl: row?.logo_dark_url ?? undefined,
    email: row?.email ?? undefined,
    phone: row?.phone ?? undefined,
    address: row?.address ?? undefined,
    taxId: row?.tax_id ?? undefined,
    primaryColor: colors.primary ?? '#0B1B3A',
    accentColor: colors.accent ?? '#F59E0B',
    inkColor: row?.ink_color ?? '#111827',
    surfaceColor: row?.surface_color ?? '#F8FAFC',
    arabicFont: row?.arabic_font ?? 'ibm-plex-arabic',
    latinFont: row?.latin_font ?? 'inter',
    fontFamily: row?.arabic_font ?? 'Reem Kufi',
    templateId: row?.template_id ?? 'professional',
    source: row?.source === 'website' ? 'website' : 'manual',
    fetchedAt: row?.fetched_at ? String(row.fetched_at) : undefined,
  });
}

async function loadBrand(env: Env, orgId: string, brandId?: string): Promise<BrandKit> {
  const sql = db(env);
  const picked = brandId
    ? await sql`
        select id, name, website, logo_url, logo_dark_url, email, phone, address, tax_id,
               colors, ink_color, surface_color, arabic_font, latin_font, template_id, source,
               fetched_at, is_default, created_at, updated_at
        from brands where id = ${brandId} and org_id = ${orgId} limit 1`
    : await sql`
        select id, name, website, logo_url, logo_dark_url, email, phone, address, tax_id,
               colors, ink_color, surface_color, arabic_font, latin_font, template_id, source,
               fetched_at, is_default, created_at, updated_at
        from brands where org_id = ${orgId} order by is_default desc, created_at desc limit 1`;
  return toBrandKit(picked[0]);
}

app.get('/brands', async (c) => {
  const rows = await db(c.env)`
    select id, name, website, logo_url, logo_dark_url, email, phone, address, tax_id,
           colors, ink_color, surface_color, arabic_font, latin_font, template_id, source,
           fetched_at, is_default, created_at, updated_at
    from brands where org_id = ${c.get('orgId')} order by is_default desc, created_at desc`;
  return c.json({ brands: rows });
});

app.post('/brands', async (c) => {
  const body = brandInput.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const b = body.data;
  const sql = db(c.env);
  const orgId = c.get('orgId');
  if (b.isDefault) await sql`update brands set is_default = false where org_id = ${orgId}`;
  const colors = JSON.stringify({ primary: b.primaryColor, accent: b.accentColor });
  const [row] = await sql`
    insert into brands (
      org_id, name, website, logo_url, logo_dark_url, email, phone, address, tax_id,
      colors, ink_color, surface_color, arabic_font, latin_font, template_id, source, is_default
    ) values (
      ${orgId}, ${b.name}, ${b.website ?? null}, ${b.logoUrl ?? null}, ${b.logoDarkUrl ?? null},
      ${b.email ?? null}, ${b.phone ?? null}, ${b.address ?? null}, ${b.taxId ?? null},
      ${colors}::jsonb, ${b.inkColor}, ${b.surfaceColor}, ${b.arabicFont}, ${b.latinFont},
      ${b.templateId}, 'manual', ${b.isDefault}
    )
    returning id, name, website, colors, arabic_font, latin_font, template_id, is_default`;
  return c.json({ brand: row }, 201);
});

/**
 * Fetch a brand kit from the business website. Never overwrites values the
 * user set by hand — the merge only fills gaps.
 */
app.post('/brands/fetch', async (c) => {
  const body = z
    .object({ website: z.string().min(1), brandId: z.string().uuid().optional(), apply: z.boolean().default(false) })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const result = await fetchBrandFromWebsite(body.data.website);

  if (!body.data.apply) return c.json(result);

  const sql = db(c.env);
  const orgId = c.get('orgId');
  const existingRows = body.data.brandId
    ? await sql`select id, name, website, colors, arabic_font, latin_font from brands
                where id = ${body.data.brandId} and org_id = ${orgId} limit 1`
    : await sql`select id, name, website, colors, arabic_font, latin_font from brands
                where org_id = ${orgId} order by is_default desc, created_at desc limit 1`;
  const existing = existingRows[0];

  if (!existing) {
    const colors = JSON.stringify({
      primary: result.brand.primaryColor ?? '#0B1B3A',
      accent: result.brand.accentColor ?? '#F59E0B',
    });
    const [created] = await sql`
      insert into brands (org_id, name, website, logo_url, colors, source, fetched_at, is_default)
      values (
        ${orgId}, ${result.brand.name ?? 'Monarch'}, ${result.brand.website ?? body.data.website},
        ${result.brand.logoUrl ?? null}, ${colors}::jsonb, 'website', now(), true
      )
      returning id, name, website, logo_url, colors, source, fetched_at, is_default`;
    return c.json({ ...result, brand: created, applied: true }, 201);
  }

  const existingColors = (existing.colors ?? {}) as { primary?: string; accent?: string };
  const merged = mergeBrand(
    { name: existing.name as string, website: (existing.website as string) ?? undefined, ...existingColors },
    result.brand,
  );
  const colors = JSON.stringify({
    primary: merged.primaryColor ?? existingColors.primary ?? '#0B1B3A',
    accent: merged.accentColor ?? existingColors.accent ?? '#F59E0B',
  });
  const [updated] = await sql`
    update brands set
      name = coalesce(nullif(${merged.name ?? ''}, ''), name),
      website = coalesce(website, ${merged.website ?? null}),
      logo_url = coalesce(logo_url, ${merged.logoUrl ?? null}),
      colors = ${colors}::jsonb,
      source = 'website',
      fetched_at = now(),
      updated_at = now()
    where id = ${existing.id} and org_id = ${orgId}
    returning id, name, website, logo_url, colors, source, fetched_at, is_default`;
  return c.json({ ...result, brand: updated, applied: true });
});

app.put('/brands/:id', async (c) => {
  const body = brandInput.partial().safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const b = body.data;
  const sql = db(c.env);
  const orgId = c.get('orgId');
  const id = c.req.param('id');

  const current = await sql`select colors from brands where id = ${id} and org_id = ${orgId} limit 1`;
  if (!current[0]) return c.json({ error: 'not_found' }, 404);
  const currentColors = (current[0].colors ?? {}) as { primary?: string; accent?: string };

  if (b.isDefault) await sql`update brands set is_default = false where org_id = ${orgId}`;

  const colors = b.primaryColor || b.accentColor
    ? JSON.stringify({
        primary: b.primaryColor ?? currentColors.primary ?? '#0B1B3A',
        accent: b.accentColor ?? currentColors.accent ?? '#F59E0B',
      })
    : null;

  const [row] = await sql`
    update brands set
      name = coalesce(${b.name ?? null}, name),
      website = coalesce(${b.website ?? null}, website),
      logo_url = coalesce(${b.logoUrl ?? null}, logo_url),
      logo_dark_url = coalesce(${b.logoDarkUrl ?? null}, logo_dark_url),
      email = coalesce(${b.email ?? null}, email),
      phone = coalesce(${b.phone ?? null}, phone),
      address = coalesce(${b.address ?? null}, address),
      tax_id = coalesce(${b.taxId ?? null}, tax_id),
      colors = coalesce(${colors}::jsonb, colors),
      ink_color = coalesce(${b.inkColor ?? null}, ink_color),
      surface_color = coalesce(${b.surfaceColor ?? null}, surface_color),
      arabic_font = coalesce(${b.arabicFont ?? null}, arabic_font),
      latin_font = coalesce(${b.latinFont ?? null}, latin_font),
      template_id = coalesce(${b.templateId ?? null}, template_id),
      is_default = coalesce(${b.isDefault ?? null}, is_default),
      updated_at = now()
    where id = ${id} and org_id = ${orgId}
    returning id, name, website, logo_url, colors, arabic_font, latin_font, template_id, is_default`;
  return c.json({ brand: row });
});

// ----------------------------------------------------------------- fonts

app.get('/fonts', (c) => {
  const script = c.req.query('script');
  const fonts = script === 'arabic' ? ARABIC_FONTS : script === 'latin' ? LATIN_FONTS : ALL_FONTS;
  return c.json({ fonts, stylesheetUrl: googleFontsUrl(fonts.map((f) => f.id)) });
});

// ----------------------------------------------------------------- skills

/**
 * The design-skill catalogue. The planner picks from these based on the
 * document shape; exposing them lets a client show what the AI can apply.
 */
app.get('/skills', (c) => c.json({ skills: skillCatalog() }));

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
  kind: z.enum(['quote', 'invoice', 'slides', 'sheet']).default('quote'),
  language: z.enum(['ar', 'en']).default('ar'),
  currency: z.string().default('EGP'),
  text: z.string().default(''),
});

/** Guard rails for uploads: a big file should fail fast, not time out. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

/**
 * A multipart part that is a file rather than a plain field. Duck-typed because
 * the workers `File` global is not always present in the type environment.
 */
function asUpload(value: unknown): File | null {
  return value !== null && typeof value === 'object' && 'arrayBuffer' in value
    ? (value as File)
    : null;
}

/**
 * Extraction entry point. Accepts either a JSON body with `text`, or a
 * multipart upload with a `file` (requirements text) and/or `audio` part, so a
 * voice note or a requirements document can be handed straight to the engine.
 */
app.post('/documents/extract', async (c) => {
  const contentType = c.req.header('content-type') ?? '';
  let spec: DocumentSpec;

  if (contentType.includes('multipart/form-data')) {
    const form = await c.req.formData().catch(() => null);
    if (!form) return c.json({ error: 'invalid_input' }, 400);

    const kind = (form.get('kind') as DocumentSpec['kind']) ?? 'quote';
    const language = (form.get('language') as DocumentSpec['language']) ?? 'ar';
    const currency = (form.get('currency') as string) ?? 'EGP';
    let text = (form.get('text') as string) ?? '';
    let audio: ExtractInput['audio'];

    const file = asUpload(form.get('file'));
    if (file && file.size > 0) {
      if (file.size > MAX_FILE_BYTES) return c.json({ error: 'file_too_large' }, 413);
      try {
        text = `${readTextFile(file.name, file.type, new Uint8Array(await file.arrayBuffer()))}\n${text}`.trim();
      } catch {
        return c.json({ error: 'unsupported_file_type', filename: file.name }, 415);
      }
    }

    const clip = asUpload(form.get('audio'));
    if (clip && clip.size > 0) {
      if (clip.size > MAX_AUDIO_BYTES) return c.json({ error: 'audio_too_large' }, 413);
      if (!isAudioFile(clip.name, clip.type)) return c.json({ error: 'unsupported_audio_type' }, 415);
      audio = { data: new Uint8Array(await clip.arrayBuffer()), mimeType: clip.type || 'audio/mpeg' };
    }

    spec = await extractDocument({ kind, language, currency, text, audio }, extractionProvider(c.env));
  } else {
    const body = extractSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'invalid_input' }, 400);
    spec = await extractDocument(body.data, extractionProvider(c.env));
  }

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

/**
 * Compute the numbers and run the audit for a spec. The audit verdict is
 * derived from code rules only — the model never supplies it.
 */
async function computeAndAudit(env: Env, orgId: string, spec: DocumentSpec) {
  const computed = calc(spec);
  const { priceList, history } = await auditContext(env, orgId);
  const report = audit({
    spec,
    computed,
    priceList,
    history,
    defaults: { taxRate: Number(env.DEFAULT_TAX_RATE || '14'), highDiscountThreshold: 20 },
  });
  return { computed, report };
}

/**
 * Find or create the client row for a spec's client name, so documents link to
 * the org's client memory (and the history audit can compare per client).
 */
async function resolveClientId(
  env: Env,
  orgId: string,
  spec: DocumentSpec,
  explicit?: string,
): Promise<string | null> {
  if (explicit) return explicit;
  const name = spec.client?.name?.trim();
  if (!name || name === '—') return null;
  const sql = db(env);
  const existing = await sql`
    select id from clients where org_id = ${orgId} and name = ${name} limit 1`;
  if (existing[0]) return existing[0].id as string;
  const [created] = await sql`
    insert into clients (org_id, name, address, email, phone, tax_id)
    values (${orgId}, ${name}, ${spec.client.address ?? null}, ${spec.client.email ?? null},
            ${spec.client.phone ?? null}, ${spec.client.taxId ?? null})
    returning id`;
  return (created?.id as string) ?? null;
}

app.post('/documents', async (c) => {
  const body = createSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const parsed = DocumentSpecSchema.safeParse(body.data.spec);
  if (!parsed.success) return c.json({ error: 'invalid_spec', details: parsed.error.issues }, 400);

  const spec = parsed.data;
  const orgId = c.get('orgId');

  // Plan gate: creating a document is what the monthly quota counts.
  const plan = await loadOrgPlan(c.env, orgId);
  const quota = await consumeDocument(c.env, orgId, plan?.documentsPerMonth ?? null);
  if (!quota.allowed) {
    return c.json(
      { error: 'quota_exceeded', used: quota.used, limit: quota.limit, plan: plan?.id ?? 'free' },
      402,
    );
  }

  const { computed, report } = await computeAndAudit(c.env, orgId, spec);
  const clientId = await resolveClientId(c.env, orgId, spec, body.data.clientId);

  const serial = spec.serial ?? newSerial(spec.kind);
  const [row] = await db(c.env)`
    insert into documents (org_id, kind, serial, client_id, status, spec, computed, audit, created_by)
    values (${orgId}, ${spec.kind}, ${serial}, ${clientId},
            ${report.verdict}, ${JSON.stringify(spec)}::jsonb, ${JSON.stringify(computed)}::jsonb,
            ${JSON.stringify(report)}::jsonb, ${c.get('userId')})
    returning id, kind, serial, status, created_at`;

  return c.json({ document: row, spec, computed, audit: report }, 201);
});

/**
 * Update a document's spec. Recomputes and re-audits, and clears any stored
 * design plan so the deck is re-planned against the new content.
 */
app.put('/documents/:id', async (c) => {
  const body = createSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const parsed = DocumentSpecSchema.safeParse(body.data.spec);
  if (!parsed.success) return c.json({ error: 'invalid_spec', details: parsed.error.issues }, 400);

  const spec = parsed.data;
  const sql = db(c.env);
  const orgId = c.get('orgId');
  const id = c.req.param('id');

  const existing = await sql`select id, status from documents where id = ${id} and org_id = ${orgId} limit 1`;
  if (!existing[0]) return c.json({ error: 'not_found' }, 404);
  // A sent document is immutable: re-issuing one must be a new document.
  if (existing[0].status === 'sent') return c.json({ error: 'already_sent' }, 409);

  const { computed, report } = await computeAndAudit(c.env, orgId, spec);
  const clientId = await resolveClientId(c.env, orgId, spec, body.data.clientId);
  const [row] = await sql`
    update documents set
      kind = ${spec.kind},
      client_id = ${clientId},
      status = ${report.verdict},
      spec = ${JSON.stringify(spec)}::jsonb,
      computed = ${JSON.stringify(computed)}::jsonb,
      audit = ${JSON.stringify(report)}::jsonb,
      design_plan = null,
      plan_fingerprint = null,
      updated_at = now()
    where id = ${id} and org_id = ${orgId}
    returning id, kind, serial, status, created_at, updated_at`;

  return c.json({ document: row, spec, computed, audit: report });
});

app.delete('/documents/:id', async (c) => {
  const sql = db(c.env);
  const rows = await sql`
    delete from documents where id = ${c.req.param('id')} and org_id = ${c.get('orgId')}
    returning id`;
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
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
  formats: z.array(z.enum(['docx', 'pdf', 'pptx', 'xlsx', 'html'])).default(['docx']),
  brandId: z.string().uuid().optional(),
  /** When true, store the rendered files instead of returning them. */
  persist: z.boolean().default(false),
  language: z.enum(['ar', 'en']).optional(),
  /** Return the HTML deck inline instead of as a download. */
  inline: z.boolean().default(false),
  /** A previously approved plan, reused verbatim instead of re-planning. */
  plan: z.unknown().optional(),
});

const CONTENT_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  html: 'text/html; charset=utf-8',
} as const;

type RenderFormat = keyof typeof CONTENT_TYPES;

/** The plan-driven formats go through the design director and layout engine. */
const DESIGN_FORMATS: RenderFormat[] = ['pptx', 'html'];

/**
 * Resolve a design for the document. `plan` may be supplied by the caller (an
 * approved plan from a previous call); otherwise the design director plans it,
 * with the rule-based designer as the fallback.
 */
async function resolveDesign(
  env: Env,
  spec: DocumentSpec & { serial?: string },
  brand: BrandKit,
  providedPlan?: unknown,
) {
  const rtl = spec.language !== 'en';
  if (providedPlan) {
    const parsed = DeckPlanSchema.safeParse(providedPlan);
    if (parsed.success) {
      return {
        plan: parsed.data,
        design: composeDesign(parsed.data, { rtl }),
        source: 'ai' as const,
        skills: describeSkills(parsed.data.skills, contextFor(spec, brand)),
      };
    }
  }
  const providers = defaultDesignProviders(env);
  const provider = providers.length > 0 ? chainDesignProvider(providers) : undefined;
  const { plan, source, skills } = await planDeckDetailed(spec, brand, {
    provider,
    onFallback: (error) => console.warn('design:fallback', String((error as Error)?.message ?? error).slice(0, 300)),
  });
  return { plan, design: composeDesign(plan, { rtl }), source, skills };
}

/**
 * Fingerprint of everything a plan is derived from. A stored plan is only
 * reused while this still matches, so editing the document or the brand
 * re-plans it instead of rendering a stale design.
 */
async function planFingerprint(
  spec: DocumentSpec & { serial?: string },
  brand: BrandKit,
): Promise<string> {
  const stable = JSON.stringify({ spec, brand });
  return sha256Hex(stable);
}

/**
 * Resolve the plan for a stored document, persisting an approved plan so that
 * re-rendering does not call the model again.
 *
 * Order of preference: an explicit plan from the caller, then the stored plan
 * if the document has not changed since it was approved, then a fresh plan.
 */
async function resolveDocumentDesign(
  env: Env,
  sql: Sql,
  docId: string,
  spec: DocumentSpec & { serial?: string },
  brand: BrandKit,
  providedPlan: unknown,
  stored: { plan?: unknown; fingerprint?: string | null },
) {
  if (providedPlan) {
    const resolved = await resolveDesign(env, spec, brand, providedPlan);
    await persistPlan(sql, docId, resolved.plan, await planFingerprint(spec, brand));
    return resolved;
  }
  const fingerprint = await planFingerprint(spec, brand);
  if (stored.plan && stored.fingerprint === fingerprint) {
    const parsed = DeckPlanSchema.safeParse(stored.plan);
    if (parsed.success) {
      return {
        plan: parsed.data,
        design: composeDesign(parsed.data, { rtl: spec.language !== 'en' }),
        source: 'stored' as const,
        skills: describeSkills(parsed.data.skills, contextFor(spec, brand)),
      };
    }
  }
  const resolved = await resolveDesign(env, spec, brand);
  await persistPlan(sql, docId, resolved.plan, fingerprint);
  return resolved;
}

async function persistPlan(sql: Sql, docId: string, plan: DeckPlan, fingerprint: string) {
  await sql`
    update documents set design_plan = ${JSON.stringify(plan)}::jsonb,
                        plan_fingerprint = ${fingerprint}
    where id = ${docId}`;
}

function renderOne(
  format: RenderFormat,
  spec: DocumentSpec & { serial?: string },
  computed: never,
  brand: BrandKit,
  design: DeckDesign,
): Promise<Uint8Array> {
  switch (format) {
    case 'pdf':
      return renderQuotePdf(spec, computed, brand, { direction: spec.language === 'en' ? 'ltr' : 'rtl' });
    case 'pptx':
      return Promise.resolve(renderDeckPptx(design, brand));
    case 'xlsx':
      return Promise.resolve(renderSheetXlsx(spec, computed, brand));
    case 'html':
      return Promise.resolve(renderDeckHtml(design, brand));
    default:
      return renderQuoteDocx(spec, computed, brand);
  }
}

// ------------------------------------------------------------ design plans

const planRequestSchema = z.object({
  spec: z.unknown(),
  brand: BrandKitSchema.partial().optional(),
  /** Include a rendered HTML deck string so the UI can preview it. */
  preview: z.boolean().default(true),
});

/**
 * Stateless design endpoint.
 *
 * Plans a deck for a spec that is not (yet) a saved document, so the web app
 * can show the design the AI chose before anything is persisted. Returns the
 * plan plus, optionally, the rendered HTML deck for an inline preview.
 */
app.post('/design/plan', async (c) => {
  const body = planRequestSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);

  const parsed = DocumentSpecSchema.safeParse(body.data.spec);
  if (!parsed.success) return c.json({ error: 'invalid_spec', details: parsed.error.issues }, 400);

  const spec = parsed.data;
  // A brand is optional here: an unsaved draft has no kit yet, so fall back to
  // the schema defaults for everything the caller did not supply.
  const brand = BrandKitSchema.parse({ name: '', ...(body.data.brand ?? {}) });
  const providers = defaultDesignProviders(c.env);
  const provider = providers.length > 0 ? chainDesignProvider(providers) : undefined;
  const { plan, source, skills } = await planDeckDetailed(spec, brand, { provider });
  const design = composeDesign(plan, { rtl: spec.language !== 'en' });

  return c.json({
    plan,
    source,
    direction: plan.direction,
    rationale: plan.rationale,
    skills: plan.skills,
    skillDetails: skills,
    theme: design.theme,
    archetypes: design.slides.map((s) => s.archetype),
    html: body.data.preview ? new TextDecoder().decode(renderDeckHtml(design, brand)) : undefined,
  });
});

/** Plan a deck without rendering it, so a human can review the design first. */
app.post('/documents/:id/design', async (c) => {
  const body = z
    .object({ brandId: z.string().uuid().optional(), plan: z.unknown().optional() })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env);
  const orgId = c.get('orgId');
  const rows = await sql`
    select id, kind, serial, spec, design_plan, plan_fingerprint from documents
    where id = ${c.req.param('id')} and org_id = ${orgId} limit 1`;
  const doc = rows[0];
  if (!doc) return c.json({ error: 'not_found' }, 404);

  const brand = await loadBrand(c.env, orgId, body.data.brandId);
  const spec: DocumentSpec & { serial?: string } = {
    ...(doc.spec as DocumentSpec),
    serial: (doc.serial as string) ?? undefined,
  };
  const { plan, design, source, skills } = await resolveDocumentDesign(
    c.env,
    sql,
    doc.id as string,
    spec,
    brand,
    body.data.plan,
    { plan: doc.design_plan, fingerprint: doc.plan_fingerprint as string | null },
  );
  return c.json({
    plan,
    source,
    direction: plan.direction,
    rationale: plan.rationale,
    skills: plan.skills,
    skillDetails: skills,
    slideCount: design.slides.length,
    archetypes: design.slides.map((s) => s.archetype),
  });
});

app.post('/documents/:id/render', async (c) => {
  const body = renderSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env);
  const orgId = c.get('orgId');

  const rows = await sql`
    select id, kind, serial, status, spec, computed, design_plan, plan_fingerprint from documents
    where id = ${c.req.param('id')} and org_id = ${orgId} limit 1`;
  const doc = rows[0];
  if (!doc) return c.json({ error: 'not_found' }, 404);

  // Renders are counted for usage visibility. No plan caps them today, so the
  // call never denies; the guard is there for when a plan sets a limit.
  await consumeRender(c.env, orgId, null);

  const brand = await loadBrand(c.env, orgId, body.data.brandId);
  const spec: DocumentSpec & { serial?: string } = {
    ...(doc.spec as DocumentSpec),
    serial: (doc.serial as string) ?? undefined,
    language: body.data.language ?? (doc.spec as DocumentSpec).language,
  };
  const computed = doc.computed as never;

  // The design is only needed for the plan-driven formats. A stored plan is
  // reused so re-rendering does not call the model again.
  const needsDesign = body.data.formats.some((f) => DESIGN_FORMATS.includes(f));
  const resolved = needsDesign
    ? await resolveDocumentDesign(c.env, sql, doc.id as string, spec, brand, body.data.plan, {
        plan: doc.design_plan,
        fingerprint: doc.plan_fingerprint as string | null,
      })
    : null;
  const plan = resolved?.plan;
  const design: DeckDesign =
    resolved?.design ??
    ({
      direction: 'corporate',
      rationale: '',
      skills: [],
      theme: DeckPlanSchema.shape.theme.parse({}),
      slides: [],
    } as DeckDesign);

  const store = blobStore(c.env);
  const rendered: Record<string, Uint8Array> = {};
  for (const format of body.data.formats) {
    rendered[format] = await renderOne(format, spec, computed, brand, design);
  }

  const baseName = doc.serial ?? 'document';
  const files: { format: string; key: string; bytes: number; storageKind: string }[] = [];
  for (const [format, bytes] of Object.entries(rendered)) {
    const key = `orgs/${orgId}/documents/${doc.id}/${baseName}.${format}`;
    await store.put(key, bytes, CONTENT_TYPES[format as RenderFormat]);
    await sql`
      insert into document_files (document_id, r2_key, storage_kind, format, bytes)
      values (${doc.id}, ${key}, ${store.kind}, ${format}, ${bytes.length})`;
    files.push({ format, key, bytes: bytes.length, storageKind: store.kind });
  }

  // A single format returns the file itself; several return a manifest with links.
  if (body.data.formats.length === 1 && !body.data.persist) {
    const format = body.data.formats[0];
    if (!format) return c.json({ error: 'invalid_input' }, 400);
    const inline = body.data.inline && format === 'html';
    const headers: Record<string, string> = {
      'Content-Type': CONTENT_TYPES[format],
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${baseName}.${format}"`,
      'X-Monarch-Storage': store.kind,
    };
    if (plan) headers['X-Monarch-Direction'] = plan.direction;
    if (inline) {
      // The deck is generated from user data: forbid scripts and framing so an
      // injected document cannot run in the API origin.
      headers['Content-Security-Policy'] =
        "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; frame-ancestors 'self'";
      headers['X-Content-Type-Options'] = 'nosniff';
    }
    return new Response(rendered[format], { headers });
  }

  return c.json({
    files,
    storageKind: store.kind,
    brand: brand.name,
    ...(plan ? { design: { direction: plan.direction, rationale: plan.rationale, skills: plan.skills, archetypes: design.slides.map((s) => s.archetype) } } : {}),
  });
});

app.get('/documents/:id/files', async (c) => {
  const sql = db(c.env);
  const orgId = c.get('orgId');
  const rows = await sql`
    select f.id, f.r2_key, f.format, f.bytes, f.created_at
    from document_files f join documents d on d.id = f.document_id
    where f.document_id = ${c.req.param('id')} and d.org_id = ${orgId}
    order by f.created_at desc`;
  return c.json({ files: rows });
});

/** Download a previously rendered file by storage key. */
app.get('/files', async (c) => {
  const key = c.req.query('key');
  if (!key) return c.json({ error: 'missing_key' }, 400);
  const orgId = c.get('orgId');
  // The key is namespaced by org, so this doubles as the authorisation check.
  if (!key.startsWith(`orgs/${orgId}/`)) return c.json({ error: 'not_found' }, 404);
  const blob = await blobStore(c.env).get(key);
  if (!blob) return c.json({ error: 'not_found' }, 404);
  return new Response(blob.data, {
    headers: { 'Content-Type': blob.contentType, 'Content-Disposition': `attachment; filename="${key.split('/').pop()}"` },
  });
});

// -------------------------------------------------------------- channels

app.use('/channels', authMiddleware);
app.use('/channels/*', authMiddleware);

/** Feature flags per plan, so a channel cannot be enabled on a plan without it. */
async function channelAllowed(env: Env, orgId: string, type: ChannelType): Promise<boolean> {
  const plan = await loadOrgPlan(env, orgId);
  if (!plan) return false;
  if (type === 'webhook') return plan.webhooksEnabled;
  if (type === 'whatsapp') return plan.whatsappEnabled;
  if (type === 'mcp') return plan.mcpEnabled;
  return false;
}

app.get('/channels', async (c) => {
  const channels = await listChannels(c.env, c.get('orgId'));
  return c.json({ channels });
});

app.post('/channels', async (c) => {
  const body = z
    .object({
      type: z.enum(['webhook', 'whatsapp', 'mcp']),
      label: z.string().optional(),
      source: z.string().min(1).optional(),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  if (!(await channelAllowed(c.env, c.get('orgId'), body.data.type))) {
    return c.json({ error: 'plan_feature_unavailable', feature: body.data.type }, 402);
  }
  const channel = await createChannel(c.env, c.get('orgId'), body.data);
  return c.json({ channel }, 201);
});

app.delete('/channels/:id', async (c) => {
  const ok = await deleteChannel(c.env, c.get('orgId'), c.req.param('id'));
  if (!ok) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

/** A wa.me deep link that opens WhatsApp with the message pre-filled. */
app.get('/channels/whatsapp/link', async (c) => {
  const phone = c.req.query('phone');
  const text = c.req.query('text') ?? '';
  if (!phone) return c.json({ error: 'missing_phone' }, 400);
  return c.json({ url: waLink(phone, text) });
});

/**
 * Signed inbound webhook. Unauthenticated by design: the caller proves itself
 * with an HMAC of the raw body, and the channel's source maps it to an org.
 * Runs the same extract → calc → audit pipeline as the web app and stores a
 * draft document, so nothing reaches a customer without an audit verdict.
 */
app.post('/webhooks/:source', async (c) => {
  const source = c.req.param('source');
  const channel = await findChannelBySource(c.env, source);
  if (!channel) return c.json({ error: 'unknown_source' }, 404);

  const config = (channel.config ?? {}) as { signingSecret?: string };
  const secret = config.signingSecret;
  if (!secret) return c.json({ error: 'channel_misconfigured' }, 500);

  const raw = await c.req.text();
  const signature = parseSignatureHeader(c.req.header('X-Monarch-Signature'));
  if (!signature) return c.json({ error: 'missing_signature' }, 401);
  const expected = await signPayload(secret, raw);
  if (!safeEqual(signature, expected)) return c.json({ error: 'bad_signature' }, 401);

  let payload: { text?: string; kind?: string; language?: string; currency?: string; dedupeKey?: string };
  try {
    payload = JSON.parse(raw) as typeof payload;
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  if (!payload.text?.trim()) return c.json({ error: 'missing_text' }, 400);

  const orgId = channel.org_id as string;
  const channelId = channel.id as string;

  // Idempotency: a retried delivery with the same key is acknowledged, not
  // turned into a second document.
  const dedupeKey = payload.dedupeKey ?? (await sha256(raw));
  const deliveryId = await claimDelivery(c.env, channelId, dedupeKey);
  if (!deliveryId) return c.json({ ok: true, duplicate: true }, 200);

  try {
    const kind = (payload.kind ?? 'quote') as DocumentSpec['kind'];
    const spec = await extractDocument(
      {
        kind,
        language: (payload.language ?? 'ar') as DocumentSpec['language'],
        currency: payload.currency ?? 'EGP',
        text: payload.text,
      },
      extractionProvider(c.env),
    );
    const { computed, report } = await computeAndAudit(c.env, orgId, spec);
    const clientId = await resolveClientId(c.env, orgId, spec);
    const serial = spec.serial ?? newSerial(spec.kind);

    const [doc] = await db(c.env)`
      insert into documents (org_id, kind, serial, client_id, status, spec, computed, audit, created_by)
      values (${orgId}, ${spec.kind}, ${serial}, ${clientId}, ${report.verdict},
              ${JSON.stringify(spec)}::jsonb, ${JSON.stringify(computed)}::jsonb,
              ${JSON.stringify(report)}::jsonb, null)
      returning id, kind, serial, status`;

    await completeDelivery(c.env, deliveryId, 'sent', `document ${serial}`, doc!.id as string);
    await touchChannel(c.env, channelId);
    return c.json({ document: doc, spec, computed, audit: report }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown';
    await completeDelivery(c.env, deliveryId, 'failed', message);
    return c.json({ error: 'extract_failed', detail: message }, 422);
  }
});

// ------------------------------------------------------- extract provider

/**
 * Gemini first, Groq as fallback, rule-based as the last resort. The chain
 * skips a provider that errors, so one vendor outage degrades gracefully.
 */
function extractionProvider(env: Env): ExtractProvider {
  const providers = defaultProviders(env);
  if (providers.length === 0) return ruleBasedProvider;
  return chainProvider([...providers, ruleBasedProvider]);
}

export default app;
