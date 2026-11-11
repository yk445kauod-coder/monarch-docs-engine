/**
 * Migration runner.
 *
 * There is no `psql` in this environment and `neon()`'s tagged template has no
 * `unsafe` escape hatch, so migrations are applied over the WebSocket driver's
 * simple-query path: `client.query(text)` with no parameters sends the whole
 * file as one simple query, which Postgres runs as a single implicit
 * transaction. A file either applies completely or not at all.
 *
 * Applied files are recorded in `schema_migrations`, so `--all` is safe to run
 * repeatedly: a file already in the ledger is skipped. The SQL files themselves
 * use bare `CREATE TABLE`, so without the ledger a second run would abort on
 * "relation already exists".
 *
 * Databases that predate the ledger are baselined on first run: if the schema
 * exists (the `orgs` table is present) but the ledger is empty, every file is
 * recorded as applied without being executed. Pass `--force` to re-run files
 * that are already recorded.
 *
 * Usage (from `apps/api/`, with NEON_DATABASE_URL in the environment):
 *   node scripts/migrate.mjs 0010_row_level_security.sql [more.sql ...]
 *   node scripts/migrate.mjs --all          # every file in migrations/, in order
 *   node scripts/migrate.mjs --all --force  # re-apply every file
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
const force = args.includes('--force');
const files = args.filter((a) => !a.startsWith('--'));

if (files.length === 0 && !args.includes('--all')) {
  console.error('usage: node scripts/migrate.mjs <file.sql>... | --all [--force]');
  process.exit(1);
}

const ordered =
  args.includes('--all')
    ? (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()
    : files;

const pool = new Pool({ connectionString: url });
const target = new URL(url).hostname;

try {
  const { rows } = await pool.query('select current_user as u, current_database() as d');
  console.log(`target: ${target} (db=${rows[0].d}, user=${rows[0].u})`);

  await pool.query(
    `create table if not exists schema_migrations (
       filename text primary key,
       applied_at timestamptz not null default now()
     )`,
  );

  const { rows: done } = await pool.query('select filename from schema_migrations');
  const applied = new Set(done.map((r) => r.filename));

  // A database created before this ledger existed already has the schema. Mark
  // the files as applied instead of trying to run them again.
  if (applied.size === 0 && ordered.length > 0) {
    const { rows: schema } = await pool.query("select to_regclass('public.orgs') as t");
    if (schema[0].t && !force) {
      console.log(`baselining ${ordered.length} migration(s) already present in the schema`);
      for (const file of ordered) {
        await pool.query('insert into schema_migrations (filename) values ($1) on conflict do nothing', [file]);
      }
      console.log('done (baselined)');
      await pool.end();
      process.exit(0);
    }
  }

  let skipped = 0;
  for (const file of ordered) {
    if (applied.has(file) && !force) {
      skipped += 1;
      continue;
    }
    const sql = await readFile(path.join(migrationsDir, file), 'utf8');
    await pool.query(sql);
    await pool.query('insert into schema_migrations (filename) values ($1) on conflict do nothing', [file]);
    console.log(`applied: ${file}`);
  }
  console.log(`done${skipped ? ` (${skipped} already applied, skipped)` : ''}`);
} catch (error) {
  console.error('FAILED:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

