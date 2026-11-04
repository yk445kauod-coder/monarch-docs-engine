import { describe, expect, it } from 'vitest';
import {
  activationExpiry,
  checkRedeemCode,
  formatRedeemCode,
  generateRedeemCode,
  nextExpiry,
  normalizeRedeemCode,
  paymentReference,
  REDEEM_ALPHABET,
  REDEEM_CODE_LENGTH,
} from '../src/redeem.js';

const active = { disabled: false, expiresAt: null, maxUses: 1, usedCount: 0 };

describe('normalizeRedeemCode', () => {
  it('uppercases and strips separators', () => {
    expect(normalizeRedeemCode('mon-4f7k 9qx2')).toBe('MON4F7K9QX2');
  });
});

describe('formatRedeemCode', () => {
  it('groups into fours', () => {
    expect(formatRedeemCode('ABCDEF123456')).toBe('ABCD-EF12-3456');
  });
});

describe('generateRedeemCode', () => {
  it('produces a code of the right length from the safe alphabet', () => {
    const code = generateRedeemCode(() => 0.5);
    expect(code).toHaveLength(REDEEM_CODE_LENGTH);
    for (const ch of code) expect(REDEEM_ALPHABET).toContain(ch);
  });

  it('is deterministic for a fixed random source', () => {
    expect(generateRedeemCode(() => 0)).toBe('A'.repeat(REDEEM_CODE_LENGTH));
  });
});

describe('checkRedeemCode', () => {
  it('accepts a well-formed active code', () => {
    expect(checkRedeemCode('ABCDEF123456', active).ok).toBe(true);
  });

  it('rejects a malformed code', () => {
    expect(checkRedeemCode('SHORT', active).reason).toBe('code_malformed');
  });

  it('rejects a disabled code', () => {
    expect(checkRedeemCode('ABCDEF123456', { ...active, disabled: true }).reason).toBe('code_disabled');
  });

  it('rejects an expired code', () => {
    const state = { ...active, expiresAt: '2020-01-01T00:00:00Z' };
    expect(checkRedeemCode('ABCDEF123456', state, new Date('2026-01-01')).reason).toBe('code_expired');
  });

  it('rejects an exhausted code', () => {
    expect(checkRedeemCode('ABCDEF123456', { ...active, usedCount: 1 }).reason).toBe('code_exhausted');
  });
});

describe('activationExpiry / nextExpiry', () => {
  it('adds the duration in days', () => {
    const from = new Date('2026-01-01T00:00:00Z');
    expect(activationExpiry(from, 30).toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });

  it('starts from now when there is no active paid time', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(nextExpiry(null, 30, now).toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });

  it('stacks onto remaining time instead of discarding it', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const current = '2026-01-11T00:00:00.000Z';
    expect(nextExpiry(current, 30, now).toISOString()).toBe('2026-02-10T00:00:00.000Z');
  });

  it('ignores an expiry already in the past', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(nextExpiry('2025-01-01T00:00:00.000Z', 30, now).toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });
});

describe('paymentReference', () => {
  it('is a padded prefix plus six digits', () => {
    expect(paymentReference('MON', () => 0.000123)).toBe('MON-000123');
  });
});
