/**
 * Redeem codes — pure logic, no database and no clock beyond what is passed in.
 *
 * A code is a pre-paid activation the team hands out after a payment lands.
 * Only a hash is stored, so a database read cannot mint free plans. Normalising
 * and validating a code is pure, which makes the rules testable without a DB.
 */

export const REDEEM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
export const REDEEM_CODE_LENGTH = 12;

/**
 * Canonical form of a user-typed code: uppercase, and everything that is not
 * alphanumeric removed. `mon-4f7k 9qx2` and `MON4F7K9QX2` are the same code.
 */
export function normalizeRedeemCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** `ABCDEF123456` -> `ABCD-EF12-3456`, so a code is readable when spoken. */
export function formatRedeemCode(code: string): string {
  const normalized = normalizeRedeemCode(code);
  return normalized.replace(/(.{4})(?=.)/g, '$1-');
}

/** Generate a code from a random source; injectable so tests are deterministic. */
export function generateRedeemCode(random: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < REDEEM_CODE_LENGTH; i++) {
    out += REDEEM_ALPHABET[Math.floor(random() * REDEEM_ALPHABET.length)];
  }
  return out;
}

export interface RedeemCodeState {
  disabled: boolean;
  expiresAt: string | null;
  maxUses: number;
  usedCount: number;
}

export type RedeemRejection =
  | 'code_malformed'
  | 'code_disabled'
  | 'code_expired'
  | 'code_exhausted';

export interface RedeemCheck {
  ok: boolean;
  normalized: string;
  reason?: RedeemRejection;
}

/**
 * Decide whether a code may still be redeemed. The code hash lookup happens
 * before this; here we only judge the row's state against the clock.
 */
export function checkRedeemCode(code: string, state: RedeemCodeState, now = new Date()): RedeemCheck {
  const normalized = normalizeRedeemCode(code);
  if (normalized.length !== REDEEM_CODE_LENGTH) {
    return { ok: false, normalized, reason: 'code_malformed' };
  }
  if (state.disabled) return { ok: false, normalized, reason: 'code_disabled' };
  if (state.expiresAt && new Date(state.expiresAt).getTime() <= now.getTime()) {
    return { ok: false, normalized, reason: 'code_expired' };
  }
  if (state.usedCount >= state.maxUses) return { ok: false, normalized, reason: 'code_exhausted' };
  return { ok: true, normalized };
}

/** When an activation bought with `durationDays` runs out, from `from`. */
export function activationExpiry(from: Date, durationDays: number): Date {
  return new Date(from.getTime() + durationDays * 24 * 60 * 60 * 1000);
}

/**
 * The expiry a new activation should carry. Extending an org that still has
 * paid time left stacks onto the remaining time instead of discarding it.
 */
export function nextExpiry(
  currentExpiresAt: string | null,
  durationDays: number,
  now = new Date(),
): Date {
  const base =
    currentExpiresAt && new Date(currentExpiresAt).getTime() > now.getTime()
      ? new Date(currentExpiresAt)
      : now;
  return activationExpiry(base, durationDays);
}

/** Short, unique-looking payment reference the customer writes in the transfer. */
export function paymentReference(prefix = 'MON', random: () => number = Math.random): string {
  const digits = Math.floor(random() * 1_000_000)
    .toString()
    .padStart(6, '0');
  return `${prefix}-${digits}`;
}
