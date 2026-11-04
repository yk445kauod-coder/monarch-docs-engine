import { describe, expect, it } from 'vitest';
import { calc } from '../src/calc.js';
import type { DocumentSpec } from '@monarch/schema';

const spec = (over: Partial<DocumentSpec> = {}): DocumentSpec => ({
  kind: 'quote',
  title: 't',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'c' },
  items: [],
  requirements: [],
  assumptions: [],
  ...over,
});

describe('calc', () => {
  it('multiplies quantity by unit price exactly (3 x 19.99 = 59.97)', () => {
    const out = calc(
      spec({ items: [{ description: 'a', qty: 3, uom: 'u', unitPrice: 19.99 }] }),
    );
    expect(out.lines[0]!.lineTotal).toBe('59.97');
    expect(out.subtotal).toBe('59.97');
  });

  it('does not accumulate float error over many lines', () => {
    const items = Array.from({ length: 10 }, () => ({
      description: 'x',
      qty: 1,
      uom: 'u',
      unitPrice: 0.1,
    }));
    const out = calc(spec({ items }));
    expect(out.subtotal).toBe('1.00');
  });

  it('rounds tax half-up at 2 decimals (14% of 59.97 = 8.40)', () => {
    const out = calc(
      spec({
        items: [{ description: 'a', qty: 3, uom: 'u', unitPrice: 19.99 }],
        taxRate: 14,
      }),
    );
    expect(out.taxAmount).toBe('8.40');
    expect(out.total).toBe('68.37');
  });

  it('applies discount before tax', () => {
    const out = calc(
      spec({
        items: [{ description: 'a', qty: 1, uom: 'u', unitPrice: 100 }],
        discount: 10,
        taxRate: 14,
      }),
    );
    expect(out.subtotal).toBe('100.00');
    expect(out.discountAmount).toBe('10.00');
    expect(out.taxAmount).toBe('12.60');
    expect(out.total).toBe('102.60');
  });

  it('treats a zero quantity line as zero, not an error in calc', () => {
    const out = calc(
      spec({ items: [{ description: 'a', qty: 0, uom: 'u', unitPrice: 50 }] }),
    );
    expect(out.lines[0]!.lineTotal).toBe('0.00');
  });

  it('treats a null unit price as zero and records it', () => {
    const out = calc(
      spec({ items: [{ description: 'a', qty: 2, uom: 'u', unitPrice: null }] }),
    );
    expect(out.lines[0]!.unitPrice).toBe('0.00');
    expect(out.lines[0]!.lineTotal).toBe('0.00');
  });

  it('defaults tax to 0 when not provided', () => {
    const out = calc(spec({ items: [{ description: 'a', qty: 1, uom: 'u', unitPrice: 10 }] }));
    expect(out.taxRate).toBe('0');
    expect(out.taxAmount).toBe('0.00');
    expect(out.total).toBe('10.00');
  });
});
