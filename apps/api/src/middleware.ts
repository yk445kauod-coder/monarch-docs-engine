/**
 * Session auth middleware.
 *
 * Extracted from index.ts so the admin router can mount the same check without
 * importing the whole app (which would be a cycle). It pins `userId` and
 * `orgId` on the context; every downstream query filters by `orgId`.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { adminDb, type Env } from './db.js';
import { sha256Hex } from './auth.js';

export type AppEnv = { Bindings: Env; Variables: { userId: string; orgId: string } };
export type Ctx = Context<AppEnv>;

function bearer(header: string | undefined): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  return header.slice(7);
}

export const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearer(c.req.header('Authorization'));
  if (!token) return c.json({ error: 'unauthorized' }, 401);
  const rows = await adminDb(c.env)`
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
};
