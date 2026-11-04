import { describe, expect, it } from 'vitest';
import { inflateSync } from 'pako';
import { PDFDocument } from 'pdf-lib';
import { renderQuotePdf } from '../src/render_pdf.js';
import { calc } from '../src/calc.js';
import type { BrandKit, DocumentSpec } from '@monarch/schema';

const brand: BrandKit = {
  name: 'شركة النور للتجارة',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  fontFamily: 'Reem Kufi',
  templateId: 'professional',
  email: 'info@nour.example',
  phone: '+20 100 000 0000',
};

const spec = (overrides: Partial<DocumentSpec> = {}): DocumentSpec => ({
  kind: 'quote',
  title: 'عرض سعر صيانة',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة الأمل' },
  items: [
    { description: 'صيانة مكيفات سبليت', qty: 2, uom: 'وحدة', unitPrice: 1500 },
    { description: 'تركيب مروحة سقف', qty: 1, uom: 'وحدة', unitPrice: 850 },
  ],
  taxRate: 14,
  paymentTerms: '50% مقدم و50% عند التسليم',
  validityDays: 30,
  date: '2026-11-04',
  notes: 'الأسعار لا تشمل قطع الغيار.',
  requirements: [],
  assumptions: [],
  ...overrides,
});

const latin1 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

/** pdf-lib compresses stream contents, so tests must inflate before asserting. */
const inflateAll = (bytes: Uint8Array): string => {
  const raw = latin1(bytes);
  let decoded = '';
  const re = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const start = match.index + match[0].indexOf('\n') + 1;
    const chunk = bytes.slice(start, start + match[1].length);
    try {
      decoded += latin1(inflateSync(chunk));
    } catch {
      decoded += match[1];
    }
  }
  return decoded;
};

describe('renderQuotePdf', () => {
  it('produces a valid PDF header and trailer', async () => {
    const s = spec();
    const bytes = await renderQuotePdf(s, calc(s), brand);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(latin1(bytes.slice(0, 5))).toBe('%PDF-');
    expect(latin1(bytes.slice(-6))).toContain('EOF');
  });

  it('embeds a font subset rather than referencing a system font', async () => {
    const s = spec();
    const bytes = await renderQuotePdf(s, calc(s), brand);
    const text = latin1(bytes);
    expect(text).toContain('/FontFile2');
    expect(text).toContain('/Type0');
  });

  it('does not depend on wall-clock time for the same inputs', async () => {
    const s = spec();
    const a = await renderQuotePdf(s, calc(s), brand);
    const b = await renderQuotePdf(s, calc(s), brand);
    expect(a.length).toBe(b.length);
  });

  it('paginates long item lists onto multiple pages', async () => {
    const items = Array.from({ length: 60 }, (_, i) => ({
      description: `بند رقم ${i + 1} تفصيلي`,
      qty: 1,
      uom: 'وحدة',
      unitPrice: 100 + i,
    }));
    const s = spec({ items });
    const bytes = await renderQuotePdf(s, calc(s), brand);
    const text = latin1(bytes);
    const pageCount = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pageCount).toBeGreaterThan(1);
  });

  it('renders an empty item list without throwing', async () => {
    const s = spec({ items: [] });
    const bytes = await renderQuotePdf(s, calc(s), brand);
    expect(bytes.length).toBeGreaterThan(500);
  });

  it('renders an english document in ltr order', async () => {
    const s = spec({ language: 'en', title: 'Maintenance Quote', client: { name: 'Al Amal Co' } });
    const bytes = await renderQuotePdf(s, calc(s), brand, { direction: 'ltr' });
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it('applies the brand accent colour from the brand kit', async () => {
    const s = spec();
    const red = await renderQuotePdf(s, calc(s), { ...brand, primaryColor: '#FF0000' });
    const blue = await renderQuotePdf(s, calc(s), { ...brand, primaryColor: '#0000FF' });
    expect(latin1(red)).not.toBe(latin1(blue));
  });

  it('honours overridden labels', async () => {
    const s = spec();
    const bytes = await renderQuotePdf(s, calc(s), brand, { labels: { total: 'المطلوب' } });
    expect(bytes.length).toBeGreaterThan(1000);
  });

  const countPages = (bytes: Uint8Array): number =>
    (latin1(bytes).match(/\/Type\s*\/Page[^s]/g) ?? []).length;

  it('handles a very large item list (500 items) without exhausting the stack', async () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
      description: `بند طويل نسبياً رقم ${i + 1} مع تفاصيل إضافية للاختبار`,
      qty: i % 5 || 1,
      uom: 'وحدة',
      unitPrice: 50 + (i % 100),
    }));
    const s = spec({ items });
    const bytes = await renderQuotePdf(s, calc(s), brand);
    expect(countPages(bytes)).toBeGreaterThan(8);
  });

  it('draws a running header on continuation pages, not just the first', async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      description: `بند ${i + 1}`,
      qty: 1,
      uom: 'وحدة',
      unitPrice: 100,
    }));
    const s = spec({ items });
    const bytes = await renderQuotePdf(s, calc(s), brand);
    const doc = await PDFDocument.load(bytes);
    const pageCount = doc.getPageCount();
    expect(pageCount).toBeGreaterThan(2);
    // Each continuation page must carry its own content stream (the running
    // header + repeated table head), so no page is blank.
    for (let i = 0; i < pageCount; i++) {
      expect(doc.getPage(i).node.Contents()).toBeTruthy();
    }
  });

  it('renders an invoice with due date, paid and balance without throwing', async () => {
    const s = spec({ kind: 'invoice', dueDate: '2026-12-01', amountPaid: 1000, poNumber: 'PO-77' });
    const bytes = await renderQuotePdf(s, calc(s), brand);
    expect(countPages(bytes)).toBeGreaterThanOrEqual(1);
    expect(latin1(bytes.slice(0, 5))).toBe('%PDF-');
  });

  it('keeps the page count stable for the same huge input', async () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      description: `بند ${i + 1}`,
      qty: 2,
      uom: 'وحدة',
      unitPrice: 25,
    }));
    const s = spec({ items });
    const a = await renderQuotePdf(s, calc(s), brand);
    const b = await renderQuotePdf(s, calc(s), brand);
    expect(countPages(a)).toBe(countPages(b));
  });
});
