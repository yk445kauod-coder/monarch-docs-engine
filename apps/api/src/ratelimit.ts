/**
 * Best-effort rate limiting for the endpoints worth brute-forcing.
 *
 * A Worker isolate has no shared state, so this counter lives in memory and is
 * therefore per-isolate, not global: two isolates can each allow the full quota.
 * That is a deliberate trade-off — it costs nothing, needs no extra service, and
 * still turns a scripted password-guessing run from thousands of attempts a
 * second into a handful. Anything stronger needs Durable Objects or a KV/Redis
 * counter, which is a real cost to take on only if abuse shows up.
 */

interface Window {
  count: number;
  resetAt: number;
}

const windows = new Map<string, Window>();
const MAX_KEYS = 5000;

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Count one hit against `key` and report whether it is still inside `limit`
 * per `windowMs`. Expired buckets are swept lazily so the map cannot grow
 * without bound on a long-lived isolate.
 */
export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const existing = windows.get(key);

  if (!existing || existing.resetAt <= now) {
    if (windows.size >= MAX_KEYS) sweep(now);
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, retryAfterSeconds: 0 };
  }

  existing.count += 1;
  if (existing.count > limit) {
    return {
      ok: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  return { ok: true, remaining: limit - existing.count, retryAfterSeconds: 0 };
}

function sweep(now: number): void {
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key);
  }
}

/** The caller's IP, as far as Cloudflare can tell. */
export function clientIp(headers: Headers): string {
  return headers.get('cf-connecting-ip') ?? headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
}
