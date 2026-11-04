/**
 * Slide-deck renderer.
 *
 * Builds a PPTX (Open XML presentation) by hand with fflate. Hand-rolling it
 * keeps the dependency surface small and lets the brand kit drive fonts and
 * colours directly — including Arabic complex-script typefaces and RTL
 * paragraph direction, which most generators ignore.
 */
import { zipSync, strToU8 } from 'fflate';
import type { BrandKit, ComputedDoc, DocumentSpec, Slide } from '@monarch/schema';

const EMU_PER_INCH = 914400;
const SLIDE_W = Math.round(13.333 * EMU_PER_INCH);
const SLIDE_H = Math.round(7.5 * EMU_PER_INCH);

const xmlEscape = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const srgb = (hex: string): string => hex.replace('#', '').toUpperCase();

const LABELS = {
  ar: { total: 'الإجمالي', terms: 'شروط الدفع', date: 'التاريخ' },
  en: { total: 'Total', terms: 'Payment terms', date: 'Date' },
} as const;

interface RunOptions {
  size?: number;
  bold?: boolean;
  color?: string;
}

/** A text run with both Latin and complex-script typefaces set. */
function run(text: string, brand: BrandKit, rtl: boolean, opts: RunOptions = {}): string {
  const size = Math.round((opts.size ?? 20) * 100);
  const latin = brand.latinFont ? brand.latinFont : 'Inter';
  const cs = brand.arabicFont ? brand.arabicFont : latin;
  const fill = opts.color ? `<a:solidFill><a:srgbClr val="${srgb(opts.color)}"/></a:solidFill>` : '';
  return (
    `<a:r><a:rPr lang="${rtl ? 'ar-EG' : 'en-US'}" sz="${size}"${opts.bold ? ' b="1"' : ''}>` +
    fill +
    `<a:latin typeface="${xmlEscape(latin)}"/><a:cs typeface="${xmlEscape(cs)}"/>` +
    `</a:rPr><a:t>${xmlEscape(text)}</a:t></a:r>`
  );
}

/** A paragraph. RTL paragraphs set both alignment and the rtl flag. */
function para(brand: BrandKit, rtl: boolean, text: string, opts: RunOptions = {}, bullet = false): string {
  const attrs = [`${rtl ? 'rtl="1" algn="r"' : ''}`];
  if (bullet) attrs.push('marL="342900" indent="-342900"');
  const pPr = `<a:pPr ${attrs.filter(Boolean).join(' ')}>${bullet ? '<a:buChar char="•"/>' : '<a:buNone/>'}</a:pPr>`;
  return `<a:p>${pPr}${run(text, brand, rtl, opts)}</a:p>`;
}

interface ShapeOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  name: string;
  paragraphs: string;
  anchor?: 't' | 'ctr' | 'b';
}

function shape(id: number, opts: ShapeOptions): string {
  const fill = opts.fill
    ? `<a:solidFill><a:srgbClr val="${srgb(opts.fill)}"/></a:solidFill>`
    : '<a:noFill/>';
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(opts.name)}"/>` +
    `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${Math.round(opts.x)}" y="${Math.round(opts.y)}"/>` +
    `<a:ext cx="${Math.round(opts.w)}" cy="${Math.round(opts.h)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}<a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" anchor="${opts.anchor ?? 't'}"><a:normAutofit/></a:bodyPr>` +
    `<a:lstStyle/>${opts.paragraphs}</p:txBody></p:sp>`
  );
}

const SLIDE_HEADER =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
  '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const SLIDE_FOOTER = '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

function slideXml(body: string): string {
  return `${SLIDE_HEADER}${body}${SLIDE_FOOTER}`;
}

/** Cover slide: brand band, document title, client. */
function titleSlide(spec: DocumentSpec, brand: BrandKit): string {
  const rtl = spec.language === 'ar';
  const t = LABELS[spec.language];
  const body =
    shape(2, {
      name: 'Band',
      x: 0,
      y: 0,
      w: SLIDE_W,
      h: Math.round(0.6 * EMU_PER_INCH),
      fill: brand.primaryColor,
      paragraphs: '',
    }) +
    shape(3, {
      name: 'Brand',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(1.6 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(0.6 * EMU_PER_INCH),
      paragraphs: para(brand, rtl, brand.name, { size: 20, bold: true, color: brand.primaryColor }),
    }) +
    shape(4, {
      name: 'Title',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(2.4 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(1.4 * EMU_PER_INCH),
      paragraphs: para(brand, rtl, spec.title, { size: 40, bold: true, color: brand.primaryColor }),
    }) +
    shape(5, {
      name: 'Meta',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(4.0 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(0.9 * EMU_PER_INCH),
      paragraphs:
        para(brand, rtl, spec.client.name || '', { size: 18, color: brand.inkColor }) +
        para(brand, rtl, [spec.serial, spec.date ? `${t.date}: ${spec.date}` : ''].filter(Boolean).join('  ·  '), {
          size: 14,
          color: brand.inkColor,
        }),
    }) +
    shape(6, {
      name: 'Accent',
      x: 0,
      y: SLIDE_H - Math.round(0.35 * EMU_PER_INCH),
      w: SLIDE_W,
      h: Math.round(0.35 * EMU_PER_INCH),
      fill: brand.accentColor,
      paragraphs: '',
    });
  return slideXml(body);
}

/** Content slide: accent tab, title, bullets. */
function bulletsSlide(slide: Slide, index: number, brand: BrandKit, rtl: boolean): string {
  const body =
    shape(2, {
      name: 'Tab',
      x: 0,
      y: 0,
      w: Math.round(0.25 * EMU_PER_INCH),
      h: SLIDE_H,
      fill: brand.accentColor,
      paragraphs: '',
    }) +
    shape(3, {
      name: 'Title',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(0.7 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(1.0 * EMU_PER_INCH),
      paragraphs: para(brand, rtl, slide.title, { size: 30, bold: true, color: brand.primaryColor }),
    }) +
    shape(4, {
      name: 'Bullets',
      x: Math.round(0.9 * EMU_PER_INCH),
      y: Math.round(1.9 * EMU_PER_INCH),
      w: Math.round(11.5 * EMU_PER_INCH),
      h: Math.round(4.8 * EMU_PER_INCH),
      paragraphs: slide.bullets.map((b) => para(brand, rtl, b, { size: 18, color: brand.inkColor }, true)).join(''),
    }) +
    shape(5, {
      name: 'Page',
      x: Math.round(11.9 * EMU_PER_INCH),
      y: Math.round(6.7 * EMU_PER_INCH),
      w: Math.round(0.9 * EMU_PER_INCH),
      h: Math.round(0.4 * EMU_PER_INCH),
      paragraphs: para(brand, rtl, String(index), { size: 12, color: brand.accentColor }),
    });
  return slideXml(body);
}

/** Closing slide: the number that matters, plus payment terms. */
function closingSlide(spec: DocumentSpec, computed: ComputedDoc, brand: BrandKit): string {
  const rtl = spec.language === 'ar';
  const t = LABELS[spec.language];
  const body =
    shape(2, {
      name: 'Panel',
      x: 0,
      y: 0,
      w: SLIDE_W,
      h: SLIDE_H,
      fill: brand.primaryColor,
      paragraphs: '',
    }) +
    shape(3, {
      name: 'Label',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(2.2 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(0.6 * EMU_PER_INCH),
      paragraphs: para(brand, rtl, t.total, { size: 20, color: brand.accentColor }),
    }) +
    shape(4, {
      name: 'Total',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(2.8 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(1.6 * EMU_PER_INCH),
      paragraphs: para(brand, rtl, `${computed.total} ${spec.currency}`, { size: 54, bold: true, color: '#FFFFFF' }),
    }) +
    shape(5, {
      name: 'Terms',
      x: Math.round(0.7 * EMU_PER_INCH),
      y: Math.round(4.8 * EMU_PER_INCH),
      w: Math.round(11.9 * EMU_PER_INCH),
      h: Math.round(1.0 * EMU_PER_INCH),
      paragraphs:
        para(brand, rtl, brand.name, { size: 16, bold: true, color: '#FFFFFF' }) +
        (spec.paymentTerms ? para(brand, rtl, `${t.terms}: ${spec.paymentTerms}`, { size: 13, color: '#FFFFFF' }) : ''),
    });
  return slideXml(body);
}

/**
 * When the extractor produced no outline, derive one from the line items so a
 * deck is never empty. Three slides at most, so it stays readable.
 */
function outlineFromItems(spec: DocumentSpec): Slide[] {
  const rtl = spec.language === 'ar';
  const slides: Slide[] = [];
  if (spec.items.length > 0) {
    slides.push({
      title: rtl ? 'نطاق العمل' : 'Scope of work',
      bullets: spec.items.slice(0, 8).map((i) => `${i.description} — ${i.qty} ${i.uom}`),
      layout: 'bullets',
    });
  }
  if (spec.notes) slides.push({ title: rtl ? 'ملاحظات' : 'Notes', bullets: [spec.notes], layout: 'bullets' });
  return slides;
}

/**
 * Brand-locked slide deck. Pure: takes JSON + computed numbers + brand kit and
 * returns PPTX bytes.
 */
export function renderDeckPptx(spec: DocumentSpec, computed: ComputedDoc, brand: BrandKit): Uint8Array {
  const rtl = spec.language === 'ar';
  const outline = spec.slides.length > 0 ? spec.slides : outlineFromItems(spec);

  const slides = [titleSlide(spec, brand)];
  outline.forEach((s, i) => {
    if (s.layout === 'closing') slides.push(closingSlide(spec, computed, brand));
    else slides.push(bulletsSlide(s, i + 1, brand, rtl));
  });
  slides.push(closingSlide(spec, computed, brand));

  const files: Record<string, Uint8Array> = {};
  const put = (path: string, xml: string) => {
    files[path] = strToU8(xml);
  };

  put(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
      '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
      '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
      '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
      slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('') +
      '</Types>',
  );

  put(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
      '</Relationships>',
  );

  put(
    'ppt/presentation.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst>` +
      `<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="${SLIDE_H}" cy="${SLIDE_W}"/>` +
      '</p:presentation>',
  );

  put(
    'ppt/_rels/presentation.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
      slides.map((_, i) => `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${slides.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>` +
      '</Relationships>',
  );

  const themeFonts = {
    major: xmlEscape(brand.latinFont || 'Inter'),
    minor: xmlEscape(brand.latinFont || 'Inter'),
    cs: xmlEscape(brand.arabicFont || brand.latinFont || 'Inter'),
  };
  put(
    'ppt/theme/theme1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Monarch">' +
      '<a:themeElements><a:clrScheme name="Monarch">' +
      `<a:dk1><a:srgbClr val="${srgb(brand.inkColor)}"/></a:dk1>` +
      '<a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>' +
      `<a:dk2><a:srgbClr val="${srgb(brand.primaryColor)}"/></a:dk2>` +
      `<a:lt2><a:srgbClr val="${srgb(brand.surfaceColor)}"/></a:lt2>` +
      `<a:accent1><a:srgbClr val="${srgb(brand.primaryColor)}"/></a:accent1>` +
      `<a:accent2><a:srgbClr val="${srgb(brand.accentColor)}"/></a:accent2>` +
      `<a:accent3><a:srgbClr val="${srgb(brand.accentColor)}"/></a:accent3>` +
      `<a:accent4><a:srgbClr val="${srgb(brand.primaryColor)}"/></a:accent4>` +
      '<a:accent5><a:srgbClr val="666666"/></a:accent5><a:accent6><a:srgbClr val="999999"/></a:accent6>' +
      '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>' +
      '</a:clrScheme>' +
      '<a:fontScheme name="Monarch">' +
      `<a:majorFont><a:latin typeface="${themeFonts.major}"/><a:ea typeface=""/><a:cs typeface="${themeFonts.cs}"/></a:majorFont>` +
      `<a:minorFont><a:latin typeface="${themeFonts.minor}"/><a:ea typeface=""/><a:cs typeface="${themeFonts.cs}"/></a:minorFont>` +
      '</a:fontScheme>' +
      '<a:fmtScheme name="Monarch"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>' +
      '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>' +
      '<a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>' +
      '<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>' +
      '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle>' +
      '<a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
      '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>' +
      '</a:fmtScheme></a:themeElements></a:theme>',
  );

  put(
    'ppt/slideMasters/slideMaster1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>' +
      '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" ' +
      'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
      '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
      '<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>',
  );

  put(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
      '</Relationships>',
  );

  put(
    'ppt/slideLayouts/slideLayout1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">' +
      '<p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>' +
      '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>',
  );

  put(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
      '</Relationships>',
  );

  slides.forEach((xml, i) => {
    put(`ppt/slides/slide${i + 1}.xml`, xml);
    put(
      `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        '</Relationships>',
    );
  });

  return zipSync(files, { level: 6 });
}
