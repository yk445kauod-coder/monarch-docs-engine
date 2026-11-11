/**
 * Plan limits and usage accounting.
 *
 * A plan's limits live in the `plans` table so pricing changes do not need a
 * deploy. Usage is counted per org per calendar month in `usage_counters`.
 */
import { adminDb, db, type Env, type Row } from './db.js';

export interface Plan {
  id: string;
  name: string;
  priceMonthlyUsd: number;
  priceMonthlyEgp: number;
  tagline: string | null;
  documentsPerMonth: number | null;
  seats: number | null;
  whatsappEnabled: boolean;
  webhooksEnabled: boolean;
  mcpEnabled: boolean;
  telegramEnabled: boolean;
  scoutPagesPerMonth: number | null;
}

export interface Usage {
  period: string;
  documentsCreated: number;
  rendersCount: number;
  llmTokens: number;
  scoutPages: number;
}

export interface QuotaDecision {
  allowed: boolean;
  used: number;
  limit: number | null;
  plan: string;
}

/** Calendar month in UTC, the accounting period for plan limits. */
export function currentPeriod(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function toPlan(row: Row | undefined): Plan | null {
  if (!row) return null;
  return {
    id: row.id as string,
    name: row.name as string,
    priceMonthlyUsd: Number(row.price_monthly_usd),
    priceMonthlyEgp: Number(row.price_monthly_egp ?? 0),
    tagline: (row.tagline as string) ?? null,
    documentsPerMonth: row.documents_per_month === null ? null : Number(row.documents_per_month),
    seats: row.seats === null ? null : Number(row.seats),
    whatsappEnabled: Boolean(row.whatsapp_enabled),
    webhooksEnabled: Boolean(row.webhooks_enabled),
    mcpEnabled: Boolean(row.mcp_enabled),
    telegramEnabled: Boolean(row.telegram_enabled),
    scoutPagesPerMonth: row.scout_pages_per_month === null || row.scout_pages_per_month === undefined
      ? null
      : Number(row.scout_pages_per_month),
  };
}

export async function listPlans(env: Env): Promise<Plan[]> {
  const rows = await adminDb(env)`select * from plans order by sort_order`;
  return rows.map((r) => toPlan(r)).filter((p): p is Plan => p !== null);
}

export async function loadOrgPlan(env: Env, orgId: string): Promise<Plan | null> {
  const rows = await db(env, orgId)`
    select p.* from plans p join orgs o on o.plan = p.id where o.id = ${orgId} limit 1`;
  return toPlan(rows[0]);
}

export async function loadUsage(env: Env, orgId: string, period = currentPeriod()): Promise<Usage> {
  const rows = await db(env, orgId)`
    select period, documents_created, renders_count, llm_tokens, scout_pages
    from usage_counters where org_id = ${orgId} and period = ${period} limit 1`;
  const row = rows[0];
  return {
    period,
    documentsCreated: Number(row?.documents_created ?? 0),
    rendersCount: Number(row?.renders_count ?? 0),
    llmTokens: Number(row?.llm_tokens ?? 0),
    scoutPages: Number(row?.scout_pages ?? 0),
  };
}

/**
 * Atomically count one document against the org's monthly quota.
 *
 * The guard lives in the upsert: when the counter is already at the limit the
 * `where` fails, no row comes back, and the caller is denied. That keeps two
 * concurrent creates from both passing a separate read-then-write check.
 */
export async function consumeDocument(env: Env, orgId: string, limit: number | null): Promise<QuotaDecision> {
  const sql = db(env, orgId);
  const period = currentPeriod();
  if (limit === null) {
    const [row] = await sql`
      insert into usage_counters (org_id, period, documents_created) values (${orgId}, ${period}, 1)
      on conflict (org_id, period)
      do update set documents_created = usage_counters.documents_created + 1
      returning documents_created`;
    return { allowed: true, used: Number(row?.documents_created ?? 1), limit, plan: '' };
  }
  const rows = await sql`
    insert into usage_counters (org_id, period, documents_created) values (${orgId}, ${period}, 1)
    on conflict (org_id, period)
    do update set documents_created = usage_counters.documents_created + 1
    where usage_counters.documents_created < ${limit}
    returning documents_created`;
  if (rows.length > 0) {
    return { allowed: true, used: Number(rows[0]!.documents_created), limit, plan: '' };
  }
  const used = (await loadUsage(env, orgId, period)).documentsCreated;
  return { allowed: false, used, limit, plan: '' };
}

/**
 * Return one document credit to the org. Called when a create consumed a credit
 * but then failed before the document row landed — otherwise a failed create
 * silently burns quota the owner paid for. Never drops below zero.
 */
export async function releaseDocument(env: Env, orgId: string): Promise<void> {
  const sql = db(env, orgId);
  await sql`
    update usage_counters
    set documents_created = greatest(documents_created - 1, 0)
    where org_id = ${orgId} and period = ${currentPeriod()}`;
}

/** Count one render against the org's monthly quota (same guard as documents). */
export async function consumeRender(env: Env, orgId: string, limit: number | null): Promise<QuotaDecision> {
  const sql = db(env, orgId);
  const period = currentPeriod();
  if (limit === null) {
    const [row] = await sql`
      insert into usage_counters (org_id, period, renders_count) values (${orgId}, ${period}, 1)
      on conflict (org_id, period)
      do update set renders_count = usage_counters.renders_count + 1
      returning renders_count`;
    return { allowed: true, used: Number(row?.renders_count ?? 1), limit, plan: '' };
  }
  const rows = await sql`
    insert into usage_counters (org_id, period, renders_count) values (${orgId}, ${period}, 1)
    on conflict (org_id, period)
    do update set renders_count = usage_counters.renders_count + 1
    where usage_counters.renders_count < ${limit}
    returning renders_count`;
  if (rows.length > 0) {
    return { allowed: true, used: Number(rows[0]!.renders_count), limit, plan: '' };
  }
  const used = (await loadUsage(env, orgId, period)).rendersCount;
  return { allowed: false, used, limit, plan: '' };
}

/**
 * Count crawled pages against the org's monthly crawl quota.
 *
 * Same guard-in-the-upsert shape as documents: the counter is the source of
 * truth, so two concurrent crawls cannot both slip past a read-then-write
 * check. A crawl asks for `n` pages up front and is denied if the month cannot
 * afford them, rather than being cut off mid-crawl.
 */
export async function consumeScoutPages(
  env: Env,
  orgId: string,
  limit: number | null,
  n: number,
): Promise<QuotaDecision> {
  const sql = db(env, orgId);
  const period = currentPeriod();
  const amount = Math.max(0, Math.floor(n));
  if (limit === null) {
    const [row] = await sql`
      insert into usage_counters (org_id, period, scout_pages) values (${orgId}, ${period}, ${amount})
      on conflict (org_id, period)
      do update set scout_pages = usage_counters.scout_pages + ${amount}
      returning scout_pages`;
    return { allowed: true, used: Number(row?.scout_pages ?? amount), limit, plan: '' };
  }
  const rows = await sql`
    insert into usage_counters (org_id, period, scout_pages) values (${orgId}, ${period}, ${amount})
    on conflict (org_id, period)
    do update set scout_pages = usage_counters.scout_pages + ${amount}
    where usage_counters.scout_pages + ${amount} <= ${limit}
    returning scout_pages`;
  if (rows.length > 0) {
    return { allowed: true, used: Number(rows[0]!.scout_pages), limit, plan: '' };
  }
  const used = (await loadUsage(env, orgId, period)).scoutPages;
  return { allowed: false, used, limit, plan: '' };
}
