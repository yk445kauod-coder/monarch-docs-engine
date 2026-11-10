import { db, type Env } from './db.js';

export interface StoredBlob {
  data: Uint8Array;
  contentType: string;
}

export interface BlobStore {
  readonly kind: 'r2' | 'postgres';
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredBlob | null>;
  delete(key: string): Promise<void>;
}

function r2Store(bucket: R2Bucket): BlobStore {
  return {
    kind: 'r2',
    async put(key, data, contentType) {
      await bucket.put(key, data, { httpMetadata: { contentType } });
    },
    async get(key) {
      const obj = await bucket.get(key);
      if (!obj) return null;
      return {
        data: new Uint8Array(await obj.arrayBuffer()),
        contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
      };
    },
    async delete(key) {
      await bucket.delete(key);
    },
  };
}

/**
 * Postgres-backed fallback. R2 is not enabled on every Cloudflare account, and
 * the product must still store rendered files there.
 */
function postgresStore(env: Env, orgId: string): BlobStore {
  return {
    kind: 'postgres',
    async put(key, data, contentType) {
      await db(env, orgId)`
        insert into document_blobs (key, content_type, bytes)
        values (${key}, ${contentType}, ${data})
        on conflict (key) do update set content_type = excluded.content_type, bytes = excluded.bytes`;
    },
    async get(key) {
      const rows = await db(env, orgId)`
        select content_type, bytes from document_blobs where key = ${key} limit 1`;
      const row = rows[0];
      if (!row) return null;
      return {
        data: toBytes(row.bytes),
        contentType: row.content_type as string,
      };
    },
    async delete(key) {
      await db(env, orgId)`delete from document_blobs where key = ${key}`;
    },
  };
}

/** Neon returns bytea as a hex string in some drivers, a Buffer in others. */
function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    const hex = value.startsWith('\\x') ? value.slice(2) : value;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  if (Array.isArray(value)) return new Uint8Array(value as number[]);
  throw new Error('Unsupported bytea representation');
}

export function blobStore(env: Env, orgId: string): BlobStore {
  return env.R2 ? r2Store(env.R2) : postgresStore(env, orgId);
}
