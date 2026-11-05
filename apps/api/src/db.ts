import { neon } from '@neondatabase/serverless';

export interface Env {
  NEON_DATABASE_URL: string;
  SESSION_SECRET: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  ENVIRONMENT: string;
  DEFAULT_TAX_RATE: string;
  APP_ORIGIN?: string;
  /** Legacy FCM server key. When absent, push is skipped and only the in-app feed is written. */
  FCM_SERVER_KEY?: string;
  R2?: R2Bucket;
  /** Static assets binding for the web app (wrangler `assets`). */
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
}

export type Row = Record<string, any>;

/** Tagged-template SQL that resolves to an array of rows. */
export type Sql = <T extends Row = Row>(
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<T[]>;

export function db(env: Env): Sql {
  return neon(env.NEON_DATABASE_URL) as unknown as Sql;
}
