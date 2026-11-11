import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMonarchMcpServer, liveServices, resolveMcpOrg } from './mcp.js';
import {
  calc,
  audit,
  extractDocument,
  planDeckDetailed,
  composeDesign,
  defaultDesignProviders,
  chainDesignProvider,
  fetchBrandFromWebsite,
  mergeBrand,
  readTextFile,
  isAudioFile,
  isImageFile,
  skillCatalog,
  renderDeckHtml,
  renderDocumentHtml,
  decideSend,
  type ExtractInput,
  type BrandFetchResult,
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
  type DocumentSpec,
  type AuditReport,
} from '@monarch/schema';
import { adminDb, db, type Env, type Sql } from './db.js';
import { blobStore } from './storage.js';
import { listPlans, loadOrgPlan, loadUsage, consumeDocument, releaseDocument, consumeRender } from './quota.js';
import { authMiddleware } from './middleware.js';
import { onErrorHandler } from './errors.js';
import { clientIp, rateLimit } from './ratelimit.js';
import { adminRoutes } from './admin.js';
import { scoutRoutes } from './scout/routes.js';
import { agentRoutes } from './agent/routes.js';
import { oauthRoutes } from './oauth_routes.js';
import { resolveOAuthToken } from './oauth.js';
import { liveStore } from './agent/store.js';
import { handleChannelTurn } from './agent/channel.js';
import { parseTelegramUpdate, sendTelegramMessage } from './telegram.js';
import {
  attachProof,
  createPaymentRequest,
  expirePlans,
  getSetting,
  listPaymentRequests,
  redeemCode,
  toPaymentRequest,
} from './billing.js';
import {
  listNotifications,
  markNotificationsRead,
  notify,
  registerDevice,
  removeDevice,
  unreadCount,
} from './notifications.js';
import {
  contactChannels,
  createThread,
  getThread,
  listThreads,
  replyToThread,
} from './support.js';
import {
  toBrandKit,
  loadBrand,
  auditContext,
  computeAndAudit,
  extractionProvider,
  resolveClientId,
  CONTENT_TYPES,
  DESIGN_FORMATS,
  renderOne,
  resolveDesign,
  planFingerprint,
  persistPlan,
  resolveDocumentDesign,
  emptyDesign,
  type RenderFormat,
} from './services.js';
import {
  listChannels,
  createChannel,
  deleteChannel,
  findChannelBySource,
  findChannelByWebhookSecret,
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

/**
 * CORS. In production the web app is served from the same Worker, so the only
 * cross-origin callers are mobile builds and local dev. When APP_ORIGIN is set
 * it is the allow-list; otherwise everything is allowed, which is what local
 * development and the `wrangler dev` preview need.
 */
app.use('*', async (c, next) => {
  const allowed = (c.env.APP_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // An entry may be an exact origin or a wildcard subdomain pattern such as
  // `*.monarchapp.pages.dev`, which covers every per-deploy preview host
  // without re-listing each hash.
  const matches = (origin: string): boolean =>
    allowed.some((entry) =>
      entry.startsWith('*.')
        ? origin.endsWith(entry.slice(1)) &&
          origin.length > entry.length &&
          origin.startsWith('https://')
        : entry === origin,
    );
  return cors({
    // No allow-list configured means local dev: echo any origin back. With a
    // list configured, an unlisted origin gets no CORS header, so the browser
    // blocks the response.
    origin: allowed.length === 0 ? '*' : (origin) => (matches(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
    maxAge: 86400,
  })(c, next);
});

const nowIso = () => new Date().toISOString();

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

app.get('/health', (c) => c.json({ ok: true, env: c.env.ENVIRONMENT, ts: nowIso() }));

// ------------------------------------------------------------------ auth

/**
 * Password guessing is the one attack an unauthenticated endpoint invites, so
 * login and registration are counted per IP. The limit is loose enough that a
 * person who mistypes a password twice never notices.
 */
function authThrottle(c: Ctx, scope: string, limit: number, windowMs: number): Response | null {
  const result = rateLimit(`auth:${scope}:${clientIp(c.req.raw.headers)}`, limit, windowMs);
  if (result.ok) return null;
  return c.json(
    { error: 'too_many_requests', retryAfterSeconds: result.retryAfterSeconds },
    429,
    { 'Retry-After': String(result.retryAfterSeconds) },
  );
}

const registerSchema = z.object({
  orgName: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
});

app.post('/auth/register', async (c) => {
  const throttled = authThrottle(c, 'register', 10, 60_000);
  if (throttled) return throttled;
  const body = registerSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const { orgName, email, password } = body.data;
  const sql = adminDb(c.env);

  const existing = await sql`select id from users where email = ${email} limit 1`;
  if (existing.length > 0) return c.json({ error: 'email_taken' }, 409);

  const [org] = await sql`
    insert into orgs (name, plan, plan_started_at)
    values (
      ${orgName},
      ${c.env.TESTING_ALL_PRO === 'true' ? 'pro' : 'free'},
      ${c.env.TESTING_ALL_PRO === 'true' ? new Date().toISOString() : null}
    )
    returning id, name, plan`;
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
  // Tighter than registration: this is the endpoint worth brute-forcing.
  const throttled = authThrottle(c, 'login', 8, 60_000);
  if (throttled) return throttled;
  const body = loginSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = adminDb(c.env);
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
  if (token) await adminDb(c.env)`delete from sessions where token_hash = ${await sha256Hex(token)}`;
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
app.use('/templates/*', authMiddleware);
app.use('/templates', authMiddleware);
app.use('/documents/*', authMiddleware);
app.use('/documents', authMiddleware);
app.use('/files', authMiddleware);
app.use('/billing/*', authMiddleware);
app.use('/billing', authMiddleware);
app.use('/notifications/*', authMiddleware);
app.use('/notifications', authMiddleware);
app.use('/devices/*', authMiddleware);
app.use('/devices', authMiddleware);
app.use('/support/*', authMiddleware);
app.use('/support', authMiddleware);
app.use('/agent/*', authMiddleware);
app.use('/agent', authMiddleware);
// Design planning spends AI neurons (the free allowance) and renders the org's
// brand, so both routes sit behind auth like every other tenant surface.
app.use('/design/*', authMiddleware);
app.use('/design', authMiddleware);

app.get('/me', async (c) => {
  const sql = db(c.env, c.get('orgId'));
  // Opportunistic downgrade: a Worker has no scheduler, so expired plans are
  // swept whenever a user shows up.
  await expirePlans(c.env).catch(() => 0);
  const rows = await sql`
    select u.id, u.email, u.role, u.is_platform_admin, o.id as org_id, o.name as org_name,
           o.plan, o.plan_expires_at
    from users u join orgs o on o.id = u.org_id
    where u.id = ${c.get('userId')} limit 1`;
  const user = rows[0];
  if (!user) return c.json({});

  const [plan, usage, seats, unread] = await Promise.all([
    loadOrgPlan(c.env, c.get('orgId')),
    loadUsage(c.env, c.get('orgId')),
    sql`select count(*)::int as count from users where org_id = ${c.get('orgId')}`,
    unreadCount(c.env, c.get('orgId')),
  ]);
  return c.json({
    ...user,
    isPlatformAdmin: Boolean(user.is_platform_admin),
    planExpiresAt: user.plan_expires_at ?? null,
    usage,
    unreadNotifications: unread,
    plan: { ...plan, seatsUsed: Number(seats[0]?.count ?? 1) },
  });
});

// --------------------------------------------------------------- pricing

/** The public plan catalogue, read from the DB so pricing needs no deploy. */
app.get('/pricing', async (c) => {
  const plans = await listPlans(c.env);
  return c.json({ plans });
});

// ---------------------------------------------------------------- billing

/**
 * How to pay, without needing an account. The InstaPay IPA and the support
 * address come from platform settings so the owner can change them live.
 */
app.get('/billing/info', async (c) => {
  const [instapayIpa, supportEmail, contactWhatsapp, foreignNote, contactPhone, supportHours] =
    await Promise.all([
      getSetting(c.env, 'instapay_ipa', ''),
      getSetting(c.env, 'support_email', 'egytronic.official@googlemail.com'),
      getSetting(c.env, 'contact_whatsapp', ''),
      getSetting(c.env, 'foreign_note', 'لغير المقيمين في مصر: تواصل مع الفريق لتفعيل خطة Plus'),
      getSetting(c.env, 'contact_phone', ''),
      getSetting(c.env, 'support_hours', ''),
    ]);
  const plans = await listPlans(c.env);
  const contact = await contactChannels(c.env, {
    contact_whatsapp: contactWhatsapp,
    support_email: supportEmail,
    contact_phone: contactPhone || contactWhatsapp,
    support_hours: supportHours,
  });
  return c.json({
    instapayIpa,
    supportEmail,
    contactWhatsapp,
    foreignNote,
    // The full set of ways to reach the team, in display order.
    contact,
    // Foreign customers cannot use InstaPay: they are routed to the team.
    foreignPlanName: 'Plus',
    plans: plans.map((p) => ({
      id: p.id,
      name: p.name,
      priceMonthlyEgp: p.priceMonthlyEgp,
      priceMonthlyUsd: p.priceMonthlyUsd,
      tagline: p.tagline,
      documentsPerMonth: p.documentsPerMonth,
    })),
  });
});

app.get('/billing/requests', async (c) => {
  return c.json({ requests: await listPaymentRequests(c.env, c.get('orgId')) });
});

/**
 * Start an InstaPay payment. Creates a pending claim and returns the IPA plus
 * the reference the customer must write in the transfer note.
 */
app.post('/billing/requests', async (c) => {
  const body = z
    .object({ planId: z.enum(['pro', 'agency']), currency: z.enum(['EGP', 'USD']).default('EGP') })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  // InstaPay is EGP-only and Egypt-only; USD means "contact the team".
  if (body.data.currency !== 'EGP') {
    return c.json({ error: 'contact_team_to_subscribe', planName: 'Plus' }, 402);
  }

  const request = await createPaymentRequest(c.env, c.get('orgId'), c.get('userId'), {
    planId: body.data.planId,
  });
  const instapayIpa = await getSetting(c.env, 'instapay_ipa', '');
  const supportEmail = await getSetting(c.env, 'support_email', 'egytronic.official@googlemail.com');
  return c.json({ request, instapayIpa, supportEmail }, 201);
});

/** Attach proof of an InstaPay transfer to a pending request. */
app.post('/billing/requests/:id/proof', async (c) => {
  const body = z
    .object({
      payerName: z.string().optional(),
      payerIpa: z.string().optional(),
      proofKey: z.string().optional(),
      proofNote: z.string().optional(),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const updated = await attachProof(c.env, c.get('orgId'), c.req.param('id'), body.data);
  if (!updated) return c.json({ error: 'not_found_or_not_pending' }, 404);
  return c.json({ request: updated });
});

/** Redeem a code the team issued. Activates the plan immediately. */
app.post('/billing/redeem', async (c) => {
  const body = z.object({ code: z.string().min(4) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const result = await redeemCode(c.env, c.get('orgId'), c.get('userId'), body.data.code);
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.json({ ok: true, planId: result.planId, expiresAt: result.expiresAt });
});

// ---------------------------------------------------------------- notifications

app.get('/notifications', async (c) => {
  const [items, unread] = await Promise.all([
    listNotifications(c.env, c.get('orgId')),
    unreadCount(c.env, c.get('orgId')),
  ]);
  return c.json({ notifications: items, unread });
});

app.post('/notifications/read', async (c) => {
  const body = z.object({ ids: z.array(z.string().uuid()).optional() }).safeParse(
    await c.req.json().catch(() => ({})),
  );
  const updated = await markNotificationsRead(c.env, c.get('orgId'), body.success ? body.data.ids : undefined);
  return c.json({ ok: true, updated });
});

/** Register a device for push. Called by the app after the user signs in. */
app.post('/devices', async (c) => {
  const body = z
    .object({
      token: z.string().min(8),
      platform: z.enum(['web', 'android', 'ios', 'desktop']).default('web'),
      label: z.string().optional(),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  await registerDevice(c.env, c.get('orgId'), c.get('userId'), body.data);
  return c.json({ ok: true }, 201);
});

app.delete('/devices', async (c) => {
  const token = c.req.query('token');
  if (!token) return c.json({ error: 'missing_token' }, 400);
  const ok = await removeDevice(c.env, c.get('orgId'), token);
  return c.json({ ok });
});

// ------------------------------------------------------------------ support

/**
 * The ways to reach the team. Public on purpose: a prospect who has not signed
 * up yet still needs to ask about the Plus plan.
 */
app.get('/contact', async (c) => {
  const [whatsapp, email, phone, hours] = await Promise.all([
    getSetting(c.env, 'contact_whatsapp', ''),
    getSetting(c.env, 'support_email', 'egytronic.official@googlemail.com'),
    getSetting(c.env, 'contact_phone', ''),
    getSetting(c.env, 'support_hours', ''),
  ]);
  return c.json(
    await contactChannels(c.env, {
      contact_whatsapp: whatsapp,
      support_email: email,
      contact_phone: phone || whatsapp,
      support_hours: hours,
    }),
  );
});

/** The org's own support threads, newest activity first. */
app.get('/support/threads', async (c) => {
  return c.json({ threads: await listThreads(c.env, c.get('orgId')) });
});

/** Open a thread. The first message is sent with it, so one call starts a chat. */
app.post('/support/threads', async (c) => {
  const body = z
    .object({
      subject: z.string().min(2).max(160),
      topic: z.enum(['general', 'billing', 'plan', 'technical', 'other']).default('general'),
      body: z.string().min(1).max(4000),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const created = await createThread(c.env, c.get('orgId'), c.get('userId'), body.data);
  return c.json(created, 201);
});

app.get('/support/threads/:id', async (c) => {
  const thread = await getThread(c.env, c.req.param('id'), c.get('orgId'));
  if (!thread) return c.json({ error: 'not_found' }, 404);
  return c.json(thread);
});

/** Append a customer message to one of the org's own threads. */
app.post('/support/threads/:id/messages', async (c) => {
  const body = z.object({ body: z.string().min(1).max(4000) }).safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const existing = await getThread(c.env, c.req.param('id'), c.get('orgId'));
  if (!existing) return c.json({ error: 'not_found' }, 404);
  const message = await replyToThread(c.env, c.req.param('id'), {
    body: body.data.body,
    authorKind: 'customer',
    authorId: c.get('userId'),
  });
  return c.json({ message }, 201);
});

// ---------------------------------------------------------------- platform admin

app.route('/', adminRoutes);
app.route('/', scoutRoutes);
app.route('/', oauthRoutes);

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

app.get('/brands', async (c) => {
  const rows = await db(c.env, c.get('orgId'))`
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
  const sql = db(c.env, c.get('orgId'));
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

  const sql = db(c.env, c.get('orgId'));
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
  const sql = db(c.env, c.get('orgId'));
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

/**
 * Ingest a whole site. Pages are fetched in order and merged, so a brand kit
 * can be assembled from a home page, an about page and a menu in one action.
 * The first page that yields a brand creates/updates the kit; later pages only
 * fill gaps, so nothing a human typed is overwritten.
 */
app.post('/brands/ingest', async (c) => {
  const body = z
    .object({ urls: z.array(z.string().min(1)).min(1).max(10) })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const pages: { url: string; brand: BrandFetchResult['brand']; warnings: string[] }[] = [];
  const merged: Partial<BrandKit> = {};
  for (const url of body.data.urls) {
    const result = await fetchBrandFromWebsite(url);
    pages.push({ url, brand: result.brand, warnings: result.warnings });
    Object.assign(merged, mergeBrand(merged, result.brand));
  }

  const sql = db(c.env, c.get('orgId'));
  const orgId = c.get('orgId');
  const existingRows = await sql`
    select id, name, website, colors from brands
    where org_id = ${orgId} order by is_default desc, created_at desc limit 1`;
  const existing = existingRows[0];
  const colors = JSON.stringify({
    primary: merged.primaryColor ?? '#0B1B3A',
    accent: merged.accentColor ?? '#F59E0B',
  });

  if (!existing) {
    const [created] = await sql`
      insert into brands (org_id, name, website, logo_url, colors, source, fetched_at, is_default)
      values (${orgId}, ${merged.name ?? 'Monarch'}, ${merged.website ?? body.data.urls[0]},
              ${merged.logoUrl ?? null}, ${colors}::jsonb, 'website', now(), true)
      returning id, name, website, logo_url, colors, source, fetched_at, is_default`;
    return c.json({ applied: created, pages }, 201);
  }

  const [updated] = await sql`
    update brands set
      name = coalesce(nullif(${merged.name ?? ''}, ''), name),
      website = coalesce(website, ${merged.website ?? null}),
      logo_url = coalesce(logo_url, ${merged.logoUrl ?? null}),
      colors = ${colors}::jsonb,
      source = 'website', fetched_at = now(), updated_at = now()
    where id = ${existing.id} and org_id = ${orgId}
    returning id, name, website, logo_url, colors, source, fetched_at, is_default`;
  return c.json({ applied: updated, pages });
});

/** Upload a logo image and store it, returning a URL the brand kit can use. */
app.post('/brands/logo', async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'invalid_input' }, 400);
  const file = asUpload(form.get('file'));
  if (!file || file.size === 0) return c.json({ error: 'file_required' }, 400);
  if (file.size > MAX_LOGO_BYTES) return c.json({ error: 'file_too_large' }, 413);
  if (!isImageFile(file.name, file.type)) return c.json({ error: 'unsupported_image_type' }, 415);
  const orgId = c.get('orgId');
  const ext = (file.name.split('.').pop() ?? 'png').toLowerCase();
  const key = `orgs/${orgId}/brand/logo-${Date.now()}.${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await blobStore(c.env, orgId).put(key, bytes, file.type || 'image/png');
  return c.json({ url: `/files?key=${encodeURIComponent(key)}` }, 201);
});

// ------------------------------------------------------------- templates

const templateInput = z.object({
  name: z.string().min(1),
  kind: z.enum(['quote', 'invoice', 'slides', 'sheet']).default('slides'),
  plan: z.unknown().optional(),
  source: z.enum(['manual', 'ai', 'upload']).default('manual'),
  isDefault: z.boolean().default(false),
});

app.get('/templates', async (c) => {
  const sql = db(c.env, c.get('orgId'));
  const rows = await sql`
    select id, name, kind, plan, source, is_default, created_at, updated_at
    from templates where org_id = ${c.get('orgId')}
    order by is_default desc, updated_at desc`;
  return c.json({ templates: rows });
});

app.post('/templates', async (c) => {
  const body = templateInput.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const sql = db(c.env, c.get('orgId'));
  const orgId = c.get('orgId');
  if (body.data.isDefault) await sql`update templates set is_default = false where org_id = ${orgId}`;
  const [row] = await sql`
    insert into templates (org_id, name, kind, plan, source, is_default)
    values (${orgId}, ${body.data.name}, ${body.data.kind},
            ${body.data.plan ? JSON.stringify(body.data.plan) : null}::jsonb,
            ${body.data.source}, ${body.data.isDefault})
    returning id, name, kind, plan, source, is_default, created_at, updated_at`;
  return c.json({ template: row }, 201);
});

app.put('/templates/:id', async (c) => {
  const body = templateInput.partial().safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env, c.get('orgId'));
  const orgId = c.get('orgId');
  const id = c.req.param('id');
  if (body.data.isDefault) await sql`update templates set is_default = false where org_id = ${orgId}`;
  const [row] = await sql`
    update templates set
      name = coalesce(${body.data.name ?? null}, name),
      kind = coalesce(${body.data.kind ?? null}, kind),
      plan = coalesce(${body.data.plan ? JSON.stringify(body.data.plan) : null}::jsonb, plan),
      source = coalesce(${body.data.source ?? null}, source),
      is_default = coalesce(${body.data.isDefault ?? null}, is_default),
      updated_at = now()
    where id = ${id} and org_id = ${orgId}
    returning id, name, kind, plan, source, is_default, created_at, updated_at`;
  if (!row) return c.json({ error: 'not_found' }, 404);
  return c.json({ template: row });
});

app.delete('/templates/:id', async (c) => {
  const sql = db(c.env, c.get('orgId'));
  await sql`delete from templates where id = ${c.req.param('id')} and org_id = ${c.get('orgId')}`;
  return c.json({ ok: true });
});

/**
 * Reverse-engineer a template from an uploaded file. The text is read locally
 * and handed to the same design director that plans a live document, so an
 * uploaded outline becomes a deck plan the studio can then be edited by hand.
 */
app.post('/templates/from-file', async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'invalid_input' }, 400);
  const file = asUpload(form.get('file'));
  if (!file || file.size === 0) return c.json({ error: 'file_required' }, 400);
  if (file.size > MAX_FILE_BYTES) return c.json({ error: 'file_too_large' }, 413);
  let text: string;
  try {
    text = readTextFile(file.name, file.type, new Uint8Array(await file.arrayBuffer()));
  } catch {
    return c.json({ error: 'unsupported_file_type', filename: file.name }, 415);
  }
  const language = ((form.get('language') as string) ?? 'ar') === 'en' ? 'en' : 'ar';
  const spec = await extractDocument(
    { kind: 'slides', language, currency: (form.get('currency') as string) ?? 'EGP', text },
    extractionProvider(c.env),
  );
  const brand = await loadBrand(c.env, c.get('orgId'));
  const providers = defaultDesignProviders(c.env);
  const provider = providers.length > 0 ? chainDesignProvider(providers) : undefined;
  const { plan } = await planDeckDetailed(spec, brand, { provider });
  const name = (form.get('name') as string) || spec.title || 'قالب مرفوع';
  const sql = db(c.env, c.get('orgId'));
  const [row] = await sql`
    insert into templates (org_id, name, kind, plan, source)
    values (${c.get('orgId')}, ${name}, 'slides', ${JSON.stringify(plan)}::jsonb, 'upload')
    returning id, name, kind, plan, source, is_default, created_at, updated_at`;
  return c.json({ template: row }, 201);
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

// ------------------------------------------------------------------- MCP

/** Headers every MCP response carries, including errors. */
const MCP_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Monarch-Key, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

/**
 * MCP over Streamable HTTP. Stateless: a fresh server and transport per request,
 * and the org is resolved from the key the client presents. The key may arrive
 * as `Authorization: Bearer`, `X-Monarch-Key`, or a `?key=` query parameter, so
 * the same endpoint works for desktop clients and simple scripts alike.
 *
 * Two concessions to real clients, both learned the hard way:
 *
 * 1. GET is answered with a live SSE stream that flushes a comment at once.
 *    The spec makes the standalone stream optional, but real clients differ on
 *    what "absent" means: the Node SDK treats a 405 as "no stream" and moves
 *    on, while the Python SDK calls `raise_for_status()` and dies on the 405.
 *    A stream that opens with no bytes also hangs clients that wait for the
 *    first event. So: always 200, always flush immediately, then keep alive.
 * 2. A POST that omits `text/event-stream` from Accept is served as JSON
 *    instead of 406. `enableJsonResponse` already means responses are JSON, so
 *    the SDK's event-stream Accept requirement is stricter than we need, and
 *    Claude Desktop, Cursor and the raw curl examples do send a bare
 *    `Accept: application/json`.
 */
app.all('/mcp', async (c) => {
  if (c.req.method === 'OPTIONS') return new Response(null, { status: 204, headers: MCP_HEADERS });

  const header = c.req.header('Authorization') ?? '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const key = bearer || c.req.header('X-Monarch-Key') || c.req.query('key') || '';
  // Point keyless clients at the OAuth discovery document so they can start
  // the authorization flow themselves and open a consent tab.
  const unauthorized = (error: string) =>
    c.json({ error }, 401, {
      ...MCP_HEADERS,
      'WWW-Authenticate': `Bearer resource_metadata="${new URL(c.req.url).origin}/.well-known/oauth-protected-resource"`,
    });
  if (!key) return unauthorized('missing_key');

  // A key and an OAuth access token share the same header, so try the key
  // first and fall back to the token table. Both resolve to an org whose plan
  // must allow MCP.
  const org = (await resolveMcpOrg(c.env, key)) ?? (await resolveOAuthToken(c.env, key));
  if (!org) return unauthorized('invalid_key');

  // The standalone SSE stream. This server is stateless, so it never pushes a
  // server-initiated message; the stream exists only so clients that require
  // one are satisfied. The opening comment is what stops them waiting.
  if (c.req.method === 'GET') {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(': connected\n\n'));
        timer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            if (timer) clearInterval(timer);
          }
        }, 15_000);
      },
      cancel() {
        if (timer) clearInterval(timer);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        ...MCP_HEADERS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createMonarchMcpServer(liveServices(c.env), org.orgId);
  await server.connect(transport);

  // Rewrite a missing/partial Accept so the SDK accepts the request; the
  // response is JSON regardless because of enableJsonResponse.
  const raw = c.req.raw;
  const accept = raw.headers.get('accept') ?? '';
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    const headers = new Headers(raw.headers);
    headers.set('Accept', 'application/json, text/event-stream');
    const response = await transport.handleRequest(new Request(raw, { headers }));
    const out = new Headers(response.headers);
    for (const [k, v] of Object.entries(MCP_HEADERS)) out.set(k, v);
    return new Response(response.body, { status: response.status, headers: out });
  }

  const response = await transport.handleRequest(raw);
  const out = new Headers(response.headers);
  for (const [k, v] of Object.entries(MCP_HEADERS)) out.set(k, v);
  return new Response(response.body, { status: response.status, headers: out });
});

// --------------------------------------------------------------- clients

app.get('/clients', async (c) => {
  const rows = await db(c.env, c.get('orgId'))`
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
  const [row] = await db(c.env, c.get('orgId'))`
    insert into clients (org_id, name, address, email, phone, tax_id)
    values (${c.get('orgId')}, ${d.name}, ${d.address ?? null}, ${d.email ?? null}, ${d.phone ?? null}, ${d.taxId ?? null})
    returning id, name, address, email, phone, tax_id`;
  return c.json({ client: row }, 201);
});

// ------------------------------------------------------------ price lists

app.get('/price-lists', async (c) => {
  const sql = db(c.env, c.get('orgId'));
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
  const sql = db(c.env, c.get('orgId'));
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
const extractSchema = z.object({
  kind: z.enum(['quote', 'invoice', 'slides', 'sheet']).default('quote'),
  language: z.enum(['ar', 'en']).default('ar'),
  currency: z.string().default('EGP'),
  text: z.string().default(''),
});

/** Guard rails for uploads: a big file should fail fast, not time out. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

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

app.post('/documents', async (c) => {
  const body = createSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const parsed = DocumentSpecSchema.safeParse(body.data.spec);
  if (!parsed.success) return c.json({ error: 'invalid_spec', details: parsed.error.issues }, 400);

  const spec = parsed.data;
  const orgId = c.get('orgId');

  // Do all the fallible work — calc, audit, client resolution — *before*
  // spending a quota credit. Consuming first meant a failure anywhere below
  // burned a credit with no document to show for it.
  const { computed, report } = await computeAndAudit(c.env, orgId, spec);
  const clientId = await resolveClientId(c.env, orgId, spec, body.data.clientId);

  // Plan gate: creating a document is what the monthly quota counts.
  const plan = await loadOrgPlan(c.env, orgId);
  const quota = await consumeDocument(c.env, orgId, plan?.documentsPerMonth ?? null);
  if (!quota.allowed) {
    return c.json(
      { error: 'quota_exceeded', used: quota.used, limit: quota.limit, plan: plan?.id ?? 'free' },
      402,
    );
  }

  const serial = spec.serial ?? newSerial(spec.kind);
  let row;
  try {
    [row] = await db(c.env, orgId)`
      insert into documents (org_id, kind, serial, client_id, status, spec, computed, audit, created_by)
      values (${orgId}, ${spec.kind}, ${serial}, ${clientId},
              ${report.verdict}, ${JSON.stringify(spec)}::jsonb, ${JSON.stringify(computed)}::jsonb,
              ${JSON.stringify(report)}::jsonb, ${c.get('userId')})
      returning id, kind, serial, status, created_at`;
  } catch (error) {
    // The credit was spent but no document landed; give it back.
    await releaseDocument(c.env, orgId).catch(() => {});
    throw error;
  }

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
  const sql = db(c.env, c.get('orgId'));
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
  const sql = db(c.env, c.get('orgId'));
  const rows = await sql`
    delete from documents where id = ${c.req.param('id')} and org_id = ${c.get('orgId')}
    returning id`;
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

/**
 * Archive (soft delete) or restore a document. Archived rows keep their spec,
 * audit trail and rendered files; they are simply hidden from the active list.
 */
app.post('/documents/:id/archive', async (c) => {
  const body = z.object({ archived: z.boolean().default(true) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env, c.get('orgId'));
  const rows = await sql`
    update documents
    set archived_at = case when ${body.data.archived} then now() else null end, updated_at = now()
    where id = ${c.req.param('id')} and org_id = ${c.get('orgId')}
    returning id, archived_at`;
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ document: rows[0] });
});

/**
 * The send gate. This is the product's core promise: a document does not leave
 * the building until its audit says so. `blocked` is never releasable; a
 * `review` verdict needs an explicit human acknowledgement, which is recorded
 * on the delivery row so there is an audit trail of what was waved through.
 */
app.post('/documents/:id/send', async (c) => {
  const body = z
    .object({
      channelId: z.string().uuid().optional(),
      to: z.string().min(1).optional(),
      acknowledge: z.boolean().default(false),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);

  const sql = db(c.env, c.get('orgId'));
  const orgId = c.get('orgId');
  const rows = await sql`
    select id, kind, serial, status, spec, computed, audit, sent_at, archived_at
    from documents where id = ${c.req.param('id')} and org_id = ${orgId} limit 1`;
  const doc = rows[0];
  if (!doc) return c.json({ error: 'not_found' }, 404);
  if (doc.archived_at) return c.json({ error: 'document_archived' }, 409);

  const report = doc.audit as AuditReport;
  const decision = decideSend({
    verdict: report.verdict,
    findings: report.findings,
    acknowledge: body.data.acknowledge,
  });
  if (!decision.allowed) {
    return c.json(
      {
        error: decision.reason,
        verdict: decision.verdict,
        blocking: decision.blocking,
        hint:
          decision.reason === 'review_unacknowledged'
            ? 'أكّد التحذيرات (acknowledge=true) لإتمام الإرسال'
            : 'المستند فيه أخطاء مانعة لازم تتصلح قبل الإرسال',
      },
      409,
    );
  }

  // A channel is optional: a manual send can still be recorded. When a channel
  // is named it must belong to the org and be enabled.
  let channelId: string | null = null;
  if (body.data.channelId) {
    const ch = await sql`
      select id, type, enabled from channels
      where id = ${body.data.channelId} and org_id = ${orgId} limit 1`;
    if (!ch[0]) return c.json({ error: 'channel_not_found' }, 404);
    if (!ch[0].enabled) return c.json({ error: 'channel_disabled' }, 409);
    channelId = ch[0].id as string;
  }

  let deliveryId: string | null = null;
  if (channelId) {
    deliveryId = await claimDelivery(c.env, orgId, channelId, `send:${doc.id}:${Date.now()}`);
  }

  await sql`
    update documents set status = 'sent', sent_at = now(), updated_at = now()
    where id = ${doc.id} and org_id = ${orgId}`;
  if (channelId) {
    await touchChannel(c.env, orgId, channelId);
    if (deliveryId) {
      await completeDelivery(
        c.env,
        orgId,
        deliveryId,
        'sent',
        body.data.acknowledge && report.verdict === 'review'
          ? 'sent with acknowledged warnings'
          : 'sent',
        doc.id as string,
      );
    }
  }

  return c.json({
    ok: true,
    document: { id: doc.id, serial: doc.serial, status: 'sent' },
    verdict: decision.verdict,
    acknowledged: body.data.acknowledge,
  });
});

app.get('/documents', async (c) => {
  // By default the active list hides archived documents; `archived=1` lists
  // only the archive, and `archived=all` lists everything.
  const sql = db(c.env, c.get('orgId'));
  const scope = c.req.query('archived') ?? '0';
  const wantArchived = scope === '1';
  const rows = await sql`
    select d.id, d.kind, d.serial, d.status, d.created_at, d.updated_at, d.archived_at, c.name as client_name
    from documents d left join clients c on c.id = d.client_id
    where d.org_id = ${c.get('orgId')}
      and (${scope === 'all'} or (d.archived_at is not null) = ${wantArchived})
    order by d.updated_at desc nulls last, d.created_at desc limit 200`;
  return c.json({ documents: rows });
});

app.get('/documents/:id', async (c) => {
  const rows = await db(c.env, c.get('orgId'))`
    select id, kind, serial, status, spec, computed, audit, created_at, updated_at, archived_at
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
  // A brand is optional here: an unsaved draft may have no kit yet. When the
  // caller sends none, fall back to the org's saved brand so the preview is
  // brand-locked instead of using the schema defaults.
  const brand = body.data.brand
    ? BrandKitSchema.parse({ name: '', ...body.data.brand })
    : await loadBrand(c.env, c.get('orgId'));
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

/**
 * Render an already-approved (and possibly hand-edited) plan to preview HTML.
 *
 * Stateless and free of model calls: the design studio edits the plan locally,
 * so this turns the current edit into the deck the client would see without
 * re-planning or persisting anything.
 */
app.post('/design/preview', async (c) => {
  const body = z
    .object({
      plan: z.unknown(),
      language: z.enum(['ar', 'en']).default('ar'),
      brand: BrandKitSchema.partial().optional(),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);

  const parsed = DeckPlanSchema.safeParse(body.data.plan);
  if (!parsed.success) return c.json({ error: 'invalid_plan', details: parsed.error.issues }, 400);

  // Same fallback as /design/plan: an explicit kit wins, otherwise render with
  // the org's saved brand so the studio preview matches the real document.
  const brand = body.data.brand
    ? BrandKitSchema.parse({ name: '', ...body.data.brand })
    : await loadBrand(c.env, c.get('orgId'));
  const design = composeDesign(parsed.data, { rtl: body.data.language !== 'en' });
  return c.json({
    html: new TextDecoder().decode(renderDeckHtml(design, brand)),
    slideCount: design.slides.length,
    archetypes: design.slides.map((s) => s.archetype),
  });
});

/** Plan a deck without rendering it, so a human can review the design first. */
app.post('/documents/:id/design', async (c) => {
  const body = z
    .object({ brandId: z.string().uuid().optional(), plan: z.unknown().optional() })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const sql = db(c.env, c.get('orgId'));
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
  const sql = db(c.env, c.get('orgId'));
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

  const store = blobStore(c.env, orgId);
  const rendered: Record<string, Uint8Array> = {};
  const engineMeta: { via?: 'browser' | 'fallback' } = {};
  for (const format of body.data.formats) {
    rendered[format] = await renderOne(format, spec, computed, brand, design, c.env.BROWSER, engineMeta);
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
    if (format === 'pdf' && engineMeta.via) headers['X-Monarch-Pdf-Engine'] = engineMeta.via;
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

/**
 * The print-locked HTML for a document. This is the same markup the browser
 * renderer turns into a PDF, exposed directly so a user can download it, open
 * it, and print it from any browser — pagination and Arabic included, no
 * server-side renderer required.
 */
app.get('/documents/:id/print', async (c) => {
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
  const rows = await sql`
    select id, kind, serial, spec, computed from documents
    where id = ${c.req.param('id')} and org_id = ${orgId} limit 1`;
  const doc = rows[0];
  if (!doc) return c.json({ error: 'not_found' }, 404);
  const brand = await loadBrand(c.env, orgId);
  const spec: DocumentSpec & { serial?: string } = {
    ...(doc.spec as DocumentSpec),
    serial: (doc.serial as string) ?? undefined,
  };
  const html = renderDocumentHtml(spec, doc.computed as never, brand, {
    direction: spec.language === 'en' ? 'ltr' : 'rtl',
  });
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `inline; filename="${doc.serial ?? 'document'}.html"`,
      // The document is generated from user data: forbid scripts and framing so
      // an injected document cannot run in the API origin.
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: https:; frame-ancestors 'self'",
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

app.get('/documents/:id/files', async (c) => {
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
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
  const blob = await blobStore(c.env, orgId).get(key);
  if (!blob) return c.json({ error: 'not_found' }, 404);
  return new Response(blob.data, {
    headers: { 'Content-Type': blob.contentType, 'Content-Disposition': `attachment; filename="${key.split('/').pop()}"` },
  });
});

/**
 * Telegram webhook. Unauthenticated by design: Telegram cannot sign a payload,
 * so the channel is identified by a secret path segment (its `webhookSecret`).
 * The update is acknowledged immediately and the turn runs in the background,
 * because Telegram retries a webhook that does not answer within a few seconds
 * and a turn takes longer than that.
 */
app.post('/channels/telegram/:secret', async (c) => {
  const secret = c.req.param('secret');
  const channel = await findChannelByWebhookSecret(c.env, secret);
  if (!channel) return c.json({ error: 'unknown_channel' }, 404);

  const update = await c.req.json().catch(() => null);
  const inbound = parseTelegramUpdate(update);
  // A non-text update (edit, join, sticker) is acknowledged and ignored.
  if (!inbound) return c.json({ ok: true });

  const orgId = channel.org_id as string;
  const channelId = channel.id as string;

  // Idempotency: Telegram retries a delivery with the same update id.
  const deliveryId = await claimDelivery(c.env, orgId, channelId, `tg:${inbound.updateId}`);
  if (!deliveryId) return c.json({ ok: true, duplicate: true });

  const botToken = c.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    await completeDelivery(c.env, orgId, deliveryId, 'failed', 'TELEGRAM_BOT_TOKEN not set');
    return c.json({ ok: true, error: 'not_configured' });
  }

  const store = liveStore(c.env, orgId);
  const work = handleChannelTurn(c.env, store, {
    orgId,
    channel: 'telegram',
    channelRef: inbound.chatId,
    message: inbound.text,
  }).then(async (reply) => {
    await sendTelegramMessage(botToken, inbound.chatId, reply);
    await completeDelivery(c.env, orgId, deliveryId, 'sent', 'agent reply');
    await touchChannel(c.env, orgId, channelId);
  });

  const onError = (error: unknown) => {
    console.warn('telegram:turn_failed', error instanceof Error ? error.message : error);
    return completeDelivery(c.env, orgId, deliveryId, 'failed', 'turn failed').catch(() => {});
  };
  // Hono throws when reading `executionCtx` outside a real Worker request, so
  // probe it rather than assume it exists (tests call the route directly).
  let ctx: { waitUntil?: (p: Promise<unknown>) => void } | null = null;
  try {
    ctx = c.executionCtx ?? null;
  } catch {
    ctx = null;
  }
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(work.catch(onError));
  else await work.catch(onError);
  return c.json({ ok: true });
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
  if (type === 'telegram') return plan.telegramEnabled;
  return false;
}

app.get('/channels', async (c) => {
  const channels = await listChannels(c.env, c.get('orgId'));
  return c.json({ channels });
});

app.post('/channels', async (c) => {
  const body = z
    .object({
      type: z.enum(['webhook', 'whatsapp', 'mcp', 'telegram']),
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
  const deliveryId = await claimDelivery(c.env, orgId, channelId, dedupeKey);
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

    const [doc] = await db(c.env, orgId)`
      insert into documents (org_id, kind, serial, client_id, status, spec, computed, audit, created_by)
      values (${orgId}, ${spec.kind}, ${serial}, ${clientId}, ${report.verdict},
              ${JSON.stringify(spec)}::jsonb, ${JSON.stringify(computed)}::jsonb,
              ${JSON.stringify(report)}::jsonb, null)
      returning id, kind, serial, status`;

    await completeDelivery(c.env, orgId, deliveryId, 'sent', `document ${serial}`, doc!.id as string);
    await touchChannel(c.env, orgId, channelId);
    return c.json({ document: doc, spec, computed, audit: report }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown';
    await completeDelivery(c.env, orgId, deliveryId, 'failed', message);
    return c.json({ error: 'extract_failed', detail: message }, 422);
  }
});

// ------------------------------------------------------- agent

/** The conversational AI employee. Mounted at /agent behind authMiddleware. */
app.route('/agent', agentRoutes);

// ------------------------------------------------------- extract provider

/**
 * The API serves JSON only. A path that is not a known API prefix is not a
 * route here, so answer with a plain JSON 404 — the web app has its own host.
 */
app.notFound((c) => c.json({ error: 'not_found' }, 404));

app.onError(onErrorHandler);

// Durable Object class must be exported from the Worker entry for the
// `SCOUT` binding in wrangler.toml to resolve.
export { ScoutJob } from './scout/durable.js';

export default app;
