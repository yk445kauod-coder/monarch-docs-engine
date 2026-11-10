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
}

export interface Usage {
  period: string;
  documentsCreated: number;
  rendersCount: number;
  llmTokens: number;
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
    select period, documents_created, renders_count, llm_tokens
    from usage_counters where org_id = ${orgId} and period = ${period} limit 1`;
  const row = rows[0];
  return {
    period,
    documentsCreated: Number(row?.documents_created ?? 0),
    rendersCount: Number(row?.renders_count ?? 0),
    llmTokens: Number(row?.llm_tokens ?? 0),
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
