import { describe, expect, it, vi } from 'vitest';
import { verifyPkce } from '../src/oauth.js';

/** BASE64URL(SHA256(verifier)) — the value a client sends as code_challenge. */
async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('verifyPkce (S256)', () => {
  it('accepts the verifier that produced the challenge', async () => {
    const verifier = 'a'.repeat(43);
    expect(await verifyPkce(verifier, await challengeFor(verifier))).toBe(true);
  });

  it('rejects a different verifier', async () => {
    expect(await verifyPkce('b'.repeat(43), await challengeFor('a'.repeat(43)))).toBe(false);
  });

  it('rejects a challenge that is the raw verifier (plain method not allowed)', async () => {
    const verifier = 'a'.repeat(43);
    expect(await verifyPkce(verifier, verifier)).toBe(false);
  });

  it('produces base64url with no padding, +, or /', async () => {
    const challenge = await challengeFor('the-quick-brown-fox-jumps-over-the-lazy-dog-1234567');
    expect(challenge).not.toMatch(/[+/=]/);
  });
});
