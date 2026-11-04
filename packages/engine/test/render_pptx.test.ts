import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { renderDeckPptx } from '../src/render_pptx.js';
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
    ...over,
  });

const design = (over: Record<string, unknown> = {}, rtl = true) =>
  composeDesign(ruleBasedDesigner(spec(over)), { rtl });

const unzip = (bytes: Uint8Array) => unzipSync(bytes);
const xml = (zip: Record<string, Uint8Array>, path: string) => strFromU8(zip[path]);
const slideParts = (zip: Record<string, Uint8Array>) =>
  Object.keys(zip).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));

describe('renderDeckPptx', () => {
  const bytes = renderDeckPptx(design(), brand);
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
    const parts = slideParts(zip);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    for (const part of parts) expect(types).toContain(`/${part}`);
  });

  it('lists every slide in the presentation and its relationships', () => {
    const pres = xml(zip, 'ppt/presentation.xml');
    const rels = xml(zip, 'ppt/_rels/presentation.xml.rels');
    const count = slideParts(zip).length;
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
    expect(theme).toContain('typeface="Cairo"');
    expect(theme).toContain('typeface="Inter"');
  });

  it('marks Arabic paragraphs right-to-left', () => {
    expect(xml(zip, 'ppt/slides/slide1.xml')).toContain('rtl="1"');
  });

  it('renders the document title on the cover', () => {
    expect(xml(zip, 'ppt/slides/slide1.xml')).toContain('عرض خدمات الصيانة');
  });

  it('sets a per-slide background colour', () => {
    // Cover uses the primary colour; content slides use the surface colour.
    expect(xml(zip, 'ppt/slides/slide1.xml')).toContain('0B1B3A');
  });

  it('uses an English deck left-to-right', () => {
    const en = composeDesign(ruleBasedDesigner(spec({ language: 'en' })), { rtl: false });
    const enZip = unzip(renderDeckPptx(en, brand));
    expect(xml(enZip, 'ppt/slides/slide1.xml')).not.toContain('rtl="1"');
  });

  it('honours a model plan: a corner decoration and a dark background', () => {
    const plan = DeckPlanSchema.parse({
      direction: 'bold',
      theme: { background: 'dark', decoration: 'corner' },
      slides: [
        { title: 'Pitch', layout: 'cover-hero', subtitle: 'Acme' },
        { title: 'Stats', layout: 'stats', pairs: [{ label: 'Years', value: '10' }] },
      ],
    });
    const z = unzip(renderDeckPptx(composeDesign(plan, { rtl: false }), brand));
    expect(xml(z, 'ppt/slides/slide1.xml')).toContain('name="Corner"');
    expect(xml(z, 'ppt/slides/slide2.xml')).toContain('name="Corner"');
    expect(xml(z, 'ppt/slides/slide2.xml')).toContain('10');
  });

  it('escapes XML-special characters in content', () => {
    const plan = DeckPlanSchema.parse({
      direction: 'minimal',
      slides: [{ title: 'A & B <C>', layout: 'cover-hero', subtitle: '"D"' }],
    });
    const z = unzip(renderDeckPptx(composeDesign(plan, { rtl: false }), brand));
    const cover = xml(z, 'ppt/slides/slide1.xml');
    expect(cover).toContain('A &amp; B &lt;C&gt;');
    expect(cover).toContain('&quot;D&quot;');
  });
});
