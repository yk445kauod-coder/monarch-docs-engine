import { describe, expect, it } from 'vitest';
import {
  ExtractError,
  clientFromText,
  extractDocument,
  ruleBasedProvider,
  type ExtractInput,
  type ExtractProvider,
} from '../src/extract.js';

const input: ExtractInput = {
  kind: 'quote',
  language: 'ar',
  currency: 'EGP',
  text: 'عرض سعر لشركة النور: صيانة مكيفات عدد 2 بسعر 100 للوحدة',
};

describe('extractDocument', () => {
  it('parses a valid provider response into a DocumentSpec', async () => {
    const provider: ExtractProvider = {
      name: 'stub',
      async extract() {
        return {
          kind: 'quote',
          title: 'عرض سعر',
          currency: 'EGP',
          language: 'ar',
          client: { name: 'شركة النور' },
          items: [{ description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 100 }],
        };
      },
    };
    const spec = await extractDocument(input, provider);
    expect(spec.client.name).toBe('شركة النور');
    expect(spec.items).toHaveLength(1);
    expect(spec.requirements).toEqual([]);
  });

  it('throws ExtractError when the provider returns a malformed payload', async () => {
    const provider: ExtractProvider = {
      name: 'bad',
      async extract() {
        return { kind: 'quote', items: 'not-an-array' };
      },
    };
    await expect(extractDocument(input, provider)).rejects.toBeInstanceOf(ExtractError);
  });

  it('keeps invoice fields through the whitelist', async () => {
    const provider: ExtractProvider = {
      name: 'invoice',
      async extract() {
        return {
          kind: 'invoice',
          title: 'فاتورة',
          currency: 'EGP',
          language: 'ar',
          client: { name: 'شركة الأمل' },
          items: [{ description: 'صيانة', qty: 1, uom: 'وحدة', unitPrice: 1000 }],
          dueDate: '2026-12-01',
          poNumber: 'PO-77',
          amountPaid: 250,
        };
      },
    };
    const spec = await extractDocument(input, provider);
    expect(spec.kind).toBe('invoice');
    expect(spec.dueDate).toBe('2026-12-01');
    expect(spec.poNumber).toBe('PO-77');
    expect(spec.amountPaid).toBe(250);
  });

  it('throws ExtractError when the provider itself throws', async () => {
    const provider: ExtractProvider = {
      name: 'boom',
      async extract() {
        throw new Error('network down');
      },
    };
    await expect(extractDocument(input, provider)).rejects.toBeInstanceOf(ExtractError);
  });

  it('never accepts totals from the provider (spec has no total field)', async () => {
    const provider: ExtractProvider = {
      name: 'sneaky',
      async extract() {
        return {
          kind: 'quote',
          title: 't',
          currency: 'EGP',
          language: 'ar',
          client: { name: 'c' },
          items: [{ description: 'x', qty: 1, uom: 'u', unitPrice: 10 }],
          total: 999,
        };
      },
    };
    const spec = await extractDocument(input, provider);
    expect((spec as Record<string, unknown>).total).toBeUndefined();
  });
});

describe('ruleBasedProvider', () => {
  it('extracts quantity and price pairs from plain text', async () => {
    const spec = await extractDocument(input, ruleBasedProvider);
    expect(spec.items.length).toBeGreaterThan(0);
    expect(spec.client.name).toBeTruthy();
  });

  it('always returns a schema-valid spec for empty input', async () => {
    const spec = await extractDocument({ ...input, text: '' }, ruleBasedProvider);
    expect(spec.kind).toBe('quote');
    expect(spec.items).toEqual([]);
  });

  it('reads a quantity and a unit price from a multi-line arabic quote', async () => {
    const spec = await extractDocument(
      {
        ...input,
        text: [
          'عرض سعر لشركة الأمل',
          'صيانة مكيفات سبليت 2 وحدة بسعر 1500 للوحدة',
          'تركيب مروحة سقف 1 وحدة بسعر 850',
          'ضريبة 14%',
        ].join('\n'),
      },
      ruleBasedProvider,
    );
    expect(spec.items).toHaveLength(2);
    expect(spec.items[0].qty).toBe(2);
    expect(spec.items[0].unitPrice).toBe(1500);
    expect(spec.items[1].qty).toBe(1);
    expect(spec.items[1].unitPrice).toBe(850);
    expect(spec.taxRate).toBe(14);
  });

  it('reads arabic-indic digits', async () => {
    const spec = await extractDocument(
      { ...input, text: 'صيانة مصعد ٣ وحدات بسعر ٢٥٠٠' },
      ruleBasedProvider,
    );
    expect(spec.items[0].qty).toBe(3);
    expect(spec.items[0].unitPrice).toBe(2500);
  });

  it('treats a single number on a line as a unit price with quantity one', async () => {
    const spec = await extractDocument(
      { ...input, text: 'استشارة هندسية 5000' },
      ruleBasedProvider,
    );
    expect(spec.items[0].qty).toBe(1);
    expect(spec.items[0].unitPrice).toBe(5000);
  });

  it('picks up a discount percentage', async () => {
    const spec = await extractDocument(
      { ...input, text: 'خدمة تركيب 1 وحدة بسعر 900\nخصم 10%' },
      ruleBasedProvider,
    );
    expect(spec.discount).toBe(10);
    expect(spec.items).toHaveLength(1);
  });

  it('records a declared total instead of turning it into an item', async () => {
    const spec = await extractDocument(
      { ...input, text: 'صيانة 1 وحدة بسعر 100\nالإجمالي 114' },
      ruleBasedProvider,
    );
    expect(spec.declaredTotal).toBe(114);
    expect(spec.items).toHaveLength(1);
  });

  it('detects the unit of measure from the line', async () => {
    const spec = await extractDocument(
      { ...input, text: 'دعم فني 10 ساعات بسعر 200' },
      ruleBasedProvider,
    );
    expect(spec.items[0].uom).toBe('ساعة');
    expect(spec.items[0].qty).toBe(10);
  });

  it('explains itself when it finds no items', async () => {
    const spec = await extractDocument(
      { ...input, text: 'محتاج عرض سعر للصيانة' },
      ruleBasedProvider,
    );
    expect(spec.items).toEqual([]);
    expect(spec.assumptions.length).toBeGreaterThan(0);
  });

  it('merges a labelled block into one item', async () => {
    const spec = await extractDocument(
      {
        ...input,
        text: ['عرض سعر لشركة النور', 'بند: صيانة مكيفات', 'الكمية: 2', 'السعر: 500', 'ضريبة 14%'].join('\n'),
      },
      ruleBasedProvider,
    );
    expect(spec.items).toHaveLength(1);
    expect(spec.items[0].description).toBe('صيانة مكيفات');
    expect(spec.items[0].qty).toBe(2);
    expect(spec.items[0].unitPrice).toBe(500);
    expect(spec.taxRate).toBe(14);
  });

  it('keeps a plain line intact when it already names the item', async () => {
    const spec = await extractDocument(
      { ...input, text: 'استشارة هندسية 5000' },
      ruleBasedProvider,
    );
    expect(spec.items).toHaveLength(1);
    expect(spec.items[0].description).toContain('استشارة');
  });

  it('reads a CSV export with a header row', async () => {
    const spec = await extractDocument(
      {
        ...input,
        text: ['البند,الكمية,السعر', 'صيانة مكيفات,2,500', 'تركيب مروحة,1,850'].join('\n'),
      },
      ruleBasedProvider,
    );
    expect(spec.items).toHaveLength(2);
    expect(spec.items[0]).toMatchObject({ description: 'صيانة مكيفات', qty: 2, unitPrice: 500 });
    expect(spec.items[1]).toMatchObject({ description: 'تركيب مروحة', qty: 1, unitPrice: 850 });
  });

  it('reads the client name from a sentence that ends with a colon', async () => {
    const spec = await extractDocument(
      { ...input, text: 'عرض سعر لشركة النيل للمقاولات:\n- كاميرا 4K بسعر 3500 للواحدة، الكمية 12' },
      ruleBasedProvider,
    );
    expect(spec.client.name).toBe('النيل للمقاولات');
  });

  it('drops trailing punctuation from a client name', async () => {
    const spec = await extractDocument(
      { ...input, text: 'العميل: شركة الأمل.' },
      ruleBasedProvider,
    );
    expect(spec.client.name).toBe('شركة الأمل');
  });
});

describe('clientFromText', () => {
  it('reads an explicit labelled client', () => {
    expect(clientFromText('العميل: شركة النيل للمقاولات')).toBe('شركة النيل للمقاولات');
  });

  it('reads a client inside a sentence', () => {
    expect(clientFromText('عرض سعر لشركة النيل للمقاولات:')).toBe('النيل للمقاولات');
  });

  it('returns undefined when no client is stated', () => {
    expect(clientFromText('صيانة مكيفات 2 وحدة بسعر 500')).toBeUndefined();
  });
});

describe('extractDocument client backfill', () => {
  it('fills a missing client name from the raw text when the model omits it', async () => {
    const provider: ExtractProvider = {
      name: 'forgetful',
      async extract() {
        return {
          kind: 'quote',
          title: 'عرض سعر',
          currency: 'EGP',
          language: 'ar',
          client: { name: '' },
          items: [{ description: 'كاميرا', qty: 12, uom: 'وحدة', unitPrice: 3500 }],
        };
      },
    };
    const spec = await extractDocument(
      { ...input, text: 'عرض سعر لشركة النيل للمقاولات:\nكاميرا 12 بسعر 3500' },
      provider,
    );
    expect(spec.client.name).toBe('النيل للمقاولات');
  });

  it('never overwrites a client the model did return', async () => {
    const provider: ExtractProvider = {
      name: 'ok',
      async extract() {
        return {
          kind: 'quote',
          title: 't',
          currency: 'EGP',
          language: 'ar',
          client: { name: 'شركة الأمل' },
          items: [{ description: 'x', qty: 1, uom: 'u', unitPrice: 10 }],
        };
      },
    };
    const spec = await extractDocument(
      { ...input, text: 'عرض سعر لشركة النيل للمقاولات' },
      provider,
    );
    expect(spec.client.name).toBe('شركة الأمل');
  });
});
