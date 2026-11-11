/**
 * Inbound channels: signed webhooks and WhatsApp deep links.
 *
 * A channel row carries a signing secret. Webhook callers sign the raw request
 * body with HMAC-SHA256 and send the hex digest in `X-Monarch-Signature`, so a
 * leaked URL alone is not enough to inject documents.
 */
import { adminDb, db, type Env, type Row } from './db.js';

const encoder = new TextEncoder();

const toHex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

export type ChannelType = 'webhook' | 'whatsapp' | 'mcp' | 'telegram';

export interface Channel {
  id: string;
  type: ChannelType;
  label: string | null;
  source: string | null;
  enabled: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  /** Present only on creation; never returned by the list endpoint. */
  secret?: string;
  /** Telegram only, present only on creation: the path token for the webhook URL. */
  webhookSecret?: string;
}

export function generateChannelSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function signPayload(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
}

/** Constant-time comparison so a wrong signature cannot be brute-forced by timing. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Accepts `sha256=<hex>` or a bare hex digest. */
export function parseSignatureHeader(header: string | undefined): string | null {
  if (!header) return null;
  const value = header.includes('=') ? header.split('=').slice(1).join('=') : header;
  return /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : null;
}

/** A wa.me deep link that opens WhatsApp with the message pre-filled. */
export function waLink(phone: string, text: string): string {
  const digits = phone.replace(/[^\d]/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

function toChannel(row: Row, includeSecret = false): Channel {
  const config = (row.config ?? {}) as { source?: string; signingSecret?: string; webhookSecret?: string };
  return {
    id: row.id as string,
    type: row.type as ChannelType,
    label: (row.label as string) ?? null,
    source: config.source ?? null,
    enabled: Boolean(row.enabled),
    createdAt: String(row.created_at),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    ...(includeSecret && config.signingSecret ? { secret: config.signingSecret } : {}),
    ...(includeSecret && config.webhookSecret ? { webhookSecret: config.webhookSecret } : {}),
  };
}

export async function listChannels(env: Env, orgId: string): Promise<Channel[]> {
  const rows = await db(env, orgId)`
    select id, type, label, config, enabled, created_at, last_used_at
    from channels where org_id = ${orgId} order by created_at desc`;
  return rows.map((r) => toChannel(r));
}

export async function createChannel(
  env: Env,
  orgId: string,
  input: { type: ChannelType; label?: string; source?: string },
): Promise<Channel> {
  const secret = generateChannelSecret();
  const source = input.source ?? `${input.type}-${secret.slice(0, 8)}`;
  // Telegram authenticates its webhook with a secret token in the path, not an
  // HMAC over the body (Telegram cannot sign). So it gets its own random path
  // segment, which is what the webhook URL is built from.
  const config: Record<string, string> = { source, signingSecret: secret };
  if (input.type === 'telegram') config.webhookSecret = generateChannelSecret();
  const [row] = await db(env, orgId)`
    insert into channels (org_id, type, label, config, secret_hash, enabled)
    values (${orgId}, ${input.type}, ${input.label ?? null}, ${JSON.stringify(config)}::jsonb,
            ${await sha256Hex(secret)}, true)
    returning id, type, label, config, enabled, created_at, last_used_at`;
  return toChannel(row!, true);
}

export async function deleteChannel(env: Env, orgId: string, id: string): Promise<boolean> {
  const rows = await db(env, orgId)`
    delete from channels where id = ${id} and org_id = ${orgId} returning id`;
  return rows.length > 0;
}

async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

/**
 * Resolve an inbound webhook's `source` to its channel. The lookup is by
 * config->>'source' across all orgs, because the caller is unauthenticated and
 * only knows the source slug.
 */
export async function findChannelBySource(env: Env, source: string): Promise<Row | null> {
  const rows = await adminDb(env)`
    select id, org_id, type, label, config, enabled, last_used_at
    from channels where config->>'source' = ${source} and enabled = true limit 1`;
  return rows[0] ?? null;
}

/**
 * Resolve a Telegram webhook by its path secret. Like `findChannelBySource`,
 * the caller is unauthenticated, so the lookup runs across all orgs and the
 * secret is the only thing that maps the request to an org.
 */
export async function findChannelByWebhookSecret(env: Env, secret: string): Promise<Row | null> {
  const rows = await adminDb(env)`
    select id, org_id, type, label, config, enabled, last_used_at
    from channels
    where type = 'telegram' and config->>'webhookSecret' = ${secret} and enabled = true limit 1`;
  return rows[0] ?? null;
}

/**
 * Record a delivery for idempotency. Returns false when the same dedupe key was
 * already seen, so a retried webhook does not create a second document.
 */
export async function claimDelivery(
  env: Env,
  orgId: string,
  channelId: string,
  dedupeKey: string,
): Promise<string | null> {
  const rows = await db(env, orgId)`
    insert into channel_deliveries (channel_id, dedupe_key, status)
    values (${channelId}, ${dedupeKey}, 'pending')
    on conflict (channel_id, dedupe_key) do nothing
    returning id`;
  return (rows[0]?.id as string) ?? null;
}

export async function completeDelivery(
  env: Env,
  orgId: string,
  deliveryId: string,
  status: 'sent' | 'failed',
  detail: string,
  documentId?: string | null,
): Promise<void> {
  await db(env, orgId)`
    update channel_deliveries
    set status = ${status}, detail = ${detail}, document_id = ${documentId ?? null}
    where id = ${deliveryId}`;
}

export async function touchChannel(env: Env, orgId: string, channelId: string): Promise<void> {
  await db(env, orgId)`update channels set last_used_at = now() where id = ${channelId}`;
}

export async function sha256(value: string): Promise<string> {
  return sha256Hex(value);
}
