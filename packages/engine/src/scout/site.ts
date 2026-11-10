/**
 * Assembling crawled pages into a site model.
 *
 * The honesty rule lives here: the model may assert an entity or a relation
 * only if it cites a page that was actually crawled. Anything else is dropped,
 * so the model cannot claim knowledge it does not have.
 */
import { mergeBrand } from '../brand.js';
import type { BrandKit } from '@monarch/schema';
import type { Entity, PageDoc, Relation, SiteModel } from './types.js';

/** The site's brand, home page first, with later pages filling only gaps. */
export function mergeBrandFromPages(pages: PageDoc[]): Partial<BrandKit> {
  const ordered = [...pages].sort((a, b) => {
    const rank = (p: PageDoc) => (p.role === 'home' ? 0 : 1);
    return rank(a) - rank(b);
  });

  let brand: Partial<BrandKit> = {};
  for (const page of ordered) {
    if (page.brand && Object.keys(page.brand).length > 0) {
      brand = mergeBrand(brand, page.brand);
    }
  }
  return brand;
}

/** Which crawled page links to which other crawled page. */
export function pageGraph(pages: PageDoc[]): Relation[] {
  const known = new Set(pages.map((p) => p.url));
  const out: Relation[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    for (const link of page.links) {
      if (!known.has(link)) continue;
      const key = `${page.url}->${link}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ from: page.url, to: link, kind: 'mentions', sourceUrl: page.url });
    }
  }
  return out;
}

/**
 * Build the site model, dropping any entity or relation that cites a page we
 * did not crawl.
 */
export function assembleSite(
  seedUrls: string[],
  pages: PageDoc[],
  entities: Entity[],
  relations: Relation[],
  notes: string[],
): SiteModel {
  const crawled = new Set(pages.map((p) => p.url));

  const cited = <T extends { sourceUrl: string }>(items: T[]): T[] =>
    items.filter((item) => crawled.has(item.sourceUrl));

  return {
    seedUrls,
    brand: mergeBrandFromPages(pages),
    pages,
    entities: cited(entities),
    relations: [...pageGraph(pages), ...cited(relations)],
    notes,
  };
}
