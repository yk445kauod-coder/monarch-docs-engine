/**
 * Notifications and push delivery.
 *
 * The `notifications` row is the source of truth — a notification is visible in
 * the app whether or not a push ever leaves the building. Push is best-effort on
 * top: a missing FCM key, an unregistered device, or an FCM outage must never
 * fail the action that produced the notification.
 *
 * FCM HTTP v1 needs a service-account OAuth token, which is out of scope here.
 * The transport is therefore pluggable: `FcmSender` is called when configured,
 * and `recordNotification` still writes the row when it is not.
 */
import { db, type Env, type Row } from './db.js';

export type NotificationKind =
  | 'payment_approved'
  | 'payment_rejected'
  | 'plan_activated'
  | 'plan_expiring'
  | 'document_sent'
  | 'system';

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, string>;
}

/** Sends one push message to one device token. Returns true when accepted. */
export type FcmSender = (token: string, message: PushMessage) => Promise<boolean>;

export interface NotifyInput {
  orgId: string;
  userId?: string | null;
  kind: NotificationKind;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
  /** Skip push even when devices are registered. */
  silent?: boolean;
}

export function toNotification(row: Row): Notification {
  return {
    id: row.id as string,
    kind: row.kind as string,
    title: row.title as string,
    body: (row.body as string) ?? null,
    data: (row.data ?? {}) as Record<string, unknown>,
    readAt: row.read_at ? String(row.read_at) : null,
    createdAt: String(row.created_at),
  };
}

/**
 * The push transport. `FCM_SERVER_KEY` (legacy HTTP API) is the simplest thing
 * that works without a service account, so it is used when present; otherwise
 * there is no push and the in-app feed carries the message alone.
 */
export function fcmSender(env: Env): FcmSender | null {
  const key = env.FCM_SERVER_KEY;
  if (!key) return null;
  return async (token, message) => {
    try {
      const res = await fetch('https://fcm.googleapis.com/fcm/send', {
        method: 'POST',
        headers: {
          Authorization: `key=${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: token,
          notification: { title: message.title, body: message.body },
          data: message.data ?? {},
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  };
}

/** Write the notification row. Always succeeds unless the DB itself fails. */
export async function recordNotification(env: Env, input: NotifyInput): Promise<Notification> {
  const [row] = await db(env, input.orgId)`
    insert into notifications (org_id, user_id, kind, title, body, data)
    values (${input.orgId}, ${input.userId ?? null}, ${input.kind}, ${input.title},
            ${input.body ?? null}, ${JSON.stringify(input.data ?? {})}::jsonb)
    returning id, kind, title, body, data, read_at, created_at`;
  return toNotification(row!);
}

/**
 * Write a notification and, when push is configured, fan it out to the org's
 * registered devices. Returns the notification regardless of push outcome.
 */
export async function notify(env: Env, input: NotifyInput): Promise<Notification> {
  const notification = await recordNotification(env, input);
  if (input.silent) return notification;

  const sender = fcmSender(env);
  if (!sender) return notification;

  const sql = db(env, input.orgId);
  const tokens = input.userId
    ? await sql`select token from device_tokens where org_id = ${input.orgId} and user_id = ${input.userId}`
    : await sql`select token from device_tokens where org_id = ${input.orgId}`;

  const message: PushMessage = {
    title: input.title,
    body: input.body ?? '',
    data: Object.fromEntries(
      Object.entries({ kind: input.kind, notificationId: notification.id, ...(input.data ?? {}) }).map(
        ([k, v]) => [k, String(v)],
      ),
    ),
  };
  // Best-effort: a failing device must not fail the caller.
  await Promise.allSettled(tokens.map((t) => sender(t.token as string, message)));
  return notification;
}

export async function listNotifications(env: Env, orgId: string, limit = 50): Promise<Notification[]> {
  const rows = await db(env, orgId)`
    select id, kind, title, body, data, read_at, created_at
    from notifications where org_id = ${orgId}
    order by created_at desc limit ${limit}`;
  return rows.map(toNotification);
}

export async function markNotificationsRead(env: Env, orgId: string, ids?: string[]): Promise<number> {
  const sql = db(env, orgId);
  if (ids && ids.length > 0) {
    const rows = await sql`
      update notifications set read_at = now()
      where org_id = ${orgId} and read_at is null and id = any(${ids}::uuid[])
      returning id`;
    return rows.length;
  }
  const rows = await sql`
    update notifications set read_at = now()
    where org_id = ${orgId} and read_at is null returning id`;
  return rows.length;
}

export async function unreadCount(env: Env, orgId: string): Promise<number> {
  const rows = await db(env, orgId)`
    select count(*)::int as count from notifications where org_id = ${orgId} and read_at is null`;
  return Number(rows[0]?.count ?? 0);
}

export async function registerDevice(
  env: Env,
  orgId: string,
  userId: string,
  input: { token: string; platform?: string; label?: string },
): Promise<void> {
  await db(env, orgId)`
    insert into device_tokens (org_id, user_id, token, platform, label)
    values (${orgId}, ${userId}, ${input.token}, ${input.platform ?? 'web'}, ${input.label ?? null})
    on conflict (token) do update set
      org_id = excluded.org_id, user_id = excluded.user_id,
      platform = excluded.platform, label = excluded.label, last_seen_at = now()`;
}

export async function removeDevice(env: Env, orgId: string, token: string): Promise<boolean> {
  const rows = await db(env, orgId)`
    delete from device_tokens where token = ${token} and org_id = ${orgId} returning id`;
  return rows.length > 0;
}
