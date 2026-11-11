import { neon } from '@neondatabase/serverless';

export interface Env {
  NEON_DATABASE_URL: string;
  SESSION_SECRET: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  /** Override the Gemini model for both extraction and the agent. */
  GEMINI_MODEL?: string;
  /** Override the Groq model for both extraction and the agent. */
  GROQ_MODEL?: string;
  /** Override the Workers AI model (extraction and the agent) when the binding is present. */
  WORKERS_AI_MODEL?: string;
  /**
   * Cloudflare Workers AI binding. Needs no API key and bills the account's free
   * daily neuron allowance, so it is the zero-cost primary when present.
   */
  AI?: Ai;
  /**
   * Telegram Bot API token. One bot serves every org; the channel row decides
   * which org a chat belongs to. Absent means Telegram channels are inert.
   */
  TELEGRAM_BOT_TOKEN?: string;
  ENVIRONMENT: string;
  DEFAULT_TAX_RATE: string;
  /**
   * While true, every new sign-up is placed on Pro instead of Free. Used
   * pre-launch so the whole system can be tested without hand-editing the
   * database. Set to "false" at launch — no code change needed.
   */
  TESTING_ALL_PRO?: string;
  APP_ORIGIN?: string;
  /** Legacy FCM server key. When absent, push is skipped and only the in-app feed is written. */
  FCM_SERVER_KEY?: string;
  R2?: R2Bucket;
  /** One Durable Object per crawl job. */
  SCOUT?: DurableObjectNamespace;
  /** Cloudflare Browser Rendering binding; absent on plans or setups without it. */
  BROWSER?: Fetcher;
}

export type Row = Record<string, any>;

/** Tagged-template SQL that resolves to an array of rows. */
export type Sql = <T extends Row = Row>(
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<T[]>;

/**
 * The role every tenant query runs as. Deliberately NOT the database owner and
 * NOBYPASSRLS, so row-level security applies to it. The owner role (which
 * bypasses RLS) is only reachable through `adminDb`.
 */
const TENANT_ROLE = 'monarch_app';

/**
 * Platform-level access: runs as the owner, so RLS does not apply.
 *
 * Only for paths that legitimately cannot know a tenant yet or must span
 * tenants — session/auth lookups, registration, inbound webhooks, the platform
 * admin console, and plan/redeem-code catalogues. Anything serving a signed-in
 * org must use `db(env, orgId)` instead.
 */
export function adminDb(env: Env): Sql {
  return neon(env.NEON_DATABASE_URL) as unknown as Sql;
}

/**
 * Tenant-scoped SQL. Each statement runs inside one transaction that first
 * drops to the RLS-subject role and pins `app.org_id`; the table policies then
 * expose only this org's rows.
 *
 * `orgId` is required on purpose: it makes the compiler list every call site
 * that still needs converting. Passing `''` fails closed (the policies match
 * nothing), so an empty value can never widen access.
 */
export function db(env: Env, orgId: string): Sql {
  const raw = neon(env.NEON_DATABASE_URL);
  const scoped = <T extends Row = Row>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> =>
    raw
      .transaction([
        raw`set local role monarch_app`,
        raw`select set_config('app.org_id', ${orgId}, true)`,
        raw(strings, ...values) as never,
      ])
      .then((results) => results[2] as T[]);
  return scoped as unknown as Sql;
}
