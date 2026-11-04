import { describe, expect, it } from 'vitest';
import { audit, type AuditInputs } from '../src/audit.js';
import { calc } from '../src/calc.js';
import type { DocumentSpec } from '@monarch/schema';

const spec = (over: Partial<DocumentSpec> = {}): DocumentSpec => ({
  kind: 'quote',
  title: 't',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة النور' },
  items: [{ description: 'صيانة مكيفات', qty: 2, uom: 'وحدة', unitPrice: 100 }],
  taxRate: 14,
  paymentTerms: '50% مقدم',
  validityDays: 30,
  requirements: [],
  assumptions: [],
  ...over,
});

const run = (s: DocumentSpec, extra: Partial<AuditInputs> = {}) =>
  audit({
    spec: s,
    computed: calc(s),
    priceList: [],
    history: [],
    defaults: { taxRate: 14, highDiscountThreshold: 20 },
    ...extra,
  });

const codes = (s: DocumentSpec, extra: Partial<AuditInputs> = {}) =>
  run(s, extra).findings.map((f) => f.code);

describe('audit error rules', () => {
  it('CLIENT_MISSING and blocks', () => {
    const s = spec({ client: { name: '   ' } });
    const r = run(s);
    expect(codes(s)).toContain('CLIENT_MISSING');
    expect(r.verdict).toBe('blocked');
  });

  it('NO_ITEMS and blocks', () => {
    const s = spec({ items: [] });
    expect(codes(s)).toContain('NO_ITEMS');
    expect(run(s).verdict).toBe('blocked');
  });

  it('BAD_QTY for zero and negative quantities', () => {
    expect(codes(spec({ items: [{ description: 'a', qty: 0, uom: 'u', unitPrice: 5 }] }))).toContain('BAD_QTY');
    expect(codes(spec({ items: [{ description: 'a', qty: -2, uom: 'u', unitPrice: 5 }] }))).toContain('BAD_QTY');
  });

  it('NEG_PRICE for a negative unit price', () => {
    expect(codes(spec({ items: [{ description: 'a', qty: 1, uom: 'u', unitPrice: -5 }] }))).toContain('NEG_PRICE');
  });

  it('BAD_DATE for an unparseable date, not for a missing one', () => {
    expect(codes(spec({ date: 'not-a-date' }))).toContain('BAD_DATE');
    expect(codes(spec({ date: '2026-11-04' }))).not.toContain('BAD_DATE');
    expect(codes(spec({ date: undefined }))).not.toContain('BAD_DATE');
  });

  it('TOTAL_MISMATCH when the declared total differs by >= 0.01', () => {
    const s = spec({ declaredTotal: 200 });
    expect(codes(s)).toContain('TOTAL_MISMATCH');
    const ok = spec({ declaredTotal: 228 });
    expect(codes(ok)).not.toContain('TOTAL_MISMATCH');
  });

  it('a valid quote is ok', () => {
    const r = run(spec({ declaredTotal: 228 }));
    expect(r.verdict).toBe('ok');
    expect(r.findings).toEqual([]);
  });
});

describe('audit warn rules', () => {
  it('PRICE_MISMATCH when the price differs from the price list', () => {
    const s = spec();
    const r = run(s, {
      priceList: [{ description: 'صيانة مكيفات', uom: 'وحدة', unitPrice: 150 }],
    });
    expect(r.findings.map((f) => f.code)).toContain('PRICE_MISMATCH');
    expect(r.verdict).toBe('review');
  });

  it('no PRICE_MISMATCH when the price matches', () => {
    const s = spec();
    const r = run(s, {
      priceList: [{ description: 'صيانة مكيفات', uom: 'وحدة', unitPrice: 100 }],
    });
    expect(r.findings.map((f) => f.code)).not.toContain('PRICE_MISMATCH');
  });

  it('DIFF_FROM_HISTORY when a prior quote for the same client used another price', () => {
    const s = spec();
    const r = run(s, {
      history: [{ clientName: 'شركة النور', description: 'صيانة مكيفات', unitPrice: 80 }],
    });
    expect(r.findings.map((f) => f.code)).toContain('DIFF_FROM_HISTORY');
  });

  it('HIGH_DISCOUNT above the threshold', () => {
    expect(codes(spec({ discount: 25 }))).toContain('HIGH_DISCOUNT');
    expect(codes(spec({ discount: 5 }))).not.toContain('HIGH_DISCOUNT');
  });

  it('DUPLICATE for the same description twice', () => {
    const s = spec({
      items: [
        { description: 'تصميم', qty: 1, uom: 'u', unitPrice: 10 },
        { description: ' تصميم ', qty: 1, uom: 'u', unitPrice: 10 },
      ],
    });
    expect(codes(s)).toContain('DUPLICATE');
  });

  it('ZERO_PRICE for an explicit zero, not for null', () => {
    expect(codes(spec({ items: [{ description: 'a', qty: 1, uom: 'u', unitPrice: 0 }] }))).toContain('ZERO_PRICE');
    expect(codes(spec({ items: [{ description: 'a', qty: 1, uom: 'u', unitPrice: null }] }))).not.toContain('ZERO_PRICE');
  });

  it('REQ_NOT_COVERED when a requirement is not in any line', () => {
    const s = spec({ requirements: [{ text: 'تركيب مروحة' }] });
    expect(codes(s)).toContain('REQ_NOT_COVERED');
    const covered = spec({ requirements: [{ text: 'صيانة مكيفات' }] });
    expect(codes(covered)).not.toContain('REQ_NOT_COVERED');
  });

  it('TAX_DIFFERS when the tax rate differs from the default', () => {
    expect(codes(spec({ taxRate: 5 }))).toContain('TAX_DIFFERS');
    expect(codes(spec({ taxRate: 14 }))).not.toContain('TAX_DIFFERS');
  });

  it('NO_PAYMENT_TERMS and NO_VALIDITY when missing', () => {
    const s = spec({ paymentTerms: undefined, validityDays: null });
    const c = codes(s);
    expect(c).toContain('NO_PAYMENT_TERMS');
    expect(c).toContain('NO_VALIDITY');
  });
});

describe('audit info rules', () => {
  it('NOT_IN_PRICELIST when a price list exists but the line is not in it', () => {
    const r = run(spec(), {
      priceList: [{ description: 'خدمة أخرى', uom: 'وحدة', unitPrice: 10 }],
    });
    expect(r.findings.map((f) => f.code)).toContain('NOT_IN_PRICELIST');
    // info-level: surfaced but does not by itself require human review
    expect(r.verdict).toBe('ok');
  });

  it('no NOT_IN_PRICELIST when the org has no price list at all', () => {
    expect(codes(spec())).not.toContain('NOT_IN_PRICELIST');
  });
});
