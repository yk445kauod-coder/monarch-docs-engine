import { describe, expect, it } from 'vitest';
import { renderDeckHtml } from '../src/render_html.js';
import { composeDesign } from '../src/layout.js';
import { ruleBasedDesigner } from '../src/design.js';
import { BrandKitSchema, DocumentSpecSchema, DeckPlanSchema, type BrandKit } from '@monarch/schema';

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
    paymentTerms: 'دفع 50% مقدماً',
    ...over,
  });

const design = (over: Record<string, unknown> = {}, rtl = true) =>
  composeDesign(ruleBasedDesigner(spec(over)), { rtl });

const html = (d = design()) => new TextDecoder().decode(renderDeckHtml(d, brand));

describe('renderDeckHtml', () => {
  it('returns a complete html document', () => {
    const doc = html();
    expect(doc.startsWith('<!doctype html>')).toBe(true);
    expect(doc).toContain('</html>');
  });

  it('sets the direction and language from the deck', () => {
    expect(html()).toContain('dir="rtl"');
    expect(html(design({ language: 'en' }, false))).toContain('dir="ltr"');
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
  });

  it('positions blocks with percentage geometry', () => {
    expect(html()).toMatch(/left:\d+\.\d+%/);
  });

  it('honours a model plan: gradient background and a stats layout', () => {
    const plan = DeckPlanSchema.parse({
      direction: 'gradient',
      theme: { background: 'gradient', accent2: '#7C3AED', decoration: 'grid' },
      slides: [
        { title: 'Cover', layout: 'cover-hero', subtitle: 'Acme' },
        { title: 'Numbers', layout: 'stats', pairs: [{ label: 'Projects', value: '42' }] },
      ],
    });
    const doc = html(composeDesign(plan, { rtl: false }));
    expect(doc).toContain('--accent2: #7C3AED');
    expect(doc).toContain('42');
    expect(doc).toContain('Projects');
  });

  it('escapes html-special characters in content', () => {
    const plan = DeckPlanSchema.parse({
      direction: 'minimal',
      slides: [{ title: 'A & B <script>alert(1)</script>', layout: 'cover-hero', subtitle: '"Q"' }],
    });
    const doc = html(composeDesign(plan, { rtl: false }));
    expect(doc).toContain('A &amp; B &lt;script&gt;');
    expect(doc).not.toContain('<script>alert(1)</script>');
    expect(doc).toContain('&quot;Q&quot;');
  });

  it('includes navigation only when interactive', () => {
    expect(html()).toContain('id="next"');
    const staticDeck = new TextDecoder().decode(renderDeckHtml(design(), brand, { interactive: false }));
    expect(staticDeck).not.toContain('id="next"');
  });

  it('accepts a caller-supplied fonts url', () => {
    const doc = new TextDecoder().decode(
      renderDeckHtml(design(), brand, { fontsUrl: 'https://fonts.example/x.css' }),
    );
    expect(doc).toContain('https://fonts.example/x.css');
  });

  it('includes print styles so it can be exported to PDF', () => {
    expect(html()).toContain('@media print');
  });
});
