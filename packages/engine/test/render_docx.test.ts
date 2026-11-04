import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { renderQuoteDocx } from '../src/render_docx.js';
import { calc } from '../src/calc.js';
import type { BrandKit, DocumentSpec } from '@monarch/schema';

const brand: BrandKit = {
  name: 'شركة النور',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  fontFamily: 'Reem Kufi',
  templateId: 'professional',
};

const spec = (over: Partial<DocumentSpec> = {}): DocumentSpec => ({
  kind: 'quote',
  title: 'عرض سعر',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة النور' },
  items: [{ description: 'صيانة مكيفات', qty: 2, uom: 'وحدة', unitPrice: 100 }],
  taxRate: 14,
  paymentTerms: '50% مقدم',
  validityDays: 30,
  serial: 'QT-2026-0001',
  requirements: [],
  assumptions: [],
  ...over,
});

const docxAsText = async (bytes: Uint8Array): Promise<string> => {
  // A .docx is a zip; text lives in compressed XML, so assert on the zip
  // signature plus the uncompressed parts we can observe directly.
  return Buffer.from(bytes).toString('latin1');
};

describe('renderQuoteDocx', () => {
  it('returns a non-empty docx (PK zip signature)', async () => {
    const s = spec();
    const bytes = await renderQuoteDocx(s, calc(s), brand);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });

  it('produces identical document content for the same inputs', async () => {
    const s = spec();
    const a = await renderQuoteDocx(s, calc(s), brand);
    const b = await renderQuoteDocx(s, calc(s), brand);
    // Zip metadata carries timestamps, so compare the document body instead.
    const body = (bytes: Uint8Array): string => {
      const zip = unzipSync(bytes);
      return new TextDecoder().decode(zip['word/document.xml']);
    };
    expect(body(a)).toBe(body(b));
  });

  it('handles an empty item list without throwing', async () => {
    const s = spec({ items: [] });
    const bytes = await renderQuoteDocx(s, calc(s), brand);
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it('handles a very long unbreakable client name', async () => {
    const s = spec({ client: { name: 'A'.repeat(400) } });
    const bytes = await renderQuoteDocx(s, calc(s), brand);
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it('handles a missing client name', async () => {
    const s = spec({ client: { name: '' } });
    const bytes = await renderQuoteDocx(s, calc(s), brand);
    expect(await docxAsText(bytes)).toBeTypeOf('string');
  });

  it('renders an English document too', async () => {
    const s = spec({ language: 'en', title: 'Quotation', client: { name: 'Nour Co' } });
    const bytes = await renderQuoteDocx(s, calc(s), brand);
    expect(bytes.length).toBeGreaterThan(1000);
  });

  const part = (bytes: Uint8Array, name: string): string =>
    new TextDecoder().decode(unzipSync(bytes)[name] ?? new Uint8Array());

  it('writes a footer part with page numbering', async () => {
    const s = spec();
    const bytes = await renderQuoteDocx(s, calc(s), brand);
    const footer = part(bytes, 'word/footer1.xml');
    expect(footer).toContain('PAGE');
    expect(footer).toContain('NUMPAGES');
  });

  it('renders invoice-specific fields: due date, PO number, paid and balance', async () => {
    const s = spec({
      kind: 'invoice',
      serial: 'IV-2026-0001',
      dueDate: '2026-12-01',
      poNumber: 'PO-77',
      amountPaid: 50,
    });
    const body = part(await renderQuoteDocx(s, calc(s), brand), 'word/document.xml');
    expect(body).toContain('IV-2026-0001');
    expect(body).toContain('2026-12-01');
    expect(body).toContain('PO-77');
    expect(body).toContain('المدفوع');
    expect(body).toContain('المتبقي');
  });

  it('handles a very large item list (400 items)', async () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      description: `بند رقم ${i + 1} تفصيلي للاختبار`,
      qty: 2,
      uom: 'وحدة',
      unitPrice: 100 + i,
    }));
    const bytes = await renderQuoteDocx(spec({ items }), calc(spec({ items })), brand);
    expect(bytes.length).toBeGreaterThan(10000);
  });
});
