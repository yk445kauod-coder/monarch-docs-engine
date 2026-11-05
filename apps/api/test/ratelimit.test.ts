import { describe, expect, it } from 'vitest';
import { clientIp, rateLimit } from '../src/ratelimit.js';

describe('rateLimit', () => {
  it('allows exactly `limit` hits inside the window', () => {
    const key = `t-${Math.random()}`;
    for (let i = 0; i < 5; i++) {
      expect(rateLimit(key, 5, 60_000).ok).toBe(true);
    }
    const blocked = rateLimit(key, 5, 60_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('counts each key separately, so one abuser does not lock out another IP', () => {
    const a = `a-${Math.random()}`;
    const b = `b-${Math.random()}`;
    for (let i = 0; i < 3; i++) rateLimit(a, 3, 60_000);
    expect(rateLimit(a, 3, 60_000).ok).toBe(false);
    expect(rateLimit(b, 3, 60_000).ok).toBe(true);
  });

  it('starts a fresh window once the old one expires', () => {
    const key = `w-${Math.random()}`;
    expect(rateLimit(key, 1, -1).ok).toBe(true);
    // The window is already in the past, so this is a new bucket, not a block.
    expect(rateLimit(key, 1, -1).ok).toBe(true);
  });
});

describe('clientIp', () => {
  it('prefers the Cloudflare header', () => {
    const headers = new Headers({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' });
    expect(clientIp(headers)).toBe('1.2.3.4');
  });

  it('falls back to the first hop in x-forwarded-for', () => {
    const headers = new Headers({ 'x-forwarded-for': '5.6.7.8, 10.0.0.1' });
    expect(clientIp(headers)).toBe('5.6.7.8');
  });

  it('returns a stable placeholder when there is no address', () => {
    expect(clientIp(new Headers())).toBe('unknown');
  });
});
