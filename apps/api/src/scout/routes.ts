/**
 * The scout HTTP surface.
 *
 * Four routes, all tenant-scoped: start a crawl, poll it, read the finished
 * model, and promote discovered prices into a real price list. Starting a
 * crawl is quota-gated up front, so a free org cannot begin a job the month
 * cannot pay for.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import {
  DEFAULT_BUDGET,
  assembleSite,
  canonicalizeUrl,
  isPrivateAddress,
  profileFromModel,
  type Entity,
  type Relation,
} from '@monarch/engine';
import { db, type Env } from '../db.js';
import { authMiddleware, type AppEnv } from '../middleware.js';
import { consumeScoutPages, loadOrgPlan } from '../quota.js';
import { importPricesToStaging, loadModel, insertJob, jobExists, type StagedPrice } from './store.js';

export const scoutRoutes = new Hono<AppEnv>();

// Scoped to the scout paths: mounted at `/`, so a bare `*` would guard the
// whole app.
scoutRoutes.use('/scout/*', authMiddleware);

const MAX_SEEDS = 5;

/**
 * Canonicalise, de-duplicate, and screen the seed URLs. Private addresses are
 * refused here, before a job row exists — the guard is a property of the input,
 * not of each later fetch.
 */
export function parseSeedUrls(input: string[]): string[] {
  const out: string[] = [];
  for (const raw of input.slice(0, MAX_SEEDS)) {
    const url = canonicalizeUrl(String(raw ?? '').trim());
    if (!url) continue;
    try {
      if (isPrivateAddress(new URL(url).hostname)) continue;
    } catch {
      continue;
    }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

const crawlInput = z.object({
  urls: z.array(z.string()).min(1),
  maxPages: z.number().int().positive().max(500).optional(),
  maxDepth: z.number().int().min(0).max(5).optional(),
});

/** Start a crawl. Returns the job id to poll. */
scoutRoutes.post('/scout/crawl', async (c) => {
  const body = crawlInput.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);

  const orgId = c.get('orgId');
  const seeds = parseSeedUrls(body.data.urls);
  if (seeds.length === 0) return c.json({ error: 'no_valid_urls' }, 400);

  const budget = {
    ...DEFAULT_BUDGET,
    ...(body.data.maxPages ? { maxPages: body.data.maxPages } : {}),
    ...(body.data.maxDepth !== undefined ? { maxDepth: body.data.maxDepth } : {}),
  };

  const plan = await loadOrgPlan(c.env, orgId);
  const decision = await consumeScoutPages(c.env, orgId, plan?.scoutPagesPerMonth ?? null, budget.maxPages);
  if (!decision.allowed) {
    return c.json({ error: 'quota_exceeded', used: decision.used, limit: decision.limit }, 403);
  }

  const sql = db(c.env, orgId);
  const { id } = await insertJob(sql, orgId, seeds, budget);

  // Hand the job to its Durable Object. When the binding is absent (local dev,
  // tests) the job row is still the source of truth and stays queued.
  const namespace = c.env.SCOUT;
  if (namespace) {
    const stub = namespace.get(namespace.idFromName(id));
    await stub.fetch('https://scout/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId, jobId: id, seedUrls: seeds, budget }),
    });
  }

  return c.json({ jobId: id, seedUrls: seeds, budget }, 201);
});

/** Poll a job's progress. */
scoutRoutes.get('/scout/jobs/:id', async (c) => {
  const orgId = c.get('orgId');
  const rows = await db(c.env, orgId)`
    select id, status, seed_urls, pages_done, pages_ai, error, started_at, finished_at
    from scout_jobs where id = ${c.req.param('id')} and org_id = ${orgId} limit 1`;
  if (!rows[0]) return c.json({ error: 'not_found' }, 404);
  return c.json({ job: rows[0] });
});

/** The finished site model, citations included. */
scoutRoutes.get('/scout/model/:id', async (c) => {
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
  const model = await loadModel(sql, c.req.param('id'));
  if (!model) return c.json({ error: 'not_found' }, 404);
  return c.json({ model: assembleSite(model.seedUrls, model.pages, model.entities, model.relations, model.notes) });
});

/** The brand/setup hints derived from a finished crawl, for preview. */
scoutRoutes.get('/scout/profile/:id', async (c) => {
  const orgId = c.get('orgId');
  const model = await loadModel(db(c.env, orgId), c.req.param('id'));
  if (!model) return c.json({ error: 'not_found' }, 404);
  return c.json({ profile: profileFromModel({ entities: model.entities }) });
});

/** Brand names that are a placeholder rather than a real choice. */
const PLACEHOLDER_BRAND_NAMES = new Set(['', 'Monarch', 'شركتي']);

/**
 * Apply a crawl's profile to the org's default brand. Fills gaps only: a name,
 * website, or address a human set is never overwritten, and a placeholder name
 * is replaced rather than kept.
 */
scoutRoutes.post('/scout/apply', async (c) => {
  const body = z.object({ jobId: z.string().uuid() }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
  const model = await loadModel(sql, body.data.jobId);
  if (!model) return c.json({ error: 'job_not_found' }, 404);

  const profile = profileFromModel({ entities: model.entities });
  const [existing] = await sql`
    select id, name, website, address from brands
    where org_id = ${orgId} order by is_default desc, created_at desc limit 1`;

  const website = model.seedUrls[0] ?? null;
  const name = PLACEHOLDER_BRAND_NAMES.has((existing?.name as string) ?? '')
    ? (profile.brandName ?? null)
    : null;

  if (!existing) {
    const [created] = await sql`
      insert into brands (org_id, name, website, address, source, fetched_at, is_default)
      values (${orgId}, ${profile.brandName ?? 'Monarch'}, ${website}, ${profile.location ?? null},
              'website', now(), true)
      returning id, name, website, address, source`;
    return c.json({ applied: created, profile }, 201);
  }

  // Mark the kit as website-sourced only when this call actually filled a gap;
  // otherwise a hand-typed kit would be relabelled without being touched.
  const changed =
    (name !== null && name !== existing.name) ||
    (!existing.website && Boolean(website)) ||
    (!existing.address && Boolean(profile.location));

  const [updated] = await sql`
    update brands set
      name = coalesce(${name}, name),
      website = coalesce(website, ${website}),
      address = coalesce(address, ${profile.location ?? null}),
      source = case when ${changed} then 'website' else source end,
      fetched_at = case when ${changed} then now() else fetched_at end,
      updated_at = now()
    where id = ${existing.id} and org_id = ${orgId}
    returning id, name, website, address, source`;
  return c.json({ applied: updated, profile });
});

export const importInput = z.object({
  jobId: z.string().uuid(),
  items: z
    .array(
      z.object({
        description: z.string().min(1),
        uom: z.string().default('وحدة'),
        unitPrice: z.number().positive(),
        currency: z.string().min(3),
        sourceUrl: z.string(),
      }),
    )
    .min(1),
});

/** Promote discovered prices into the inactive staging list. */
scoutRoutes.post('/scout/import', async (c) => {
  const body = importInput.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
  // Provenance is a foreign key to a job the caller must own; RLS scopes the
  // lookup, so another tenant's job reads as missing.
  if (!(await jobExists(sql, body.data.jobId))) return c.json({ error: 'job_not_found' }, 404);
  const result = await importPricesToStaging(sql, orgId, body.data.jobId, body.data.items as StagedPrice[]);
  return c.json(result, 201);
});

export type { Entity, Relation, Env };
