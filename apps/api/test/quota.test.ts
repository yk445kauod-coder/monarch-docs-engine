import { describe, it, expect } from 'vitest';
import { currentPeriod } from '../src/quota.js';

describe('currentPeriod', () => {
  it('formats the UTC year and zero-padded month', () => {
    expect(currentPeriod(new Date('2026-01-09T23:59:59Z'))).toBe('2026-01');
    expect(currentPeriod(new Date('2026-11-04T18:00:00Z'))).toBe('2026-11');
  });

  it('uses UTC, so a local month boundary does not shift the period', () => {
    // 2026-03-01T00:30 in UTC+2 is still February in UTC.
    expect(currentPeriod(new Date('2026-02-28T22:30:00Z'))).toBe('2026-02');
  });
});
