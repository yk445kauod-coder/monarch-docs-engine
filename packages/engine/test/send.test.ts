import { describe, expect, it } from 'vitest';
import { decideSend } from '../src/send.js';
import type { AuditFinding } from '@monarch/schema';

const error: AuditFinding = { code: 'TOTAL_MISMATCH', level: 'error', message: 'x' };
const warn: AuditFinding = { code: 'HIGH_DISCOUNT', level: 'warn', message: 'y' };
const info: AuditFinding = { code: 'NOT_IN_PRICELIST', level: 'info', message: 'z' };

describe('decideSend', () => {
  it('lets an ok verdict through', () => {
    const d = decideSend({ verdict: 'ok', findings: [info] });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBeUndefined();
  });

  it('blocks a blocked verdict even when acknowledged', () => {
    const d = decideSend({ verdict: 'blocked', findings: [error], acknowledge: true });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe('blocked_verdict');
    expect(d.blocking).toEqual([error]);
  });

  it('holds a review verdict until a human acknowledges it', () => {
    const d = decideSend({ verdict: 'review', findings: [warn, info] });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe('review_unacknowledged');
    expect(d.blocking).toEqual([warn]);
  });

  it('releases an acknowledged review verdict', () => {
    const d = decideSend({ verdict: 'review', findings: [warn], acknowledge: true });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBeUndefined();
  });

  it('does not treat info findings as blocking', () => {
    const d = decideSend({ verdict: 'ok', findings: [info, info] });
    expect(d.allowed).toBe(true);
    expect(d.blocking).toEqual([]);
  });
});
