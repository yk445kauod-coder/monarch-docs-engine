/**
 * Support inbox — the in-platform way to reach the team.
 *
 * WhatsApp and email leave the product and are untracked. This inbox stays
 * inside Monarch: a customer opens a thread, the owner console sees it and
 * replies, and the reply lands as a notification plus a push. That makes it the
 * one contact channel the product can actually guarantee a response on.
 */
import { buildContactLinks, type ContactLink } from '@monarch/engine';
import { adminDb, db, type Env, type Row } from './db.js';
import { notify } from './notifications.js';

export type SupportTopic = 'general' | 'billing' | 'plan' | 'technical' | 'other';

export interface SupportThread {
  id: string;
  subject: string;
  topic: string;
  status: string;
  orgId: string;
  orgName?: string;
  messageCount?: number;
  lastMessageAt: string;
  createdAt: string;
}

export interface SupportMessage {
  id: string;
  threadId: string;
  body: string;
  authorKind: 'customer' | 'team';
  authorName: string | null;
  createdAt: string;
}

export interface ContactChannels {
  links: ContactLink[];
  email: string;
  whatsapp: string;
  phone: string;
  hours: string;
  supportEmail: string;
}

export function toThread(row: Row): SupportThread {
  return {
    id: row.id as string,
    subject: row.subject as string,
    topic: row.topic as string,
    status: row.status as string,
    orgId: row.org_id as string,
    orgName: (row.org_name as string) ?? undefined,
    messageCount: row.message_count == null ? undefined : Number(row.message_count),
    lastMessageAt: String(row.last_message_at),
    createdAt: String(row.created_at),
  };
}

export function toMessage(row: Row): SupportMessage {
  return {
    id: row.id as string,
    threadId: row.thread_id as string,
    body: row.body as string,
    authorKind: row.author_kind as 'customer' | 'team',
    authorName: (row.author_name as string) ?? null,
    createdAt: String(row.created_at),
  };
}

/** The contact methods the pricing and billing surfaces advertise. */
export async function contactChannels(
  env: Env,
  settings: Record<string, string>,
): Promise<ContactChannels> {
  const whatsapp = settings.contact_whatsapp ?? '';
  const email = settings.support_email ?? '';
  const phone = settings.contact_phone ?? whatsapp;
  return {
    links: buildContactLinks({ whatsapp, email, phone, message: 'استفسار بخصوص Monarch' }),
    email,
    whatsapp,
    phone,
    hours: settings.support_hours ?? '',
    supportEmail: email,
  };
}

export async function createThread(
  env: Env,
  orgId: string,
  userId: string,
  input: { subject: string; topic?: SupportTopic; body: string },
): Promise<{ thread: SupportThread; message: SupportMessage }> {
  const sql = db(env, orgId);
  const [threadRow] = await sql`
    insert into support_threads (org_id, created_by, subject, topic)
    values (${orgId}, ${userId}, ${input.subject}, ${input.topic ?? 'general'})
    returning id, org_id, subject, topic, status, last_message_at, created_at`;
  const [messageRow] = await sql`
    insert into support_messages (thread_id, author_id, author_kind, body)
    values (${threadRow!.id}, ${userId}, 'customer', ${input.body})
    returning id, thread_id, body, author_kind, created_at`;
  return { thread: toThread(threadRow!), message: toMessage(messageRow!) };
}

export async function listThreads(env: Env, orgId: string): Promise<SupportThread[]> {
  const rows = await db(env, orgId)`
    select t.id, t.org_id, t.subject, t.topic, t.status, t.last_message_at, t.created_at,
           (select count(*)::int from support_messages m where m.thread_id = t.id) as message_count
    from support_threads t where t.org_id = ${orgId}
    order by t.last_message_at desc limit 100`;
  return rows.map(toThread);
}

/** Owner-side listing: every thread across the platform, newest first. */
export async function listAllThreads(
  env: Env,
  opts: { status?: string; limit?: number } = {},
): Promise<SupportThread[]> {
  const status = opts.status ?? 'open';
  const limit = opts.limit ?? 100;
  const rows = await adminDb(env)`
    select t.id, t.org_id, t.subject, t.topic, t.status, t.last_message_at, t.created_at,
           o.name as org_name,
           (select count(*)::int from support_messages m where m.thread_id = t.id) as message_count
    from support_threads t join orgs o on o.id = t.org_id
    where (${status === ''} or t.status = ${status})
    order by t.last_message_at desc limit ${limit}`;
  return rows.map(toThread);
}

export async function getThread(
  env: Env,
  threadId: string,
  orgId?: string,
): Promise<{ thread: SupportThread; messages: SupportMessage[] } | null> {
  const sql = orgId ? db(env, orgId) : adminDb(env);
  const rows = orgId
    ? await sql`
        select t.id, t.org_id, t.subject, t.topic, t.status, t.last_message_at, t.created_at
        from support_threads t where t.id = ${threadId} and t.org_id = ${orgId}`
    : await sql`
        select t.id, t.org_id, t.subject, t.topic, t.status, t.last_message_at, t.created_at,
               o.name as org_name
        from support_threads t join orgs o on o.id = t.org_id where t.id = ${threadId}`;
  const threadRow = rows[0];
  if (!threadRow) return null;

  const messages = await sql`
    select m.id, m.thread_id, m.body, m.author_kind, m.created_at,
           u.email as author_name
    from support_messages m left join users u on u.id = m.author_id
    where m.thread_id = ${threadId} order by m.created_at asc`;
  return { thread: toThread(threadRow), messages: messages.map(toMessage) };
}

/**
 * Append a reply. A team reply notifies the org that opened the thread, so the
 * customer hears back inside the product instead of having to poll.
 */
export async function replyToThread(
  env: Env,
  threadId: string,
  input: { body: string; authorKind: 'customer' | 'team'; authorId: string },
  orgId?: string,
): Promise<SupportMessage | null> {
  // Tenant replies are scoped to the caller's org; the platform team replies
  // across orgs and passes no orgId.
  const sql = orgId ? db(env, orgId) : adminDb(env);
  const threads = await sql`select id, org_id, subject, created_by from support_threads where id = ${threadId}`;
  const thread = threads[0];
  if (!thread) return null;

  const [messageRow] = await sql`
    insert into support_messages (thread_id, author_id, author_kind, body)
    values (${threadId}, ${input.authorId}, ${input.authorKind}, ${input.body})
    returning id, thread_id, body, author_kind, created_at`;

  await sql`
    update support_threads
    set last_message_at = now(), status = case when ${input.authorKind} = 'team' then 'open' else status end
    where id = ${threadId}`;

  if (input.authorKind === 'team') {
    await notify(env, {
      orgId: thread.org_id as string,
      userId: (thread.created_by as string) ?? null,
      kind: 'system',
      title: `ردّ الفريق: ${thread.subject}`,
      body: input.body.slice(0, 200),
      data: { threadId, support: true },
    });
  }
  return toMessage(messageRow!);
}

export async function setThreadStatus(env: Env, threadId: string, status: 'open' | 'closed'): Promise<boolean> {
  const rows = await adminDb(env)`
    update support_threads set status = ${status} where id = ${threadId} returning id`;
  return rows.length > 0;
}
