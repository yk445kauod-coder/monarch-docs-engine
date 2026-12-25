/**
 * Platform administration — the SaaS owners' view of the whole system.
 *
 * Everything here is gated by `is_platform_admin` on the user, not by plan. The
 * one bootstrap exception is `/platform/claim`, which works only while no owner
 * exists yet, so a fresh deployment has a way in without shipping a hardcoded
 * password.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { adminDb, type Env } from './db.js';
import {
  activatePlan,
  allSettings,
  approvePayment,
  createRedeemCode,
  expirePlans,
  listPendingPayments,
  listRedeemCodes,
  rejectPayment,
  setRedeemCodeDisabled,
  setSetting,
} from './billing.js';
import { notify } from './notifications.js';
import {
  getThread,
  listAllThreads,
  replyToThread,
  setThreadStatus,
} from './support.js';
import { hashPassword } from './auth.js';
import { authMiddleware, type AppEnv } from './middleware.js';

export const adminRoutes = new Hono<AppEnv>();

/** True when the user is a platform owner. */
export async function isPlatformAdmin(env: Env, userId: string): Promise<boolean> {
  const rows = await adminDb(env)`select is_platform_admin from users where id = ${userId} limit 1`;
  return Boolean(rows[0]?.is_platform_admin);
}

// Bootstrap: reachable only while no owner exists. Kept off `/admin/*` so the
// owner middleware below cannot shadow it.
adminRoutes.post('/platform/claim', async (c) => {
  const body = z
    .object({ email: z.string().email(), password: z.string().min(8), orgName: z.string().min(1) })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const sql = adminDb(c.env);
  const existing = await sql`select id from users where is_platform_admin = true limit 1`;
  if (existing.length > 0) return c.json({ error: 'owner_already_exists' }, 409);

  const [org] = await sql`
    insert into orgs (name, plan, plan_started_at) values (${body.data.orgName}, 'agency', now())
    returning id`;
  const [user] = await sql`
    insert into users (org_id, email, password_hash, role, is_platform_admin)
    values (${org!.id}, ${body.data.email}, ${await hashPassword(body.data.password)}, 'owner', true)
    returning id, email`;
  return c.json({ ok: true, user }, 201);
});

// Everything under /admin requires a platform owner.
adminRoutes.use('/admin/*', authMiddleware);
adminRoutes.use('/admin/*', async (c, next) => {
  if (!(await isPlatformAdmin(c.env, c.get('userId')))) return c.json({ error: 'forbidden' }, 403);
  await next();
});

/** Headline numbers for the owner dashboard. */
adminRoutes.get('/admin/stats', async (c) => {
  const sql = adminDb(c.env);
  const [orgs, users, docs, payments, codes, byPlan, revenue] = await Promise.all([
    sql`select count(*)::int as count from orgs`,
    sql`select count(*)::int as count from users`,
    sql`select count(*)::int as count from documents`,
    sql`select count(*)::int as count from payment_requests where status = 'pending'`,
    sql`select count(*)::int as count from redeem_codes where disabled = false`,
    sql`select plan, count(*)::int as count from orgs group by plan order by plan`,
    sql`select coalesce(sum(amount), 0) as total, currency from payment_requests
        where status = 'approved' group by currency`,
  ]);
  return c.json({
    orgs: Number(orgs[0]?.count ?? 0),
    users: Number(users[0]?.count ?? 0),
    documents: Number(docs[0]?.count ?? 0),
    pendingPayments: Number(payments[0]?.count ?? 0),
    activeCodes: Number(codes[0]?.count ?? 0),
    byPlan: byPlan.map((r) => ({ plan: r.plan as string, count: Number(r.count) })),
    revenue: revenue.map((r) => ({ currency: r.currency as string, total: Number(r.total) })),
  });
});

/** Every org, with its plan, expiry, and counts. */
adminRoutes.get('/admin/orgs', async (c) => {
  const q = c.req.query('q') ?? '';
  const rows = await adminDb(c.env)`
    select o.id, o.name, o.plan, o.plan_started_at, o.plan_expires_at, o.created_at,
           (select count(*)::int from users u where u.org_id = o.id) as users,
           (select count(*)::int from documents d where d.org_id = o.id) as documents
    from orgs o
    where (${q === ''} or o.name ilike ${'%' + q + '%'})
    order by o.created_at desc limit 200`;
  return c.json({ orgs: rows });
});

adminRoutes.get('/admin/orgs/:id', async (c) => {
  const sql = adminDb(c.env);
  const orgId = c.req.param('id');
  const [org] = await sql`select * from orgs where id = ${orgId} limit 1`;
  if (!org) return c.json({ error: 'not_found' }, 404);
  const [users, documents, payments, redemptions] = await Promise.all([
    sql`select id, email, role, is_platform_admin, created_at from users where org_id = ${orgId} order by created_at`,
    sql`select id, kind, serial, status, created_at from documents where org_id = ${orgId} order by created_at desc limit 50`,
    sql`select * from payment_requests where org_id = ${orgId} order by created_at desc limit 50`,
    sql`select * from redeem_redemptions where org_id = ${orgId} order by created_at desc limit 50`,
  ]);
  return c.json({ org, users, documents, payments, redemptions });
});

/** Direct plan override — the owner can grant or revoke without a payment. */
adminRoutes.post('/admin/orgs/:id/plan', async (c) => {
  const body = z
    .object({
      planId: z.enum(['free', 'pro', 'agency']),
      durationDays: z.number().int().positive().nullable().default(30),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const orgId = c.req.param('id');
  const sql = adminDb(c.env);
  const [org] = await sql`select id from orgs where id = ${orgId} limit 1`;
  if (!org) return c.json({ error: 'not_found' }, 404);

  if (body.data.planId === 'free') {
    await sql`update orgs set plan = 'free', plan_expires_at = null where id = ${orgId}`;
    await notify(c.env, {
      orgId,
      kind: 'plan_activated',
      title: 'تم تغيير الباقة',
      body: 'الباقة: free',
      data: { planId: 'free', reason: 'admin_override' },
    });
    return c.json({ ok: true, activation: { planId: 'free', expiresAt: null } });
  }
  const activation = await activatePlan(c.env, orgId, body.data.planId, {
    durationDays: body.data.durationDays,
    reason: 'admin_override',
  });
  return c.json({ ok: true, activation });
});

adminRoutes.get('/admin/users', async (c) => {
  const q = c.req.query('q') ?? '';
  const rows = await adminDb(c.env)`
    select u.id, u.email, u.role, u.is_platform_admin, u.org_id, o.name as org_name, u.created_at
    from users u join orgs o on o.id = u.org_id
    where (${q === ''} or u.email ilike ${'%' + q + '%'})
    order by u.created_at desc limit 200`;
  return c.json({ users: rows });
});

adminRoutes.post('/admin/users/:id/admin', async (c) => {
  const body = z.object({ admin: z.boolean() }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  // Do not let the last owner lock everyone out.
  if (!body.data.admin) {
    const remaining = await adminDb(c.env)`
      select count(*)::int as count from users
      where is_platform_admin = true and id <> ${c.req.param('id')}`;
    if (Number(remaining[0]?.count ?? 0) === 0) return c.json({ error: 'last_owner' }, 409);
  }
  const rows = await adminDb(c.env)`
    update users set is_platform_admin = ${body.data.admin}
    where id = ${c.req.param('id')} returning id`;
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ approvals

adminRoutes.get('/admin/payments', async (c) => {
  const status = c.req.query('status') ?? 'pending';
  const rows =
    status === 'pending'
      ? await listPendingPayments(c.env)
      : await adminDb(c.env)`
          select p.*, o.name as org_name from payment_requests p
          join orgs o on o.id = p.org_id
          where p.status = ${status} order by p.created_at desc limit 100`;
  return c.json({ payments: rows });
});

adminRoutes.post('/admin/payments/:id/approve', async (c) => {
  const body = z.object({ note: z.string().optional() }).safeParse(await c.req.json().catch(() => ({})));
  const result = await approvePayment(
    c.env,
    c.req.param('id'),
    c.get('userId'),
    body.success ? body.data.note : undefined,
  );
  if (!result) return c.json({ error: 'not_found_or_not_pending' }, 404);
  return c.json(result);
});

adminRoutes.post('/admin/payments/:id/reject', async (c) => {
  const body = z.object({ note: z.string().optional() }).safeParse(await c.req.json().catch(() => ({})));
  const result = await rejectPayment(
    c.env,
    c.req.param('id'),
    c.get('userId'),
    body.success ? body.data.note : undefined,
  );
  if (!result) return c.json({ error: 'not_found_or_not_pending' }, 404);
  return c.json({ request: result });
});

// ------------------------------------------------------------------ redeem codes

adminRoutes.get('/admin/codes', async (c) => c.json({ codes: await listRedeemCodes(c.env) }));

adminRoutes.post('/admin/codes', async (c) => {
  const body = z
    .object({
      planId: z.enum(['pro', 'agency']),
      durationDays: z.number().int().positive().default(30),
      maxUses: z.number().int().positive().default(1),
      note: z.string().optional(),
      expiresAt: z.string().optional(),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const created = await createRedeemCode(c.env, c.get('userId'), {
    planId: body.data.planId,
    durationDays: body.data.durationDays,
    maxUses: body.data.maxUses,
    note: body.data.note,
    expiresAt: body.data.expiresAt ?? null,
  });
  // The plaintext is returned exactly once, here.
  return c.json(created, 201);
});

adminRoutes.post('/admin/codes/:id/disable', async (c) => {
  const body = z.object({ disabled: z.boolean() }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const ok = await setRedeemCodeDisabled(c.env, c.req.param('id'), body.data.disabled);
  if (!ok) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ settings & ops

adminRoutes.get('/admin/settings', async (c) => c.json({ settings: await allSettings(c.env) }));

adminRoutes.put('/admin/settings', async (c) => {
  const body = z.record(z.string(), z.unknown()).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  for (const [key, value] of Object.entries(body.data)) {
    await setSetting(c.env, key, value, c.get('userId'));
  }
  return c.json({ ok: true, settings: await allSettings(c.env) });
});

/** Broadcast a notification to every org (or one org) — product announcements. */
adminRoutes.post('/admin/notify', async (c) => {
  const body = z
    .object({ orgId: z.string().uuid().optional(), title: z.string().min(1), body: z.string().optional() })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const targets = body.data.orgId
    ? [body.data.orgId]
    : (await adminDb(c.env)`select id from orgs`).map((r) => r.id as string);
  await Promise.all(
    targets.map((orgId) =>
      notify(c.env, {
        orgId,
        kind: 'system',
        title: body.data.title,
        body: body.data.body,
        data: { broadcast: true },
      }),
    ),
  );
  return c.json({ ok: true, sent: targets.length });
});

/** Run the expiry sweep on demand (there is no scheduler in a Worker). */
adminRoutes.post('/admin/maintenance/expire', async (c) => {
  const downgraded = await expirePlans(c.env);
  return c.json({ ok: true, downgraded });
});

// ------------------------------------------------------------------ support

/** Every org's support threads, so the owner can answer them in one place. */
adminRoutes.get('/admin/support', async (c) => {
  const status = c.req.query('status') ?? 'open';
  return c.json({ threads: await listAllThreads(c.env, { status }) });
});

adminRoutes.get('/admin/support/:id', async (c) => {
  const thread = await getThread(c.env, c.req.param('id'));
  if (!thread) return c.json({ error: 'not_found' }, 404);
  return c.json(thread);
});

/** Reply as the team. The customer gets a notification plus a push. */
adminRoutes.post('/admin/support/:id/reply', async (c) => {
  const body = z.object({ body: z.string().min(1).max(4000) }).safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const message = await replyToThread(c.env, c.req.param('id'), {
    body: body.data.body,
    authorKind: 'team',
    authorId: c.get('userId'),
  });
  if (!message) return c.json({ error: 'not_found' }, 404);
  return c.json({ message }, 201);
});

adminRoutes.post('/admin/support/:id/status', async (c) => {
  const body = z.object({ status: z.enum(['open', 'closed']) }).safeParse(
    await c.req.json().catch(() => ({})),
  );
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const ok = await setThreadStatus(c.env, c.req.param('id'), body.data.status);
  return c.json({ ok });
});
