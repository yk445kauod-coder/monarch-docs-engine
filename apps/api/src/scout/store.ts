/**
 * Persisting a crawl.
 *
 * Thin SQL wrappers over the scout tables. The interesting behaviour is the
 * staging import: discovered prices land in an inactive price list, so the
 * audit (which compares against active lists) ignores them until a human
 * approves them. A wrong price is worse than a missing one.
 */
import type { Sql } from '../db.js';
import type { Entity, PageDoc, Relation, SiteModel } from '@monarch/engine';

export const STAGING_LIST_NAME = 'From your website';

export interface StagedPrice {
  description: string;
  uom: string;
  unitPrice: number;
  currency: string;
  sourceUrl: string;
}

export async function insertJob(
  sql: Sql,
  orgId: string,
  seedUrls: string[],
  budget: unknown,
): Promise<{ id: string }> {
  const rows = await sql`
    insert into scout_jobs (org_id, seed_urls, budget)
    values (${orgId}, ${JSON.stringify(seedUrls)}::jsonb, ${JSON.stringify(budget)}::jsonb)
    returning id`;
  return { id: String(rows[0]!.id) };
}

export async function updateJob(sql: Sql, jobId: string, patch: Record<string, unknown>): Promise<void> {
  await sql`
    update scout_jobs set
      status = coalesce(${(patch.status as string) ?? null}, status),
      pages_done = coalesce(${(patch.pagesDone as number) ?? null}, pages_done),
      pages_ai = coalesce(${(patch.pagesAi as number) ?? null}, pages_ai),
      error = ${(patch.error as string) ?? null},
      finished_at = ${(patch.finishedAt as string) ?? null}
    where id = ${jobId}`;
}

export async function savePages(sql: Sql, orgId: string, jobId: string, pages: PageDoc[]): Promise<void> {
  for (const page of pages) {
    await sql`
      insert into site_pages (org_id, job_id, url, role, title, language, text, text_hash)
      values (${orgId}, ${jobId}, ${page.url}, ${page.role}, ${page.title}, ${page.language ?? null}, ${page.text}, ${page.textHash})
      on conflict do nothing`;
  }
}

export async function saveEntities(
  sql: Sql,
  orgId: string,
  jobId: string,
  entities: Entity[],
  relations: Relation[],
): Promise<void> {
  for (const entity of entities) {
    await sql`
      insert into site_entities (org_id, job_id, type, name, attributes, source_url, confidence)
      values (${orgId}, ${jobId}, ${entity.type}, ${entity.name}, ${JSON.stringify(entity.attributes)}::jsonb, ${entity.sourceUrl}, ${entity.confidence})`;
  }
  for (const relation of relations) {
    await sql`
      insert into site_relations (org_id, job_id, from_entity, to_entity, kind, source_url)
      values (${orgId}, ${jobId}, ${relation.from}, ${relation.to}, ${relation.kind}, ${relation.sourceUrl})`;
  }
}

/** Whether a job exists for this tenant (RLS already scopes the query). */
export async function jobExists(sql: Sql, jobId: string): Promise<boolean> {
  const rows = await sql`select 1 from scout_jobs where id = ${jobId} limit 1`;
  return rows.length > 0;
}

export async function loadModel(sql: Sql, jobId: string): Promise<SiteModel | null> {
  const jobRows = await sql`select id, seed_urls from scout_jobs where id = ${jobId} limit 1`;
  if (jobRows.length === 0) return null;

  const pageRows = await sql`
    select url, role, title, language, text, text_hash from site_pages where job_id = ${jobId} order by fetched_at`;
  const entityRows = await sql`
    select type, name, attributes, source_url, confidence from site_entities where job_id = ${jobId}`;
  const relationRows = await sql`
    select from_entity, to_entity, kind, source_url from site_relations where job_id = ${jobId}`;

  return {
    seedUrls: (jobRows[0]!.seed_urls as string[]) ?? [],
    brand: {},
    pages: pageRows.map((r) => ({
      url: r.url as string,
      role: r.role as PageDoc['role'],
      title: (r.title as string) ?? '',
      language: (r.language as string) ?? undefined,
      text: (r.text as string) ?? '',
      textHash: (r.text_hash as string) ?? '',
      links: [],
      brand: {},
      structured: [],
      contacts: {},
      warnings: [],
    })),
    entities: entityRows.map((r) => ({
      type: r.type as Entity['type'],
      name: r.name as string,
      attributes: (r.attributes as Record<string, unknown>) ?? {},
      sourceUrl: r.source_url as string,
      confidence: Number(r.confidence),
    })),
    relations: relationRows.map((r) => ({
      from: r.from_entity as string,
      to: r.to_entity as string,
      kind: r.kind as Relation['kind'],
      sourceUrl: r.source_url as string,
    })),
    notes: [],
  };
}

/**
 * Write discovered prices into an inactive staging list for their currency.
 *
 * One staging list per currency: the model does not convert, and a price whose
 * currency we cannot name is not a price. Approving the list flips it active,
 * at which point the audit sees it.
 */
export async function importPricesToStaging(
  sql: Sql,
  orgId: string,
  jobId: string,
  items: StagedPrice[],
): Promise<{ listId: string; inserted: number }> {
  const byCurrency = new Map<string, StagedPrice[]>();
  for (const item of items) {
    const currency = item.currency?.trim().toUpperCase();
    if (!currency || !Number.isFinite(item.unitPrice) || item.unitPrice <= 0) continue;
    const bucket = byCurrency.get(currency) ?? [];
    bucket.push({ ...item, currency });
    byCurrency.set(currency, bucket);
  }

  let firstListId = '';
  let inserted = 0;

  for (const [currency, bucket] of byCurrency) {
    const existing = await sql`
      select id from price_lists
      where org_id = ${orgId} and name = ${STAGING_LIST_NAME} and currency = ${currency}
      limit 1`;

    let listId = existing[0]?.id ? String(existing[0].id) : '';
    if (!listId) {
      const created = await sql`
        insert into price_lists (org_id, name, currency, is_active)
        values (${orgId}, ${STAGING_LIST_NAME}, ${currency}, false)
        returning id`;
      listId = String(created[0]!.id);
    }
    if (!firstListId) firstListId = listId;

    for (const item of bucket) {
      await sql`
        insert into price_items (price_list_id, description, uom, unit_price, source_url, source_job_id)
        values (${listId}, ${item.description}, ${item.uom}, ${item.unitPrice}, ${item.sourceUrl}, ${jobId})`;
      inserted++;
    }
  }

  return { listId: firstListId, inserted };
}
