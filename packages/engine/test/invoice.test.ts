import { describe, expect, it } from 'vitest';
import { calc } from '../src/calc.js';
import { audit } from '../src/audit.js';
import { DocumentSpecSchema, type DocumentSpec } from '@monarch/schema';

const spec = (over: Partial<DocumentSpec> = {}): DocumentSpec =>
  DocumentSpecSchema.parse({
    kind: 'invoice',
    title: 'فاتورة',
    currency: 'EGP',
    language: 'ar',
    client: { name: 'شركة الأمل' },
    items: [{ description: 'صيانة', qty: 1, uom: 'وحدة', unitPrice: 1000 }],
    taxRate: 14,
    dueDate: '2026-12-01',
    paymentTerms: '30 يوم',
    ...over,
  });

const defaults = { taxRate: 14, highDiscountThreshold: 20 };

const run = (over: Partial<DocumentSpec> = {}) => {
  const s = spec(over);
  const computed = calc(s);
  return { s, computed, report: audit({ spec: s, computed, priceList: [], history: [], defaults }) };
};

const codes = (findings: { code: string }[]) => findings.map((f) => f.code);

describe('invoice calc', () => {
  it('exposes amountPaid and balanceDue as decimal strings', () => {
    const out = calc(spec({ amountPaid: 400 }));
    expect(out.total).toBe('1140.00');
    expect(out.amountPaid).toBe('400.00');
    expect(out.balanceDue).toBe('740.00');
  });

  it('defaults amountPaid to zero and the balance to the total', () => {
    const out = calc(spec());
    expect(out.amountPaid).toBe('0.00');
    expect(out.balanceDue).toBe('1140.00');
  });

  it('keeps a quote balance equal to its total', () => {
    const out = calc(spec({ kind: 'quote' }));
    expect(out.balanceDue).toBe(out.total);
  });
});

describe('invoice audit', () => {
  it('does not raise NO_VALIDITY for an invoice', () => {
    const { report } = run();
    expect(codes(report.findings)).not.toContain('NO_VALIDITY');
  });

  it('still raises NO_VALIDITY for a quote', () => {
    const { report } = run({ kind: 'quote', dueDate: undefined });
    expect(codes(report.findings)).toContain('NO_VALIDITY');
  });

  it('blocks an invoice with no due date', () => {
    const { report } = run({ dueDate: undefined });
    expect(codes(report.findings)).toContain('DUE_DATE_MISSING');
    expect(report.verdict).toBe('blocked');
  });

  it('blocks an invoice paid more than its total', () => {
    const { report } = run({ amountPaid: 5000 });
    expect(codes(report.findings)).toContain('PAID_EXCEEDS_TOTAL');
    expect(report.verdict).toBe('blocked');
  });

  it('accepts a partially paid invoice', () => {
    const { report } = run({ amountPaid: 500 });
    expect(codes(report.findings)).not.toContain('PAID_EXCEEDS_TOTAL');
    expect(report.verdict).not.toBe('blocked');
  });

  it('rejects an unparseable due date', () => {
    const { report } = run({ dueDate: 'not a date' });
    expect(codes(report.findings)).toContain('DUE_DATE_MISSING');
  });
});
