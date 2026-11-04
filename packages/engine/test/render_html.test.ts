import { describe, expect, it } from 'vitest';
import { renderDeckHtml } from '../src/render_html.js';
import { calc } from '../src/calc.js';
import { BrandKitSchema, DocumentSpecSchema, type BrandKit } from '@monarch/schema';

const brand: BrandKit = BrandKitSchema.parse({
  name: 'Nour Trading',
  primaryColor: '#0B1B3A',
  accentColor: '#F59E0B',
  inkColor: '#111827',
  surfaceColor: '#F8FAFC',
  arabicFont: 'cairo',
  latinFont: 'inter',
});

const spec = (over: Record<string, unknown> = {}) =>
  DocumentSpecSchema.parse({
    kind: 'slides',
    title: 'عرض خدمات الصيانة',
    currency: 'EGP',
    language: 'ar',
    client: { name: 'شركة الأمل' },
    items: [
      { description: 'صيانة مكيفات', qty: 2, uom: 'وحدة', unitPrice: 1500 },
      { description: 'تركيب مروحة', qty: 1, uom: 'وحدة', unitPrice: 850 },
    ],
    serial: 'QT-2026-0001',
    paymentTerms: 'دفع 50% مقدماً',
    ...over,
  });

const html = (s = spec()) => new TextDecoder().decode(renderDeckHtml(s, calc(s), brand));

describe('renderDeckHtml', () => {
  it('returns a complete html document', () => {
    const doc = html();
    expect(doc.startsWith('<!doctype html>')).toBe(true);
    expect(doc).toContain('</html>');
  });

  it('sets the document direction and language', () => {
    expect(html()).toContain('<html lang="ar" dir="rtl">');
    const en = spec({ language: 'en' });
    expect(html(en)).toContain('<html lang="en" dir="ltr">');
  });

  it('applies the brand colours as css variables', () => {
    const doc = html();
    expect(doc).toContain('--primary: #0B1B3A');
    expect(doc).toContain('--accent: #F59E0B');
  });

  it('applies the chosen fonts through a Google Fonts stylesheet', () => {
    const doc = html();
    expect(doc).toContain('fonts.googleapis.com');
    expect(doc).toContain('Cairo');
    expect(doc).toContain('Inter');
  });

  it('renders the cover title and the closing total', () => {
    const doc = html();
    expect(doc).toContain('عرض خدمات الصيانة');
    expect(doc).toContain('3850.00');
    expect(doc).toContain('EGP');
  });

  it('derives an outline when the spec has none', () => {
    expect(html()).toContain('نطاق العمل');
  });

  it('uses the extracted outline when present', () => {
    const s = spec({
      slides: [{ title: 'لماذا نحن', bullets: ['خبرة 10 سنوات', 'فريق معتمد'], layout: 'bullets' }],
    });
    const doc = html(s);
    expect(doc).toContain('لماذا نحن');
    expect(doc).toContain('فريق معتمد');
  });

  it('escapes html-special characters in content', () => {
    const s = spec({ title: 'A & B <script>alert(1)</script>', client: { name: '"Q"' } });
    const doc = html(s);
    expect(doc).toContain('A &amp; B &lt;script&gt;');
    expect(doc).not.toContain('<script>alert(1)</script>');
    expect(doc).toContain('&quot;Q&quot;');
  });

  it('includes navigation only when interactive', () => {
    expect(html()).toContain('id="next"');
    const staticDeck = new TextDecoder().decode(renderDeckHtml(spec(), calc(spec()), brand, { interactive: false }));
    expect(staticDeck).not.toContain('id="next"');
  });

  it('accepts a caller-supplied fonts url', () => {
    const doc = new TextDecoder().decode(
      renderDeckHtml(spec(), calc(spec()), brand, { fontsUrl: 'https://fonts.example/x.css' }),
    );
    expect(doc).toContain('https://fonts.example/x.css');
  });

  it('includes print styles so it can be exported to PDF', () => {
    expect(html()).toContain('@media print');
  });
});
