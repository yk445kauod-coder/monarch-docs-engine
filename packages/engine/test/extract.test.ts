import { describe, expect, it } from 'vitest';
import {
  ExtractError,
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
});
