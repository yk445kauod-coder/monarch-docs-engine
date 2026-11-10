/**
 * Billing: InstaPay payment claims, redeem codes, and plan activation.
 *
 * InstaPay is a push transfer, not a card gateway — there is no checkout API to
 * call. So the flow is: create a payment request with a unique reference and the
 * platform's IPA, the customer transfers from their bank app, then submits proof.
 * An operator approves it and approval activates the plan. Redeem codes are the
 * out-of-band equivalent: the team issues a code after payment, the customer
 * redeems it, and redemption activates the plan immediately.
 *
 * Activation always goes through `activatePlan`, so a paid plan can never be
 * granted without also setting its expiry and writing a notification.
 */
import {
  checkRedeemCode,
  generateRedeemCode,
  nextExpiry,
  normalizeRedeemCode,
  paymentReference,
} from '@monarch/engine';
import { adminDb, db, type Env, type Row } from './db.js';
import { sha256Hex } from './auth.js';
import { notify } from './notifications.js';

export interface PaymentRequest {
  id: string;
  planId: string;
  method: string;
  reference: string;
  amount: number;
  currency: string;
  status: string;
  payerName: string | null;
  payerIpa: string | null;
  proofKey: string | null;
  proofNote: string | null;
  reviewNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export function toPaymentRequest(row: Row): PaymentRequest {
  return {
    id: row.id as string,
    planId: row.plan_id as string,
    method: row.method as string,
    reference: row.reference as string,
    amount: Number(row.amount),
    currency: row.currency as string,
    status: row.status as string,
    payerName: (row.payer_name as string) ?? null,
    payerIpa: (row.payer_ipa as string) ?? null,
    proofKey: (row.proof_key as string) ?? null,
    proofNote: (row.proof_note as string) ?? null,
    reviewNote: (row.review_note as string) ?? null,
    createdAt: String(row.created_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
  };
}

export async function getSetting<T>(env: Env, key: string, fallback: T): Promise<T> {
  const rows = await adminDb(env)`select value from platform_settings where key = ${key} limit 1`;
  return (rows[0]?.value as T) ?? fallback;
}

export async function setSetting(env: Env, key: string, value: unknown, updatedBy?: string): Promise<void> {
  await adminDb(env)`
    insert into platform_settings (key, value, updated_by, updated_at)
    values (${key}, ${JSON.stringify(value)}::jsonb, ${updatedBy ?? null}, now())
    on conflict (key) do update set value = excluded.value,
      updated_by = excluded.updated_by, updated_at = now()`;
}

export async function allSettings(env: Env): Promise<Record<string, unknown>> {
  const rows = await adminDb(env)`select key, value from platform_settings order by key`;
  return Object.fromEntries(rows.map((r) => [r.key as string, r.value]));
}

/** Create a pending InstaPay claim with a unique reference and the plan price. */
export async function createPaymentRequest(
  env: Env,
  orgId: string,
  userId: string,
  input: { planId: string; currency?: string; amount?: number },
): Promise<PaymentRequest> {
  const sql = db(env, orgId);
  const planRows = await sql`select * from plans where id = ${input.planId} limit 1`;
  const plan = planRows[0];
  if (!plan) throw new Error('unknown_plan');

  const currency = input.currency ?? 'EGP';
  const amount = input.amount ?? Number(plan.price_monthly_egp);

  // A reference collision is vanishingly unlikely but cheap to retry.
  let reference = paymentReference();
  for (let attempt = 0; attempt < 5; attempt++) {
    const clash = await sql`select id from payment_requests where reference = ${reference} limit 1`;
    if (clash.length === 0) break;
    reference = paymentReference();
  }

  const [row] = await sql`
    insert into payment_requests (org_id, requested_by, plan_id, method, reference, amount, currency)
    values (${orgId}, ${userId}, ${input.planId}, 'instapay', ${reference}, ${amount}, ${currency})
    returning *`;
  return toPaymentRequest(row!);
}

export async function listPaymentRequests(env: Env, orgId: string): Promise<PaymentRequest[]> {
  const rows = await db(env, orgId)`
    select * from payment_requests where org_id = ${orgId} order by created_at desc`;
  return rows.map(toPaymentRequest);
}

export async function listPendingPayments(env: Env, limit = 100): Promise<(PaymentRequest & { orgName: string })[]> {
  const rows = await adminDb(env)`
    select p.*, o.name as org_name from payment_requests p
    join orgs o on o.id = p.org_id
    where p.status = 'pending' order by p.created_at desc limit ${limit}`;
  return rows.map((r) => ({ ...toPaymentRequest(r), orgName: r.org_name as string }));
}

export async function attachProof(
  env: Env,
  orgId: string,
  requestId: string,
  proof: { payerName?: string; payerIpa?: string; proofKey?: string; proofNote?: string },
): Promise<PaymentRequest | null> {
  const rows = await db(env, orgId)`
    update payment_requests set
      payer_name = coalesce(${proof.payerName ?? null}, payer_name),
      payer_ipa = coalesce(${proof.payerIpa ?? null}, payer_ipa),
      proof_key = coalesce(${proof.proofKey ?? null}, proof_key),
      proof_note = coalesce(${proof.proofNote ?? null}, proof_note),
      paid_at = coalesce(paid_at, now())
    where id = ${requestId} and org_id = ${orgId} and status = 'pending'
    returning *`;
  return rows[0] ? toPaymentRequest(rows[0]) : null;
}

/**
 * Activate a paid plan on an org. `durationDays` null means an unlimited grant
 * (an owner override); a code or an approval passes its own duration.
 */
export async function activatePlan(
  env: Env,
  orgId: string,
  planId: string,
  opts: { durationDays?: number | null; reason?: string } = {},
): Promise<{ planId: string; expiresAt: string | null }> {
  const sql = db(env, orgId);
  const durationDays = opts.durationDays ?? null;
  let expiresAt: string | null = null;

  if (durationDays !== null) {
    const current = await sql`select plan_expires_at from orgs where id = ${orgId} limit 1`;
    const currentExpiry = (current[0]?.plan_expires_at as string) ?? null;
    expiresAt = nextExpiry(currentExpiry, durationDays).toISOString();
  }

  await sql`
    update orgs set plan = ${planId}, plan_started_at = now(),
      plan_expires_at = ${expiresAt}::timestamptz
    where id = ${orgId}`;

  await notify(env, {
    orgId,
    kind: 'plan_activated',
    title: 'تم تفعيل باقتك',
    body: `الباقة: ${planId}${expiresAt ? ` حتى ${expiresAt.slice(0, 10)}` : ''}`,
    data: { planId, expiresAt, reason: opts.reason ?? 'activation' },
  });

  return { planId, expiresAt };
}

/** Approve a pending payment and activate the plan it paid for. */
export async function approvePayment(
  env: Env,
  requestId: string,
  reviewerId: string,
  note?: string,
): Promise<{ request: PaymentRequest; activation: { planId: string; expiresAt: string | null } } | null> {
  // Platform admin reviewing a payment across orgs: the org is known only
  // after the row is read, so this path is not tenant-scoped.
  const sql = adminDb(env);
  const rows = await sql`
    update payment_requests set status = 'approved', reviewed_by = ${reviewerId},
      reviewed_at = now(), review_note = ${note ?? null}
    where id = ${requestId} and status = 'pending'
    returning *`;
  const row = rows[0];
  if (!row) return null;

  const activation = await activatePlan(env, row.org_id as string, row.plan_id as string, {
    durationDays: 30,
    reason: 'instapay_approved',
  });
  await notify(env, {
    orgId: row.org_id as string,
    kind: 'payment_approved',
    title: 'تم تأكيد الدفع',
    body: `المرجع ${row.reference} — تم تفعيل الباقة`,
    data: { reference: row.reference, planId: row.plan_id },
  });
  return { request: toPaymentRequest(row), activation };
}

export async function rejectPayment(
  env: Env,
  requestId: string,
  reviewerId: string,
  note?: string,
): Promise<PaymentRequest | null> {
  const rows = await adminDb(env)`
    update payment_requests set status = 'rejected', reviewed_by = ${reviewerId},
      reviewed_at = now(), review_note = ${note ?? null}
    where id = ${requestId} and status = 'pending'
    returning *`;
  const row = rows[0];
  if (!row) return null;
  await notify(env, {
    orgId: row.org_id as string,
    kind: 'payment_rejected',
    title: 'لم يتم تأكيد الدفع',
    body: note ?? `المرجع ${row.reference}`,
    data: { reference: row.reference },
  });
  return toPaymentRequest(row);
}

// ------------------------------------------------------------------ redeem codes

export interface RedeemCode {
  id: string;
  planId: string;
  codeHint: string;
  durationDays: number;
  maxUses: number;
  usedCount: number;
  note: string | null;
  expiresAt: string | null;
  disabled: boolean;
  createdAt: string;
}

export function toRedeemCode(row: Row): RedeemCode {
  return {
    id: row.id as string,
    planId: row.plan_id as string,
    codeHint: row.code_hint as string,
    durationDays: Number(row.duration_days),
    maxUses: Number(row.max_uses),
    usedCount: Number(row.used_count),
    note: (row.note as string) ?? null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    disabled: Boolean(row.disabled),
    createdAt: String(row.created_at),
  };
}

/** Mint a code and return the plaintext exactly once — only its hash is stored. */
export async function createRedeemCode(
  env: Env,
  createdBy: string,
  input: { planId: string; durationDays?: number; maxUses?: number; note?: string; expiresAt?: string | null },
): Promise<{ code: string; record: RedeemCode }> {
  const code = generateRedeemCode();
  const hint = code.slice(-4);
  const [row] = await adminDb(env)`
    insert into redeem_codes (code_hash, code_hint, plan_id, duration_days, max_uses, note, created_by, expires_at)
    values (${await sha256Hex(code)}, ${hint}, ${input.planId}, ${input.durationDays ?? 30},
            ${input.maxUses ?? 1}, ${input.note ?? null}, ${createdBy}, ${input.expiresAt ?? null}::timestamptz)
    returning *`;
  return { code, record: toRedeemCode(row!) };
}

export async function listRedeemCodes(env: Env, limit = 100): Promise<RedeemCode[]> {
  const rows = await adminDb(env)`select * from redeem_codes order by created_at desc limit ${limit}`;
  return rows.map(toRedeemCode);
}

export async function setRedeemCodeDisabled(env: Env, id: string, disabled: boolean): Promise<boolean> {
  const rows = await adminDb(env)`
    update redeem_codes set disabled = ${disabled} where id = ${id} returning id`;
  return rows.length > 0;
}

export type RedeemResult =
  | { ok: true; planId: string; expiresAt: string | null }
  | { ok: false; reason: string };

/**
 * Redeem a code for an org. The code is looked up by hash, checked against its
 * own state, then consumed and applied atomically enough that a used-up code
 * cannot be spent twice.
 */
export async function redeemCode(
  env: Env,
  orgId: string,
  userId: string,
  code: string,
): Promise<RedeemResult> {
  // `redeem_codes` is a platform catalogue (no RLS); the redemption record is
  // tenant data, so the two run under different roles.
  const admin = adminDb(env);
  const sql = db(env, orgId);
  const hash = await sha256Hex(normalizeRedeemCode(code));
  const rows = await admin`select * from redeem_codes where code_hash = ${hash} limit 1`;
  const row = rows[0];
  if (!row) return { ok: false, reason: 'code_not_found' };

  const check = checkRedeemCode(code, {
    disabled: Boolean(row.disabled),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    maxUses: Number(row.max_uses),
    usedCount: Number(row.used_count),
  });
  if (!check.ok) return { ok: false, reason: check.reason! };

  // Consume only while uses remain, so two concurrent redemptions cannot both win.
  const consumed = await admin`
    update redeem_codes set used_count = used_count + 1
    where id = ${row.id} and used_count < max_uses and disabled = false
    returning id`;
  if (consumed.length === 0) return { ok: false, reason: 'code_exhausted' };

  const planId = row.plan_id as string;
  const activation = await activatePlan(env, orgId, planId, {
    durationDays: Number(row.duration_days),
    reason: 'redeem',
  });

  await sql`
    insert into redeem_redemptions (code_id, org_id, redeemed_by, plan_id, expires_at)
    values (${row.id}, ${orgId}, ${userId}, ${planId}, ${activation.expiresAt}::timestamptz)`;

  return { ok: true, planId, expiresAt: activation.expiresAt };
}

// ------------------------------------------------------------------ expiry sweep

/**
 * Downgrade orgs whose paid plan has run out. Called opportunistically on login
 * and from the admin panel; there is no scheduler in a Worker.
 */
export async function expirePlans(env: Env): Promise<number> {
  const rows = await adminDb(env)`
    update orgs set plan = 'free', plan_expires_at = null
    where plan <> 'free' and plan_expires_at is not null and plan_expires_at < now()
    returning id`;
  return rows.length;
}
