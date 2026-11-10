/**
 * Turning what Scout found into what the brand kit and the setup wizard can use.
 *
 * The crawl produces entities of many types; a brand kit only wants a few, and
 * a wizard wants the rest as a starting point the human can edit. This is a
 * pure fold over the model, so it is testable without a database or a network.
 */
import type { Entity, SiteModel } from './types.js';

export interface ScoutProfile {
  /** Brand name, if a brand entity was found. */
  brandName?: string;
  /** First location found, used as a default address hint. */
  location?: string;
  /** Distinct services the business offers, in first-seen order. */
  services: string[];
  /** Distinct products, in first-seen order. */
  products: string[];
  /** Distinct categories, in first-seen order. */
  categories: string[];
  /** Every entity that cites a crawled page, so the UI can show provenance. */
  cited: number;
}

const dedupe = (names: string[]): string[] => [...new Set(names.map((n) => n.trim()).filter(Boolean))];

/** Fold a site model into a profile, counting only entities with a citation. */
export function profileFromModel(model: Pick<SiteModel, 'entities'>): ScoutProfile {
  const cited = model.entities.filter((e: Entity) => e.sourceUrl);
  const namesOf = (type: Entity['type']) =>
    dedupe(cited.filter((e) => e.type === type).map((e) => e.name));

  const locations = namesOf('location');
  return {
    brandName: namesOf('brand')[0],
    location: locations[0],
    services: namesOf('service'),
    products: namesOf('product'),
    categories: namesOf('category'),
    cited: cited.length,
  };
}
