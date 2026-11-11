import type { Context } from 'hono';

/**
 * Map a thrown error to an HTTP response.
 *
 * The case this exists for: a malformed `:id` reaches Postgres, which rejects
 * the literal with SQLSTATE `22P02` (`invalid_text_representation`). Without a
 * handler that surfaces as a bare 500, but a bad id is the caller's mistake, so
 * it answers 400. Every other exception becomes a generic 500 so an internal
 * message is never echoed back to the client.
 */
export function errorResponse(error: unknown): { status: 400 | 500; body: { error: string } } {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (code === '22P02') return { status: 400, body: { error: 'invalid_id' } };
  return { status: 500, body: { error: 'internal_error' } };
}

/** Hono `onError` handler. Logs 5xx (visible in `wrangler tail`), never 4xx. */
export function onErrorHandler(error: unknown, c: Context): Response {
  const { status, body } = errorResponse(error);
  if (status >= 500) console.error('unhandled_error', error);
  return c.json(body, status);
}
