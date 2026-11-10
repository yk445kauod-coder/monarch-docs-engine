import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { renderSheetXlsx } from '../src/render_xlsx.js';
import { calc } from '../src/calc.js';
import { BrandKitSchema, DocumentSpecSchema, type BrandKit } from '@monarch/schema';

const brand: BrandKit = BrandKitSchema.parse({
  name: 'Nour Trading',
  website: 'https://nour.example',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  latinFont: 'inter',
});

const spec = (over: Record<string, unknown> = {}) =>
  DocumentSpecSchema.parse({
    kind: 'sheet',
    title: 'عرض سعر',
    currency: 'EGP',
    language: 'ar',
    client: { name: 'شركة الأمل' },
    items: [
      { description: 'صيانة مكيفات', qty: 2, uom: 'وحدة', unitPrice: 1500 },
      { description: 'تركيب مروحة', qty: 1, uom: 'وحدة', unitPrice: 850 },
    ],
    serial: 'QT-2026-0001',
    ...over,
  });

const unzip = (bytes: Uint8Array) => unzipSync(bytes);
const xml = (zip: Record<string, Uint8Array>, path: string) => strFromU8(zip[path]);

describe('renderSheetXlsx', () => {
  const s = spec();
  const bytes = renderSheetXlsx(s, calc(s), brand);
  const zip = unzip(bytes);

  it('produces a zip with a PK signature', () => {
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });

  it('includes the required workbook parts', () => {
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]) {
      expect(zip[part], `missing ${part}`).toBeDefined();
    }
  });

  it('writes numbers as numbers, not text', () => {
    const sheet = xml(zip, 'xl/worksheets/sheet1.xml');
    expect(sheet).toMatch(/<c r="B2"><v>2<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="D2"[^>]*><v>1500<\/v><\/c>/);
  });

  it('writes line totals from the computed document', () => {
    const sheet = xml(zip, 'xl/worksheets/sheet1.xml');
    expect(sheet).toMatch(/<c r="E2"[^>]*><v>3000<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="E3"[^>]*><v>850<\/v><\/c>/);
  });

  it('adds a summary block with the grand total', () => {
    const sheet = xml(zip, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('3850');
  });

  it('marks Arabic sheets right-to-left', () => {
    expect(xml(zip, 'xl/worksheets/sheet1.xml')).toContain('rightToLeft="1"');
  });

  it('does not mark English sheets as right-to-left', () => {
    const en = spec({ language: 'en' });
    const z = unzip(renderSheetXlsx(en, calc(en), brand));
    expect(xml(z, 'xl/worksheets/sheet1.xml')).not.toContain('rightToLeft="1"');
  });

  it('names the sheets from the language', () => {
    const wb = xml(zip, 'xl/workbook.xml');
    expect(wb).toContain('بنود العرض');
    expect(wb).toContain('الملخص');
  });

  it('brands the header row with the primary colour', () => {
    const styles = xml(zip, 'xl/styles.xml');
    expect(styles).toContain('FF0B1B3A');
  });

  it('escapes XML-special characters in descriptions', () => {
    const risky = spec({ items: [{ description: 'A & B <x>', qty: 1, uom: 'وحدة', unitPrice: 10 }] });
    const z = unzip(renderSheetXlsx(risky, calc(risky), brand));
    expect(xml(z, 'xl/worksheets/sheet1.xml')).toContain('A &amp; B &lt;x&gt;');
  });

  it('adds paid and balance rows for invoices with a partial payment', () => {
    const inv = spec({ kind: 'invoice', amountPaid: 1000 });
    const z = unzip(renderSheetXlsx(inv, calc(inv), brand));
    const sheet = xml(z, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('المدفوع');
    expect(sheet).toContain('المتبقي');
  });

  it('omits paid/balance rows for quotes', () => {
    const z = unzip(renderSheetXlsx(spec(), calc(spec()), brand));
    expect(xml(z, 'xl/worksheets/sheet1.xml')).not.toContain('المتبقي');
  });

  it('records invoice due date and PO number on the summary sheet', () => {
    const inv = spec({ kind: 'invoice', dueDate: '2026-12-01', poNumber: 'PO-77' });
    const z = unzip(renderSheetXlsx(inv, calc(inv), brand));
    const meta = xml(z, 'xl/worksheets/sheet2.xml');
    expect(meta).toContain('2026-12-01');
    expect(meta).toContain('PO-77');
  });

  it('handles a very large item list (500 items)', () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
      description: `بند ${i + 1}`,
      qty: 2,
      uom: 'وحدة',
      unitPrice: 100 + i,
    }));
    const big = spec({ items });
    const z = unzip(renderSheetXlsx(big, calc(big), brand));
    expect(xml(z, 'xl/worksheets/sheet1.xml')).toContain('بند 500');
  });

  it('records the client name on the summary sheet', () => {
    expect(xml(zip, 'xl/worksheets/sheet2.xml')).toContain('شركة الأمل');
  });

  it('records the document date and serial on the summary sheet', () => {
    const dated = spec({ date: '2026-02-14', serial: 'QT-2026-0042' });
    const z = unzip(renderSheetXlsx(dated, calc(dated), brand));
    const meta = xml(z, 'xl/worksheets/sheet2.xml');
    expect(meta).toContain('2026-02-14');
    expect(meta).toContain('QT-2026-0042');
  });

  it('records the issuing company and its contact details', () => {
    const branded: BrandKit = BrandKitSchema.parse({
      name: 'Nour Trading',
      phone: '+201234567890',
      email: 'hi@nour.example',
      primaryColor: '#0B1B3A',
      accentColor: '#F59E0B',
    });
    const z = unzip(renderSheetXlsx(spec(), calc(spec()), branded));
    const meta = xml(z, 'xl/worksheets/sheet2.xml');
    expect(meta).toContain('Nour Trading');
    expect(meta).toContain('hi@nour.example');
  });

  it('records the client tax id when present', () => {
    const s = spec({ client: { name: 'شركة الأمل', taxId: 'C-555' } });
    const z = unzip(renderSheetXlsx(s, calc(s), brand));
    expect(xml(z, 'xl/worksheets/sheet2.xml')).toContain('C-555');
  });
});
