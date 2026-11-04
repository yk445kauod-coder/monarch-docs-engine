import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { renderDeckPptx } from '../src/render_pptx.js';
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
    date: '2026-11-04',
    paymentTerms: 'دفع 50% مقدماً',
    ...over,
  });

const unzip = (bytes: Uint8Array) => unzipSync(bytes);
const xml = (zip: Record<string, Uint8Array>, path: string) => strFromU8(zip[path]);

describe('renderDeckPptx', () => {
  const bytes = renderDeckPptx(spec(), calc(spec()), brand);
  const zip = unzip(bytes);

  it('produces a zip with a PK signature', () => {
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });

  it('includes the required presentation parts', () => {
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'ppt/presentation.xml',
      'ppt/_rels/presentation.xml.rels',
      'ppt/theme/theme1.xml',
      'ppt/slideMasters/slideMaster1.xml',
      'ppt/slideLayouts/slideLayout1.xml',
    ]) {
      expect(zip[part], `missing ${part}`).toBeDefined();
    }
  });

  it('declares a content-type override for every slide it writes', () => {
    const types = xml(zip, '[Content_Types].xml');
    const slideParts = Object.keys(zip).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
    expect(slideParts.length).toBeGreaterThanOrEqual(3);
    for (const part of slideParts) {
      expect(types).toContain(`/${part}`);
    }
  });

  it('lists every slide in the presentation and its relationships', () => {
    const pres = xml(zip, 'ppt/presentation.xml');
    const rels = xml(zip, 'ppt/_rels/presentation.xml.rels');
    const count = Object.keys(zip).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).length;
    expect((pres.match(/<p:sldId /g) ?? []).length).toBe(count);
    expect((rels.match(/relationships\/slide"/g) ?? []).length).toBe(count);
  });

  it('applies the brand colours to the theme', () => {
    const theme = xml(zip, 'ppt/theme/theme1.xml');
    expect(theme).toContain('0B1B3A');
    expect(theme).toContain('F59E0B');
  });

  it('applies the chosen Arabic and Latin fonts to the theme', () => {
    const theme = xml(zip, 'ppt/theme/theme1.xml');
    expect(theme).toContain('typeface="cairo"');
    expect(theme).toContain('typeface="inter"');
  });

  it('marks Arabic paragraphs right-to-left', () => {
    const slide = xml(zip, 'ppt/slides/slide1.xml');
    expect(slide).toContain('rtl="1"');
  });

  it('renders the title on the cover slide', () => {
    expect(xml(zip, 'ppt/slides/slide1.xml')).toContain('عرض خدمات الصيانة');
  });

  it('puts the grand total on the closing slide', () => {
    const last = xml(zip, `ppt/slides/slide${Object.keys(zip).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).length}.xml`);
    expect(last).toContain('3850.00');
  });

  it('uses an English deck left-to-right', () => {
    const en = spec({ language: 'en', title: 'Maintenance services' });
    const enZip = unzip(renderDeckPptx(en, calc(en), brand));
    expect(xml(enZip, 'ppt/slides/slide1.xml')).not.toContain('rtl="1"');
  });

  it('derives an outline from the items when no slides were extracted', () => {
    const derived = unzip(renderDeckPptx(spec({ slides: [] }), calc(spec()), brand));
    const slides = Object.keys(derived).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
    // cover + scope + closing
    expect(slides.length).toBe(3);
    expect(xml(derived, 'ppt/slides/slide2.xml')).toContain('نطاق العمل');
  });

  it('uses the extracted outline when present', () => {
    const withOutline = spec({
      slides: [
        { title: 'لماذا نحن', bullets: ['خبرة 10 سنوات', 'فريق معتمد'], layout: 'bullets' },
        { title: 'شكراً', bullets: [], layout: 'closing' },
      ],
    });
    const z = unzip(renderDeckPptx(withOutline, calc(withOutline), brand));
    expect(xml(z, 'ppt/slides/slide2.xml')).toContain('لماذا نحن');
    expect(xml(z, 'ppt/slides/slide2.xml')).toContain('فريق معتمد');
  });

  it('escapes XML-special characters in content', () => {
    const risky = spec({ title: 'A & B <C>', client: { name: '"D"' } });
    const z = unzip(renderDeckPptx(risky, calc(risky), brand));
    const cover = xml(z, 'ppt/slides/slide1.xml');
    expect(cover).toContain('A &amp; B &lt;C&gt;');
    expect(cover).toContain('&quot;D&quot;');
  });
});
