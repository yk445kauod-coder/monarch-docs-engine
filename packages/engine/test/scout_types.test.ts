import { describe, expect, it } from 'vitest';
import { DEFAULT_BUDGET } from '../src/scout/types.js';

describe('scout types', () => {
  it('ships a budget that respects the free plan', () => {
    expect(DEFAULT_BUDGET.maxPages).toBe(60);
    expect(DEFAULT_BUDGET.maxDepth).toBe(3);
    expect(DEFAULT_BUDGET.sameOrigin).toBe(true);
    expect(DEFAULT_BUDGET.respectRobots).toBe(true);
    expect(DEFAULT_BUDGET.maxAiPages).toBe(12);
    expect(DEFAULT_BUDGET.maxRenderPages).toBe(3);
  });
});
