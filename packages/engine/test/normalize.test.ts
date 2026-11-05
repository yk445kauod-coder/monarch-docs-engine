import { describe, expect, it } from 'vitest';
import { normalizeSpec } from '../src/normalize.js';
import type { ExtractInput } from '../src/extract.js';

const input: ExtractInput = {
  kind: 'quote',
  language: 'ar',
  currency: 'EGP',
  text: 'عرض سعر',
};

describe('normalizeSpec', () => {
  it('maps variant field names onto the canonical shape', () => {
    const out = normalizeSpec(
      {
        subject: 'عرض صيانة',
        customer: 'شركة الأمل',
        items: [
          { name: 'مكيفات سبليت', quantity: '3', unit: 'وحدة', price: '1500', taxPercent: 14, discountPercent: 5 },
        ],
      },
      input,
    );
    expect(out.title).toBe('عرض صيانة');
    expect(out.client).toMatchObject({ name: 'شركة الأمل' });
    expect(out.items).toEqual([
      expect.objectContaining({ description: 'مكيفات سبليت', qty: 3, uom: 'وحدة', unitPrice: 1500 }),
    ]);
    expect(out.taxRate).toBe(14);
    expect(out.discount).toBe(5);
  });

  it('coerces Arabic digits and thousands separators', () => {
    const out = normalizeSpec(
      { items: [{ description: 'بند', qty: '٢', unitPrice: '1,500.50' }] },
      input,
    );
    expect(out.items).toEqual([expect.objectContaining({ qty: 2, unitPrice: 1500.5 })]);
  });

  it('accepts a bare string client and defaults the unit', () => {
    const out = normalizeSpec({ client: 'شركة النور', items: [{ description: 'خدمة' }] }, input);
    expect(out.client).toMatchObject({ name: 'شركة النور' });
    expect(out.items).toEqual([expect.objectContaining({ description: 'خدمة', qty: 1, uom: 'وحدة' })]);
  });

  it('keeps an explicitly null price as null rather than zero', () => {
    const out = normalizeSpec({ items: [{ description: 'بند بلا سعر', qty: 1 }] }, input);
    expect((out.items as Record<string, unknown>[])[0].unitPrice).toBeNull();
  });

  it('fills a kind-appropriate default title when the model omits one', () => {
    expect(normalizeSpec({ items: [] }, input).title).toBe('عرض سعر');
    expect(normalizeSpec({ items: [] }, { ...input, kind: 'invoice' }).title).toBe('فاتورة');
  });

  it('drops items with no usable description', () => {
    const out = normalizeSpec({ items: [{ qty: 2 }, 'خدمة تركيب'] }, input);
    expect(out.items).toEqual([expect.objectContaining({ description: 'خدمة تركيب' })]);
  });

  it('normalizes requirement and slide variants', () => {
    const out = normalizeSpec(
      {
        requirements: ['بند مطلوب', { requirement: 'بند آخر' }],
        slides: [{ heading: 'المقدمة', bullets: ['أ', 'ب'] }],
      },
      { ...input, kind: 'slides' },
    );
    expect(out.requirements).toEqual([{ text: 'بند مطلوب' }, { text: 'بند آخر' }]);
    expect(out.slides).toEqual([
      expect.objectContaining({ title: 'المقدمة', bullets: ['أ', 'ب'], layout: 'bullets' }),
    ]);
  });
});
