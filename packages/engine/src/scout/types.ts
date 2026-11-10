/**
 * Scout: turning a list of URLs into a model of a business.
 *
 * These are the plain data shapes the crawl passes around. Nothing here does
 * I/O; the state machine in `crawl.ts` and the readers in `page.ts` produce and
 * consume these, and the shells (a Durable Object, the API) move them to and
 * from storage.
 */
import type { BrandKit } from '@monarch/schema';

/** What a page is for, so the crawler can prioritise and the model can group. */
export type PageRole =
  | 'home'
  | 'about'
  | 'services'
  | 'products'
  | 'pricing'
  | 'contact'
  | 'blog'
  | 'legal'
  | 'other';

export type EntityType =
  | 'service'
  | 'product'
  | 'category'
  | 'price'
  | 'location'
  | 'person'
  | 'contact'
  | 'brand';

export type RelationKind =
  | 'has_price'
  | 'in_category'
  | 'offers'
  | 'located_at'
  | 'works_at'
  | 'part_of'
  | 'mentions';

export const ENTITY_TYPES: EntityType[] = [
  'service',
  'product',
  'category',
  'price',
  'location',
  'person',
  'contact',
  'brand',
];

export const RELATION_KINDS: RelationKind[] = [
  'has_price',
  'in_category',
  'offers',
  'located_at',
  'works_at',
  'part_of',
  'mentions',
];

/** Every crawl is bounded. These are the bounds. */
export interface CrawlBudget {
  maxPages: number;
  maxDepth: number;
  sameOrigin: boolean;
  delayMs: number;
  respectRobots: boolean;
  maxPageBytes: number;
  timeoutMs: number;
  /** Pages the model is allowed to read; the rest are read by code or skipped. */
  maxAiPages: number;
  /** Pages the browser is allowed to render, rationing the free minutes. */
  maxRenderPages: number;
  /** Soft daily ceiling on browser seconds for the whole account. */
  renderSeconds: number;
}

export const DEFAULT_BUDGET: CrawlBudget = {
  maxPages: 60,
  maxDepth: 3,
  sameOrigin: true,
  delayMs: 800,
  respectRobots: true,
  maxPageBytes: 400_000,
  timeoutMs: 15_000,
  maxAiPages: 12,
  maxRenderPages: 3,
  renderSeconds: 20,
};

export interface FrontierEntry {
  url: string;
  depth: number;
  parent?: string;
}

/** One page, read. No raw HTML survives this shape. */
export interface PageDoc {
  url: string;
  role: PageRole;
  title: string;
  language?: string;
  /** Cleaned main text, capped. */
  text: string;
  /** FNV-1a of `text`, for change detection on a later crawl. */
  textHash: string;
  links: string[];
  brand: Partial<BrandKit>;
  structured: unknown[];
  contacts: { email?: string; phone?: string; address?: string };
  warnings: string[];
}

export interface Entity {
  type: EntityType;
  name: string;
  attributes: Record<string, unknown>;
  /** The crawled page this came from. An entity without one is dropped. */
  sourceUrl: string;
  confidence: number;
}

export interface Relation {
  from: string;
  to: string;
  kind: RelationKind;
  sourceUrl: string;
}

export interface SiteModel {
  seedUrls: string[];
  brand: Partial<BrandKit>;
  pages: PageDoc[];
  entities: Entity[];
  relations: Relation[];
  notes: string[];
}
