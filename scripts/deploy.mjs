/**
 * One-shot deploy: migrations → API Worker → web build → Cloudflare Pages.
 *
 * These used to be four commands run by hand, in the right order, from the
 * right directory. Two of them are easy to forget (migrate, rebuild the web
 * bundle with VITE_API_URL) and forgetting either ships a broken release:
 * a migration without its Worker, or a bundle that calls the API on its own
 * origin. Each step runs as a child process, so a failure stops the chain.
 *
 * Usage:
 *   npm run deploy                    # everything
 *   npm run deploy -- --skip-migrate  # schema already applied
 *   npm run deploy -- --only web      # just rebuild + publish the web app
 *
 * Reads NEON_DATABASE_URL from the repo-root `.dev.vars` (the file `wrangler
 * deploy` reads too). An already-exported env var wins.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_URL = process.env.MONARCH_API_URL ?? 'https://monarch-api.yk445kauod.workers.dev';
const PAGES_PROJECT = process.env.MONARCH_PAGES_PROJECT ?? 'monarchapp';

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const onlyArg = argv.indexOf('--only');
const only = onlyArg === -1 ? null : argv[onlyArg + 1];

/** Parse a `.dev.vars` file into KEY=value pairs, stripping surrounding quotes. */
function loadDevVars(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const devVars = loadDevVars(path.join(root, '.dev.vars'));
const env = { ...devVars, ...process.env };

function run(label, cmd, args, opts = {}) {
  console.log(`\n▶ ${label}`);
  execFileSync(cmd, args, { stdio: 'inherit', cwd: root, env, ...opts });
}

const steps = only ? [only] : ['migrate', 'api', 'web'];

if (steps.includes('migrate') && !has('--skip-migrate')) {
  if (!env.NEON_DATABASE_URL) {
    console.error('\n✖ NEON_DATABASE_URL is not set (checked the environment and ./.dev.vars).');
    console.error('  Migrations cannot run; re-run with --skip-migrate if the schema is already applied.');
    process.exit(1);
  }
  // An exported NEON_DATABASE_URL wins over .dev.vars, so a stale value in the
  // shell silently retargets the migration. Print the host so it is visible.
  let host = env.NEON_DATABASE_URL;
  try {
    host = new URL(env.NEON_DATABASE_URL).hostname;
  } catch {
    /* not a URL — print it as-is */
  }
  console.log(`\n▶ Apply migrations → ${host}`);
  run('Apply migrations', 'node', ['scripts/migrate.mjs', '--all'], { cwd: path.join(root, 'apps/api') });
}

if (steps.includes('api')) {
  run('Deploy API Worker', 'npx', ['wrangler', 'deploy'], { cwd: path.join(root, 'apps/api') });
}

if (steps.includes('web')) {
  run('Build web bundle', 'npm', ['run', 'build', '-w', '@monarch/web'], {
    env: { ...env, VITE_API_URL: API_URL },
  });
  run('Publish to Pages', 'npx', [
    'wrangler', 'pages', 'deploy', 'apps/web/dist',
    '--project-name', PAGES_PROJECT,
    '--branch', 'main',
    '--commit-dirty=true',
  ]);
}

console.log('\n✓ Deploy complete.');
