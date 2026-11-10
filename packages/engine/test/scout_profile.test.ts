import { describe, expect, it } from 'vitest';
import { profileFromModel } from '../src/scout/profile.js';
import type { Entity } from '../src/scout/types.js';

const entity = (type: Entity['type'], name: string, sourceUrl = 'https://a.example/'): Entity => ({
  type,
  name,
  attributes: {},
  sourceUrl,
  confidence: 1,
});

describe('profileFromModel', () => {
  it('collects names by type, in first-seen order, without duplicates', () => {
    const profile = profileFromModel({
      entities: [
        entity('brand', 'Egytronic'),
        entity('service', 'تركيب'),
        entity('service', 'صيانة'),
        entity('service', 'تركيب'),
        entity('product', 'Webstore'),
        entity('category', 'EdTech'),
        entity('location', 'Alexandria'),
        entity('location', 'Egypt'),
      ],
    });
    expect(profile.brandName).toBe('Egytronic');
    expect(profile.services).toEqual(['تركيب', 'صيانة']);
    expect(profile.products).toEqual(['Webstore']);
    expect(profile.categories).toEqual(['EdTech']);
    expect(profile.location).toBe('Alexandria');
    expect(profile.cited).toBe(8);
  });

  it('drops entities with no citation, and blank names from the name lists', () => {
    const profile = profileFromModel({
      entities: [entity('service', ''), entity('service', 'صيانة', ''), entity('service', 'تركيب')],
    });
    expect(profile.services).toEqual(['تركيب']);
    // `cited` counts entities that carry a citation; a blank name still counts.
    expect(profile.cited).toBe(2);
  });

  it('is empty for an empty model', () => {
    const profile = profileFromModel({ entities: [] });
    expect(profile).toEqual({ brandName: undefined, location: undefined, services: [], products: [], categories: [], cited: 0 });
  });
});
