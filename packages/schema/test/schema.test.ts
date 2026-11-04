import { describe, expect, it } from 'vitest';
import {
  AUDIT_CODES,
  DocumentSpecSchema,
  verdictFor,
  type AuditFinding,
} from '../src/index.js';

describe('DocumentSpecSchema', () => {
  it('rejects an empty object', () => {
    expect(() => DocumentSpecSchema.parse({})).toThrow();
  });

  it('parses a minimal valid spec', () => {
    const spec = DocumentSpecSchema.parse({
      kind: 'quote',
      title: 'عرض سعر',
      currency: 'EGP',
      language: 'ar',
      client: { name: 'شركة النور' },
      items: [{ description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 100 }],
    });
    expect(spec.items).toHaveLength(1);
    expect(spec.requirements).toEqual([]);
    expect(spec.assumptions).toEqual([]);
  });

  it('allows a null unitPrice (price not in list)', () => {
    const spec = DocumentSpecSchema.parse({
      kind: 'quote',
      title: 't',
      currency: 'EGP',
      language: 'ar',
      client: { name: 'c' },
      items: [{ description: 'x', qty: 1, uom: 'u', unitPrice: null }],
    });
    expect(spec.items[0]!.unitPrice).toBeNull();
  });

  it('rejects a negative quantity at the schema level is allowed but typed', () => {
    const spec = DocumentSpecSchema.parse({
      kind: 'quote',
      title: 't',
      currency: 'EGP',
      language: 'ar',
      client: { name: 'c' },
      items: [{ description: 'x', qty: -1, uom: 'u', unitPrice: 5 }],
    });
    expect(spec.items[0]!.qty).toBe(-1);
  });
});

describe('AUDIT_CODES', () => {
  it('assigns the spec levels', () => {
    expect(AUDIT_CODES.CLIENT_MISSING.level).toBe('error');
    expect(AUDIT_CODES.NO_ITEMS.level).toBe('error');
    expect(AUDIT_CODES.TOTAL_MISMATCH.level).toBe('error');
    expect(AUDIT_CODES.PRICE_MISMATCH.level).toBe('warn');
    expect(AUDIT_CODES.REQ_NOT_COVERED.level).toBe('warn');
    expect(AUDIT_CODES.NOT_IN_PRICELIST.level).toBe('info');
  });
});

describe('verdictFor', () => {
  const f = (level: AuditFinding['level']): AuditFinding => ({
    code: 'NO_ITEMS',
    level,
    message: 'x',
  });

  it('blocks on error', () => {
    expect(verdictFor([f('error'), f('warn')])).toBe('blocked');
  });
  it('reviews on warn', () => {
    expect(verdictFor([f('warn'), f('info')])).toBe('review');
  });
  it('is ok when only info', () => {
    expect(verdictFor([f('info')])).toBe('ok');
  });
  it('is ok when empty', () => {
    expect(verdictFor([])).toBe('ok');
  });
});
