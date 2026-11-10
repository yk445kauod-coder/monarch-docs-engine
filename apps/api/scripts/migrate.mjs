/**
 * Migration runner.
 *
 * There is no `psql` in this environment and `neon()`'s tagged template has no
 * `unsafe` escape hatch, so migrations are applied over the WebSocket driver's
 * simple-query path: `client.query(text)` with no parameters sends the whole
 * file as one simple query, which Postgres runs as a single implicit
 * transaction. A file either applies completely or not at all.
 *
 * Usage (from `apps/api/`, with NEON_DATABASE_URL in the environment):
 *   node scripts/migrate.mjs 0010_row_level_security.sql [more.sql ...]
 *   node scripts/migrate.mjs --all          # every file in migrations/, in order
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, neonConfig } from '@neondatabase/serverless';
import ws from 'ws';

neonConfig.webSocketConstructor = ws;

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, '../../../migrations');

const url = process.env.NEON_DATABASE_URL;
if (!url) {
  console.error('NEON_DATABASE_URL is not set');
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('usage: node scripts/migrate.mjs <file.sql>... | --all');
  process.exit(1);
}

const files =
  args[0] === '--all'
    ? (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()
    : args;

const pool = new Pool({ connectionString: url });
const target = new URL(url).hostname;

try {
  const { rows } = await pool.query('select current_user as u, current_database() as d');
  console.log(`target: ${target} (db=${rows[0].d}, user=${rows[0].u})`);

  for (const file of files) {
    const sql = await readFile(path.join(migrationsDir, file), 'utf8');
    await pool.query(sql);
    console.log(`applied: ${file}`);
  }
  console.log('done');
} catch (error) {
  console.error('FAILED:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
