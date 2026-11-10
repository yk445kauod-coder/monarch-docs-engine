/**
 * Asking the model to turn cleaned page text into entities and relations.
 *
 * The model proposes; code disposes. Every entity and relation must cite a page
 * that was actually crawled, a price must carry a unit price, and anything
 * that fails those checks is dropped rather than stored. The model is a
 * fallback for pages that code could not read structurally, not the engine.
 */
import type { AgentProvider } from '../agent_provider.js';
import type { Entity, EntityType, PageDoc, Relation, RelationKind } from './types.js';
import { ENTITY_TYPES, RELATION_KINDS } from './types.js';

const TEXT_PER_PAGE = 6_000;

const SYSTEM = [
  'You read web page text for a business and extract what it sells, in a',
  'strict JSON shape. Return only JSON, no prose.',
  '',
  'Shape: {"entities":[…],"relations":[…]}.',
  'Each entity: {"type":one of ' + JSON.stringify(ENTITY_TYPES) + ',',
  '"name":string,"attributes":object,"sourceUrl":string,"confidence":number}.',
  'Each relation: {"from":string,"to":string,"kind":one of ' + JSON.stringify(RELATION_KINDS) + ',',
  '"sourceUrl":string}.',
  '',
  'Rules you must follow:',
  '- "sourceUrl" MUST be one of the page URLs given to you, copied exactly.',
  '- A price entity MUST include "unitPrice" (a number) and "currency"',
  '  (a code such as EGP, USD). If the page does not state a price, do not',
  '  invent one and do not emit a price entity.',
  '- Extract only what the text states. Do not guess names, prices, or people.',
].join('\n');

export interface EntityPrompt {
  system: string;
  user: string;
}

/** Build the extraction prompt for a batch of pages. */
export function buildEntityPrompt(pages: PageDoc[]): EntityPrompt {
  const body = pages
    .map((page) => {
      const text = page.text.slice(0, TEXT_PER_PAGE);
      return `URL: ${page.url}\nROLE: ${page.role}\nTEXT:\n${text}`;
    })
    .join('\n\n---\n\n');
  return { system: SYSTEM, user: body };
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Parse a model reply into validated, cited entities and relations. */
export function parseEntities(text: string, crawledUrls: Set<string>): { entities: Entity[]; relations: Relation[] } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { entities: [], relations: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { entities: [], relations: [] };
  }

  const root = asRecord(parsed);
  if (!root) return { entities: [], relations: [] };

  const entities: Entity[] = [];
  for (const raw of Array.isArray(root.entities) ? root.entities : []) {
    const item = asRecord(raw);
    if (!item) continue;
    const type = item.type as EntityType;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const sourceUrl = typeof item.sourceUrl === 'string' ? item.sourceUrl : '';
    if (!ENTITY_TYPES.includes(type) || !name || !crawledUrls.has(sourceUrl)) continue;

    const attributes = asRecord(item.attributes) ?? {};
    if (type === 'price') {
      const unitPrice = Number(item.unitPrice ?? attributes.unitPrice);
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) continue;
      attributes.unitPrice = unitPrice;
      const currency = item.currency ?? attributes.currency;
      if (typeof currency === 'string' && currency) attributes.currency = currency;
    }

    const confidence = Number(item.confidence);
    entities.push({
      type,
      name,
      attributes,
      sourceUrl,
      confidence: Number.isFinite(confidence) ? confidence : 1,
    });
  }

  const relations: Relation[] = [];
  for (const raw of Array.isArray(root.relations) ? root.relations : []) {
    const item = asRecord(raw);
    if (!item) continue;
    const kind = item.kind as RelationKind;
    const from = typeof item.from === 'string' ? item.from : '';
    const to = typeof item.to === 'string' ? item.to : '';
    const sourceUrl = typeof item.sourceUrl === 'string' ? item.sourceUrl : '';
    if (!RELATION_KINDS.includes(kind) || !from || !to || !crawledUrls.has(sourceUrl)) continue;
    relations.push({ from, to, kind, sourceUrl });
  }

  return { entities, relations };
}

const BATCH = 2;

/**
 * Extract entities from at most `maxPages` pages, two per model call, and
 * report how many pages were actually sent.
 */
export async function extractEntities(
  provider: AgentProvider,
  pages: PageDoc[],
  maxPages: number,
): Promise<{ entities: Entity[]; relations: Relation[]; usedAi: number }> {
  const considered = pages.slice(0, Math.max(0, maxPages));
  const crawledUrls = new Set(pages.map((p) => p.url));

  const entities: Entity[] = [];
  const relations: Relation[] = [];

  for (let i = 0; i < considered.length; i += BATCH) {
    const batch = considered.slice(i, i + BATCH);
    const prompt = buildEntityPrompt(batch);
    let replyText = '';
    try {
      const reply = await provider.chat(
        [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        [],
      );
      replyText = reply.text ?? '';
    } catch {
      // A provider that fails costs us this batch, not the crawl.
      continue;
    }
    const parsed = parseEntities(replyText, crawledUrls);
    entities.push(...parsed.entities);
    relations.push(...parsed.relations);
  }

  return { entities, relations, usedAi: considered.length };
}
