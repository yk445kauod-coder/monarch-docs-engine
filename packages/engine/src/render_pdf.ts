import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { BrandKit, ComputedDoc, DocumentSpec } from '@monarch/schema';
import { shapeForPdf, estimateWidth } from './arabic.js';
import { fontPair } from './fonts.js';

export interface PdfTheme {
  accent: [number, number, number];
  ink: [number, number, number];
  muted: [number, number, number];
  rule: [number, number, number];
  surface: [number, number, number];
}

const THEMES: Record<string, PdfTheme> = {
  professional: { accent: [0.16, 0.2, 0.44], ink: [0.1, 0.12, 0.2], muted: [0.45, 0.48, 0.55], rule: [0.85, 0.87, 0.91], surface: [0.96, 0.97, 0.99] },
  formal: { accent: [0.1, 0.1, 0.1], ink: [0.08, 0.08, 0.08], muted: [0.4, 0.4, 0.4], rule: [0.8, 0.8, 0.8], surface: [0.97, 0.97, 0.97] },
  office2010: { accent: [0.13, 0.36, 0.6], ink: [0.12, 0.16, 0.22], muted: [0.42, 0.46, 0.52], rule: [0.83, 0.87, 0.92], surface: [0.94, 0.96, 0.99] },
  silk_gradient: { accent: [0.35, 0.27, 0.62], ink: [0.15, 0.13, 0.24], muted: [0.47, 0.44, 0.56], rule: [0.87, 0.85, 0.93], surface: [0.97, 0.96, 0.99] },
  aura_gradient: { accent: [0.78, 0.35, 0.24], ink: [0.22, 0.14, 0.11], muted: [0.55, 0.44, 0.4], rule: [0.92, 0.86, 0.83], surface: [0.99, 0.96, 0.94] },
};

const hexToRgb = (hex: string, fallback: [number, number, number]): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return fallback;
  const n = parseInt(m[1] ?? '', 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 48;
const FOOTER_H = 40;

interface Ctx {
  page: PDFPage;
  regular: PDFFont;
  bold: PDFFont;
  theme: PdfTheme;
  rtl: boolean;
  y: number;
}

const c = (rgb3: [number, number, number]) => rgb(rgb3[0], rgb3[1], rgb3[2]);

function drawText(ctx: Ctx, text: string, x: number, y: number, size: number, opts: { bold?: boolean; color?: [number, number, number]; align?: 'left' | 'right' | 'center'; width?: number } = {}) {
  const font = opts.bold ? ctx.bold : ctx.regular;
  const color = opts.color ?? ctx.theme.ink;
  const direction = ctx.rtl ? 'rtl' : 'ltr';
  const visual = shapeForPdf(text, direction);
  // Measure the *shaped* string with the actual embedded font. The old
  // heuristic estimate was up to ~10% off, which is what pushed right-aligned
  // cells past the margin and misaligned the money columns.
  const measure = (s: string): number => {
    try { return font.widthOfTextAtSize(s, size); } catch { return estimateWidth(s, size); }
  };
  const textW = measure(visual);
  let drawX = x;
  if (opts.align === 'right' && opts.width !== undefined) {
    drawX = x + opts.width - textW;
  } else if (opts.align === 'center' && opts.width !== undefined) {
    drawX = x + (opts.width - textW) / 2;
  }
  try {
    ctx.page.drawText(visual, { x: Math.max(MARGIN / 2, drawX), y, size, font, color: c(color) });
  } catch {
    // Unsupported glyph: draw a sanitised fallback rather than failing the render.
    ctx.page.drawText(visual.replace(/[^\x20-\x7e]/g, '?'), { x: drawX, y, size, font, color: c(color) });
  }
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    let w = 0;
    try { w = font.widthOfTextAtSize(shapeForPdf(candidate), size); } catch { w = estimateWidth(candidate, size); }
    if (w > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function money(amount: string, currency: string): string {
  const n = Number(amount);
  const formatted = Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : amount;
  return `${formatted} ${currency}`;
}

export interface RenderPdfOptions {
  direction?: 'rtl' | 'ltr';
  labels?: Record<string, string>;
}

const DEFAULT_LABELS: Record<string, string> = {
  quote: 'عرض سعر',
  invoice: 'فاتورة',
  bill: 'مستند',
  billTo: 'السيد /',
  date: 'التاريخ',
  validUntil: 'صالح حتى',
  serial: 'رقم المستند',
  description: 'البند',
  qty: 'الكمية',
  uom: 'الوحدة',
  unitPrice: 'سعر الوحدة',
  lineTotal: 'الإجمالي',
  subtotal: 'المجموع قبل الضريبة',
  discount: 'الخصم',
  tax: 'الضريبة',
  total: 'الإجمالي المستحق',
  paymentTerms: 'شروط الدفع',
  notes: 'ملاحظات',
  dueDate: 'تاريخ الاستحقاق',
  poNumber: 'أمر الشراء',
  amountPaid: 'المدفوع',
  balanceDue: 'المتبقي',
  requirements: 'المتطلبات',
  page: 'صفحة',
  continued: 'تابع',
  itemsCount: 'عدد البنود',
  generated: 'أُنشئ بواسطة',
  overflowNote: 'بقية البنود في الصفحات التالية',
};

/**
 * Deterministic A4 PDF renderer. Arabic is shaped and reordered by our own
 * bidi pass and drawn with an embedded font, so output does not depend on any
 * external converter being installed.
 */
export async function renderQuotePdf(
  spec: DocumentSpec & { serial?: string },
  computed: ComputedDoc,
  brand: BrandKit,
  options: RenderPdfOptions = {},
): Promise<Uint8Array> {
  const rtl = (options.direction ?? 'rtl') === 'rtl';
  const labels = { ...DEFAULT_LABELS, ...(options.labels ?? {}) };
  const base = THEMES[brand.templateId ?? 'professional'] ?? THEMES.professional!;
  const theme: PdfTheme = {
    ...base,
    accent: hexToRgb(brand.primaryColor ?? '', base.accent),
  };

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const pair = fontPair(spec.language === 'en' ? 'latin' : 'arabic');
  const regular = await pdf.embedFont(pair.regular, { subset: true });
  const bold = await pdf.embedFont(pair.bold, { subset: true });

  const currency = spec.currency || 'EGP';
  const contentW = PAGE_W - MARGIN * 2;
  const brandName = brand.name || spec.client?.name || '';
  const docLabel = labels[spec.kind] ?? labels.bill ?? '';
  const serial = spec.serial ? `${labels.serial} ${spec.serial}` : '';

  const newPage = (): Ctx => {
    const page = pdf.addPage([PAGE_W, PAGE_H]);
    return { page, regular, bold, theme, rtl, y: PAGE_H - MARGIN };
  };

  /**
   * A slim running header so a page that starts mid-table still carries the
   * brand and the document identity. Without it a continuation page is an
   * anonymous grid of numbers.
   */
  const drawRunningHeader = (rc: Ctx): void => {
    const barH = 44;
    rc.page.drawRectangle({ x: 0, y: PAGE_H - barH, width: PAGE_W, height: barH, color: c(theme.accent) });
    drawText(rc, brandName, MARGIN, PAGE_H - 28, 11, { bold: true, color: [1, 1, 1] });
    const right = [docLabel, spec.serial].filter(Boolean).join(' · ');
    drawText(rc, right, PAGE_W - MARGIN - 260, PAGE_H - 22, 9, { color: [0.92, 0.94, 0.98], align: 'right', width: 260 });
    drawText(rc, `${labels.continued ?? ''} (${labels.itemsCount ?? ''} ${spec.items.length})`, PAGE_W - MARGIN - 260, PAGE_H - 34, 7.5, { color: [0.85, 0.88, 0.95], align: 'right', width: 260 });
    rc.y = PAGE_H - barH - 16;
  };

  const drawFooter = (ctx: Ctx, pageNo: number, total: number) => {
    ctx.page.drawLine({
      start: { x: MARGIN, y: FOOTER_H },
      end: { x: PAGE_W - MARGIN, y: FOOTER_H },
      thickness: 0.5,
      color: c(theme.rule),
    });
    const left = brand.website ?? brand.email ?? brand.phone ?? '';
    if (left) drawText(ctx, left, MARGIN, FOOTER_H - 14, 8, { color: theme.muted });
    const centre = `${labels.itemsCount ?? ''}: ${spec.items.length}`;
    drawText(ctx, centre, MARGIN, FOOTER_H - 14, 8, { color: theme.muted, align: 'center', width: contentW });
    const pageLabel = `${labels.page} ${pageNo} / ${total}`;
    drawText(ctx, pageLabel, PAGE_W - MARGIN - 120, FOOTER_H - 14, 8, { color: theme.muted, align: 'right', width: 120 });
  };

  let ctx = newPage();

  // ---- Header band ----
  const headerH = 92;
  ctx.page.drawRectangle({ x: 0, y: PAGE_H - headerH, width: PAGE_W, height: headerH, color: c(theme.accent) });
  drawText(ctx, brandName, MARGIN, PAGE_H - 44, 20, { bold: true, color: [1, 1, 1] });
  const contact = [brand.email, brand.phone, brand.website].filter(Boolean).join('  ·  ');
  if (contact) drawText(ctx, contact, MARGIN, PAGE_H - 66, 8.5, { color: [0.9, 0.92, 0.97] });
  drawText(ctx, docLabel, PAGE_W - MARGIN - 220, PAGE_H - 44, 18, { bold: true, color: [1, 1, 1], align: 'right', width: 220 });
  if (serial) drawText(ctx, serial, PAGE_W - MARGIN - 220, PAGE_H - 66, 8.5, { color: [0.9, 0.92, 0.97], align: 'right', width: 220 });

  ctx.y = PAGE_H - headerH - 34;

  // ---- Client + meta ----
  const metaTop = ctx.y;
  drawText(ctx, labels.billTo ?? '', MARGIN, metaTop, 8, { bold: true, color: theme.muted });
  drawText(ctx, spec.client?.name ?? '', MARGIN, metaTop - 16, 12, { bold: true });
  if (spec.client?.address) drawText(ctx, spec.client.address, MARGIN, metaTop - 32, 9, { color: theme.muted });

  const metaX = PAGE_W - MARGIN - 200;
  const metaRight = (label: string, value: string, dy: number) => {
    drawText(ctx, label, metaX, metaTop - dy, 8, { color: theme.muted, align: 'right', width: 200 });
    drawText(ctx, value, metaX, metaTop - dy - 13, 10, { bold: true, align: 'right', width: 200 });
  };
  if (spec.date) metaRight(labels.date ?? '', spec.date, 0);
  if (spec.kind === 'invoice') {
    if (spec.dueDate) metaRight(labels.dueDate ?? '', spec.dueDate, 34);
    if (spec.poNumber) metaRight(labels.poNumber ?? '', spec.poNumber, 68);
  } else if (spec.validityDays) {
    const valid = new Date(new Date(spec.date || Date.now()).getTime() + spec.validityDays * 86400000);
    metaRight(labels.validUntil ?? '', valid.toISOString().slice(0, 10), 34);
  }

  ctx.y = metaTop - 70;

  // ---- Title ----
  if (spec.title) {
    drawText(ctx, spec.title, MARGIN, ctx.y, 14, { bold: true, color: theme.accent });
    ctx.y -= 24;
  }

  // ---- Items table ----
  const cols = rtl
    ? [
        { key: 'description', w: contentW - 250, align: 'right' as const },
        { key: 'qty', w: 55, align: 'center' as const },
        { key: 'uom', w: 60, align: 'center' as const },
        { key: 'unitPrice', w: 70, align: 'left' as const },
        { key: 'lineTotal', w: 65, align: 'left' as const },
      ]
    : [
        { key: 'description', w: contentW - 250, align: 'left' as const },
        { key: 'qty', w: 55, align: 'center' as const },
        { key: 'uom', w: 60, align: 'center' as const },
        { key: 'unitPrice', w: 70, align: 'right' as const },
        { key: 'lineTotal', w: 65, align: 'right' as const },
      ];

  const colX = (index: number): number => {
    let x = MARGIN;
    for (let i = 0; i < index; i++) x += cols[i]!.w;
    return x;
  };

  const drawTableHead = () => {
    ctx.page.drawRectangle({ x: MARGIN, y: ctx.y - 6, width: contentW, height: 22, color: c(theme.surface) });
    cols.forEach((col, i) => {
      drawText(ctx, labels[col.key] ?? col.key, colX(i) + 6, ctx.y, 8.5, {
        bold: true,
        color: theme.accent,
        align: col.align,
        width: col.w - 12,
      });
    });
    ctx.y -= 24;
  };

  drawTableHead();

  const ensureSpace = (needed: number) => {
    if (ctx.y - needed < FOOTER_H + 20) {
      ctx = newPage();
      drawRunningHeader(ctx);
      drawTableHead();
    }
  };

  const uoms = spec.items.map((item) => item.uom);
  computed.lines.forEach((line, index) => {
    const descLines = wrap(line.description, regular, 9.5, cols[0]!.w - 12);
    const rowH = Math.max(20, descLines.length * 12 + 8);
    ensureSpace(rowH);

    if (index % 2 === 1) {
      ctx.page.drawRectangle({ x: MARGIN, y: ctx.y - rowH + 12, width: contentW, height: rowH, color: c(theme.surface) });
    }
    descLines.forEach((dl, li) => {
      drawText(ctx, dl, colX(0) + 6, ctx.y - li * 12, 9.5, { align: cols[0]!.align, width: cols[0]!.w - 12 });
    });
    const cells: [number, string][] = [
      [1, String(line.qty)],
      [2, uoms[index] ?? ''],
      [3, money(line.unitPrice, currency)],
      [4, money(line.lineTotal, currency)],
    ];
    for (const [i, value] of cells) {
      drawText(ctx, value, colX(i) + 6, ctx.y, 9, { align: cols[i]!.align, width: cols[i]!.w - 12 });
    }
    ctx.y -= rowH;
    ctx.page.drawLine({
      start: { x: MARGIN, y: ctx.y + 4 },
      end: { x: PAGE_W - MARGIN, y: ctx.y + 4 },
      thickness: 0.4,
      color: c(theme.rule),
    });
  });

  // ---- Totals ----
  ensureSpace(120);
  ctx.y -= 14;
  const totalsW = 220;
  const totalsX = PAGE_W - MARGIN - totalsW;
  const totalRow = (label: string, value: string, boldRow = false) => {
    if (boldRow) {
      ctx.page.drawRectangle({ x: totalsX - 10, y: ctx.y - 8, width: totalsW + 10, height: 24, color: c(theme.accent) });
    }
    drawText(ctx, label, totalsX, ctx.y, boldRow ? 10 : 9, {
      bold: boldRow,
      color: boldRow ? [1, 1, 1] : theme.muted,
      align: 'right',
      width: totalsW / 2,
    });
    drawText(ctx, value, totalsX + totalsW / 2, ctx.y, boldRow ? 10 : 9, {
      bold: true,
      color: boldRow ? [1, 1, 1] : theme.ink,
      align: 'right',
      width: totalsW / 2,
    });
    ctx.y -= boldRow ? 30 : 18;
  };

  totalRow(labels.subtotal ?? '', money(computed.subtotal, currency));
  if (Number(computed.discountAmount) > 0) totalRow(labels.discount ?? '', `- ${money(computed.discountAmount, currency)}`);
  totalRow(`${labels.tax ?? ''} (${computed.taxRate}%)`, money(computed.taxAmount, currency));
  totalRow(labels.total ?? '', money(computed.total, currency), true);
  if (spec.kind === 'invoice' && Number(computed.amountPaid) > 0) {
    totalRow(labels.amountPaid ?? '', `- ${money(computed.amountPaid, currency)}`);
    totalRow(labels.balanceDue ?? '', money(computed.balanceDue, currency), true);
  }

  // ---- Notes, terms, requirements ----
  const section = (heading: string, body?: string) => {
    if (!body) return;
    ensureSpace(46);
    ctx.y -= 10;
    drawText(ctx, heading, MARGIN, ctx.y, 9, { bold: true, color: theme.accent });
    ctx.y -= 6;
    ctx.page.drawLine({ start: { x: MARGIN, y: ctx.y }, end: { x: PAGE_W - MARGIN, y: ctx.y }, thickness: 0.5, color: c(theme.rule) });
    ctx.y -= 14;
    for (const line of wrap(body, regular, 9, contentW)) {
      ensureSpace(14);
      drawText(ctx, line, MARGIN, ctx.y, 9, { color: theme.ink });
      ctx.y -= 13;
    }
  };

  section(labels.paymentTerms ?? '', spec.paymentTerms);
  if (spec.requirements?.length) section(labels.requirements ?? '', spec.requirements.join(' • '));
  section(labels.notes ?? '', spec.notes);

  const pages = pdf.getPages();
  const total = pages.length;
  // Footers need the final page count, so draw them after pagination settles.
  pages.forEach((page, i) => {
    const footerCtx: Ctx = { page, regular, bold, theme, rtl, y: 0 };
    drawFooter(footerCtx, i + 1, total);
  });

  // Uncompressed object structure keeps the output inspectable and diffable;
  // stream contents stay FlateDecode-compressed.
  return pdf.save({ useObjectStreams: false });
}
