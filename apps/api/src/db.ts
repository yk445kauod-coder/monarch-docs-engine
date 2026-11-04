import { neon } from '@neondatabase/serverless';

export interface Env {
  NEON_DATABASE_URL: string;
  SESSION_SECRET: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  ENVIRONMENT: string;
  DEFAULT_TAX_RATE: string;
  APP_ORIGIN?: string;
  R2?: R2Bucket;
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
