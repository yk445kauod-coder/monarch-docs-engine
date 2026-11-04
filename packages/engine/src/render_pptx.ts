/**
 * Slide-deck renderer.
 *
 * Renders the neutral slide model produced by the layout engine, so the deck
 * follows the AI design plan rather than a fixed template. Hand-rolling the
 * Open XML keeps the dependency surface small and lets the brand kit drive
 * fonts and colours directly — including Arabic complex-script typefaces and
 * RTL paragraph direction.
 */
import { zipSync, strToU8 } from 'fflate';
import { fontStack } from '@monarch/schema';
import type { BrandKit, ColorRole, DeckDesign, SlideBlock, TextBlock } from '@monarch/schema';
import { SLIDE_SIZE } from './layout.js';

const EMU_PER_POINT = 12700;
const SLIDE_W = Math.round(SLIDE_SIZE.width * EMU_PER_POINT);
const SLIDE_H = Math.round(SLIDE_SIZE.height * EMU_PER_POINT);

const xmlEscape = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const srgb = (hex: string): string => hex.replace('#', '').toUpperCase();

const latinFace = (brand: BrandKit) => fontStack(brand.latinFont, 'latin').split(',')[0]?.trim() ?? '';
const arabicFace = (brand: BrandKit) => fontStack(brand.arabicFont, 'arabic').split(',')[0]?.trim() ?? '';

/** Resolve a colour role against the brand kit and the plan's theme tokens. */
function resolve(role: ColorRole, brand: BrandKit, design: DeckDesign): string {
  switch (role) {
    case 'primary':
      return brand.primaryColor;
    case 'accent':
      return brand.accentColor;
    case 'accent2':
      return design.theme.accent2 ?? brand.accentColor;
    case 'ink':
      return brand.inkColor;
    case 'surface':
      return design.theme.surface ?? brand.surfaceColor;
    case 'white':
    default:
      return '#FFFFFF';
  }
}

function paragraph(block: TextBlock, brand: BrandKit, design: DeckDesign): string {
  const align =
    block.align === 'center' ? 'ctr' : block.align === 'end' ? (block.rtl ? 'l' : 'r') : block.rtl ? 'r' : 'l';
  const bullet = block.bullet ? ' marL="228600" indent="-228600"' : '';
  const pPr =
    `<a:pPr${block.rtl ? ' rtl="1"' : ''} algn="${align}"${bullet}>` +
    (block.bullet ? '<a:buChar char="•"/>' : '<a:buNone/>') +
    '</a:pPr>';
  const size = Math.round(block.size * 100);
  const rPr =
    `<a:rPr lang="${block.rtl ? 'ar-EG' : 'en-US'}" sz="${size}"${block.weight >= 600 ? ' b="1"' : ''}>` +
    `<a:solidFill><a:srgbClr val="${srgb(resolve(block.colorRole, brand, design))}"/></a:solidFill>` +
    `<a:latin typeface="${xmlEscape(latinFace(brand))}"/><a:cs typeface="${xmlEscape(arabicFace(brand))}"/>` +
    '</a:rPr>';
  return `<a:p>${pPr}<a:r>${rPr}<a:t>${xmlEscape(block.text)}</a:t></a:r></a:p>`;
}

function shape(
  id: number,
  opts: {
    x: number; y: number; w: number; h: number;
    fill?: string; line?: string; name: string; paragraphs: string; anchor?: 't' | 'ctr' | 'b';
  },
): string {
  const fill = opts.fill
    ? `<a:solidFill><a:srgbClr val="${srgb(opts.fill)}"/></a:solidFill>`
    : '<a:noFill/>';
  const line = opts.line
    ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${srgb(opts.line)}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(opts.name)}"/>` +
    `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${Math.round(opts.x * EMU_PER_POINT)}" y="${Math.round(opts.y * EMU_PER_POINT)}"/>` +
    `<a:ext cx="${Math.round(opts.w * EMU_PER_POINT)}" cy="${Math.round(opts.h * EMU_PER_POINT)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}${line}</p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" anchor="${opts.anchor ?? 't'}"><a:normAutofit/></a:bodyPr>` +
    `<a:lstStyle/>${opts.paragraphs}</p:txBody></p:sp>`
  );
}

const SLIDE_HEADER =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="BGCOLOR"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
  '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
  '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const SLIDE_FOOTER = '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

/** Decorative chrome driven by the plan's decoration token. */
function decoration(design: DeckDesign, brand: BrandKit, first: boolean): string {
  const mode = design.theme.decoration;
  if (mode === 'none') return '';
  if (mode === 'corner') {
    return shape(90, {
      name: 'Corner', x: SLIDE_SIZE.width - 130, y: 0, w: 130, h: 130,
      fill: brand.accentColor, paragraphs: '',
    });
  }
  if (mode === 'grid') {
    const lines: string[] = [];
    for (let i = 1; i < 4; i++) {
      lines.push(
        shape(90 + i, {
          name: `Grid${i}`, x: (SLIDE_SIZE.width / 4) * i, y: 0, w: 1, h: SLIDE_SIZE.height,
          fill: brand.surfaceColor, paragraphs: '',
        }),
      );
    }
    return lines.join('');
  }
  // bar / tab: a thin brand rule along the top edge.
  return shape(90, {
    name: 'TopBar', x: 0, y: 0, w: SLIDE_SIZE.width, h: first ? 9 : 5,
    fill: first ? brand.accentColor : brand.primaryColor, paragraphs: '',
  });
}

/** Render one laid-out slide to Open XML. */
function slideXml(
  blocks: SlideBlock[],
  background: ColorRole,
  design: DeckDesign,
  brand: BrandKit,
  index: number,
): string {
  const parts: string[] = [decoration(design, brand, index === 0)];
  let id = 2;
  for (const block of blocks) {
    if (block.kind === 'rule') {
      parts.push(
        shape(id++, {
          name: 'Rule', x: block.block.x, y: block.block.y, w: block.block.w,
          h: Math.max(block.thickness, 1), fill: resolve(block.colorRole, brand, design), paragraphs: '',
        }),
      );
    } else if (block.kind === 'panel') {
      parts.push(
        shape(id++, {
          name: 'Panel', x: block.block.x, y: block.block.y, w: block.block.w, h: block.block.h,
          fill: resolve(block.fillRole, brand, design), paragraphs: '',
        }),
      );
      // Panel text is drawn as its own shape, in document order, so it sits on top.
      for (const child of block.children) {
        parts.push(
          shape(id++, {
            name: 'PanelText', x: child.block.x, y: child.block.y, w: child.block.w, h: child.block.h,
            paragraphs: paragraph(child, brand, design), anchor: 'ctr',
          }),
        );
      }
    } else if (block.kind === 'image') {
      parts.push(
        shape(id++, {
          name: 'Image', x: block.block.x, y: block.block.y, w: block.block.w, h: block.block.h,
          fill: design.theme.surface ?? brand.surfaceColor, line: brand.primaryColor, paragraphs: '',
        }),
      );
    } else {
      parts.push(
        shape(id++, {
          name: 'Text', x: block.block.x, y: block.block.y, w: block.block.w, h: block.block.h,
          paragraphs: paragraph(block, brand, design), anchor: block.size >= 30 ? 'ctr' : 't',
        }),
      );
    }
  }
  const bg = resolve(background, brand, design);
  return `${SLIDE_HEADER.replace('BGCOLOR', srgb(bg))}${parts.join('')}${SLIDE_FOOTER}`;
}

/** Build the PPTX package. */
export function renderDeckPptx(design: DeckDesign, brand: BrandKit): Uint8Array {
  const slides = design.slides.map((s, i) => slideXml(s.blocks, s.background, design, brand, i));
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
      '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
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
      `<a:accent3><a:srgbClr val="${srgb(design.theme.accent2 ?? brand.accentColor)}"/></a:accent3>` +
      `<a:accent4><a:srgbClr val="${srgb(brand.primaryColor)}"/></a:accent4>` +
      '<a:accent5><a:srgbClr val="666666"/></a:accent5><a:accent6><a:srgbClr val="999999"/></a:accent6>' +
      '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>' +
      '</a:clrScheme>' +
      '<a:fontScheme name="Monarch">' +
      `<a:majorFont><a:latin typeface="${xmlEscape(latinFace(brand))}"/><a:ea typeface=""/><a:cs typeface="${xmlEscape(arabicFace(brand))}"/></a:majorFont>` +
      `<a:minorFont><a:latin typeface="${xmlEscape(latinFace(brand))}"/><a:ea typeface=""/><a:cs typeface="${xmlEscape(arabicFace(brand))}"/></a:minorFont>` +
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
