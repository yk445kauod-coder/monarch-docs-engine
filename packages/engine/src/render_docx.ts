import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  PageNumber,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { fontStack } from '@monarch/schema';
import type { BrandKit, ComputedDoc, DocumentSpec } from '@monarch/schema';

const hex = (c: string): string => c.replace('#', '').toUpperCase();

/** Resolve a font id to the concrete family Word should use for a run. */
const face = (id: string | undefined, script: 'arabic' | 'latin'): string =>
  fontStack(id, script).split(',')[0]?.trim() ?? (script === 'arabic' ? 'Noto Sans Arabic' : 'Noto Sans');

const LABELS = {
  ar: {
    quoteNo: 'رقم العرض',
    invoiceNo: 'رقم الفاتورة',
    quote: 'عرض سعر',
    invoice: 'فاتورة',
    date: 'التاريخ',
    validUntil: 'صالح حتى',
    dueDate: 'تاريخ الاستحقاق',
    poNumber: 'أمر الشراء',
    client: 'إلى العميل',
    description: 'وصف البند',
    qty: 'الكمية',
    uom: 'الوحدة',
    price: 'السعر',
    total: 'الإجمالي',
    subtotal: 'المجموع',
    discount: 'الخصم',
    tax: 'الضريبة',
    grand: 'الإجمالي الكلي',
    amountPaid: 'المدفوع',
    balanceDue: 'المتبقي',
    terms: 'شروط الدفع',
    notes: 'ملاحظات',
    requirements: 'المتطلبات',
    page: 'صفحة',
    itemsCount: 'عدد البنود',
    taxId: 'الرقم الضريبي',
  },
  en: {
    quoteNo: 'Quotation No',
    invoiceNo: 'Invoice No',
    quote: 'Quotation',
    invoice: 'Invoice',
    date: 'Date',
    validUntil: 'Valid until',
    dueDate: 'Due Date',
    poNumber: 'PO Number',
    client: 'Bill To',
    description: 'Description',
    qty: 'Qty',
    uom: 'Unit',
    price: 'Price',
    total: 'Total',
    subtotal: 'Subtotal',
    discount: 'Discount',
    tax: 'Tax',
    grand: 'Grand Total',
    amountPaid: 'Amount Paid',
    balanceDue: 'Balance Due',
    terms: 'Payment Terms',
    notes: 'Notes',
    requirements: 'Requirements',
    page: 'Page',
    itemsCount: 'Items',
    taxId: 'Tax ID',
  },
} as const;

/** Add `validityDays` to a date string, falling back to today when unset. */
function validUntil(date: string | undefined, days: number | null | undefined): string | null {
  if (!days || days <= 0) return null;
  const base = date && !Number.isNaN(Date.parse(date)) ? new Date(date) : new Date();
  return new Date(base.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Brand-locked quotation renderer. Pure: takes JSON + computed numbers +
 * brand kit, returns DOCX bytes. RTL is first-class: paragraphs are
 * bidirectional, the table reads right-to-left, and Arabic runs are bound to
 * the brand's Arabic face.
 */
export async function renderQuoteDocx(
  spec: DocumentSpec,
  computed: ComputedDoc,
  brand: BrandKit,
): Promise<Uint8Array> {
  const t = LABELS[spec.language];
  const rtl = spec.language === 'ar';
  const primary = hex(brand.primaryColor);
  const accent = hex(brand.accentColor);
  const arabicFace = face(brand.arabicFont, 'arabic');
  const latinFace = face(brand.latinFont, 'latin');

  /**
   * A run that carries the brand fonts. `font` is the Latin face and
   * `font.rtl`/`font.hint` name the Arabic face, which is what Word actually
   * consults for complex script — without it Arabic falls back to a default
   * font and the document stops looking like the brand.
   */
  const run = (text: string, opts: { bold?: boolean; size?: number; color?: string } = {}): TextRun =>
    new TextRun({
      text,
      bold: opts.bold,
      size: opts.size ?? 22,
      color: opts.color,
      font: { ascii: latinFace, hAnsi: latinFace, cs: arabicFace, eastAsia: latinFace },
      ...(rtl ? { rightToLeft: true } : {}),
    });

  const para = (
    text: string,
    opts: { bold?: boolean; size?: number; color?: string; spacing?: number } = {},
  ): Paragraph =>
    new Paragraph({
      bidirectional: rtl,
      alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
      ...(opts.spacing ? { spacing: { after: opts.spacing } } : {}),
      children: [run(text, opts)],
    });

  const cell = (
    text: string,
    opts: { bold?: boolean; alignRight?: boolean; alignLeft?: boolean; fill?: string; color?: string } = {},
  ): TableCell =>
    new TableCell({
      ...(opts.fill ? { shading: { fill: opts.fill } } : {}),
      children: [
        new Paragraph({
          bidirectional: rtl,
          alignment: opts.alignRight
            ? AlignmentType.RIGHT
            : opts.alignLeft
              ? AlignmentType.LEFT
              : AlignmentType.CENTER,
          children: [run(text, { bold: opts.bold, size: 20, color: opts.color })],
        }),
      ],
    });

  // In an RTL table the first *visual* column is the rightmost, so the label
  // order must be mirrored or the numbers line up under the wrong heading.
  const headers = rtl
    ? [t.total, t.price, t.uom, t.qty, t.description]
    : [t.description, t.qty, t.uom, t.price, t.total];
  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map(
      (label) =>
        new TableCell({
          shading: { fill: primary },
          children: [
            new Paragraph({
              bidirectional: rtl,
              alignment: AlignmentType.CENTER,
              children: [run(label, { bold: true, color: 'FFFFFF', size: 20 })],
            }),
          ],
        }),
    ),
  });

  const itemRows = spec.items.map((item, i) => {
    const line = computed.lines[i];
    const desc = item.description + (item.itemNote ? ` — ${item.itemNote}` : '');
    const values = [
      cell(line?.lineTotal ?? '0', { bold: true }),
      cell(line?.unitPrice ?? '0'),
      cell(item.uom),
      cell(line?.qty ?? '0'),
      cell(desc, { alignRight: rtl, alignLeft: !rtl }),
    ];
    // Mirror the value order for RTL so each cell sits under its heading.
    return new TableRow({ children: rtl ? values : [...values].reverse() });
  });

  const table = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: rtl,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 1, color: primary },
      bottom: { style: BorderStyle.SINGLE, size: 1, color: primary },
      left: { style: BorderStyle.SINGLE, size: 1, color: 'DDDDDD' },
      right: { style: BorderStyle.SINGLE, size: 1, color: 'DDDDDD' },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'DDDDDD' },
      insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'DDDDDD' },
    },
    rows: [headerRow, ...itemRows],
  });

  const totalRow = (label: string, value: string, bold = false): Paragraph =>
    new Paragraph({
      bidirectional: rtl,
      alignment: rtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
      children: [run(`${label}: ${value} ${spec.currency}`, { bold, size: bold ? 26 : 22 })],
    });

  const docLabel = spec.kind === 'invoice' ? t.invoice : t.quote;
  const serialLabel = spec.kind === 'invoice' ? t.invoiceNo : t.quoteNo;

  // Company identity line: whoever receives the document can see who issued it.
  const companyContact = [brand.phone, brand.email, brand.website].filter(Boolean).join('  ·  ');
  const companyMeta = [
    brand.address,
    brand.taxId ? `${t.taxId}: ${brand.taxId}` : null,
  ]
    .filter(Boolean)
    .join('  ·  ');

  const metaLine = [
    `${serialLabel}: ${spec.serial ?? '-'}`,
    spec.date ? `${t.date}: ${spec.date}` : null,
    spec.kind === 'invoice' && spec.dueDate ? `${t.dueDate}: ${spec.dueDate}` : null,
    spec.kind !== 'invoice' ? (validUntil(spec.date, spec.validityDays) ? `${t.validUntil}: ${validUntil(spec.date, spec.validityDays)}` : null) : null,
  ]
    .filter(Boolean)
    .join('   ');

  const doc = new Document({
    creator: brand.name,
    title: spec.title,
    sections: [
      {
        properties: {},
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                bidirectional: rtl,
                alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
                border: { top: { style: BorderStyle.SINGLE, size: 4, color: 'DDDDDD' } },
                children: [
                  run(`${brand.name}  ·  ${t.itemsCount}: ${spec.items.length}  ·  `, { size: 16, color: '888888' }),
                  run(`${t.page} `, { size: 16, color: '888888' }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '888888', font: { ascii: latinFace, hAnsi: latinFace, cs: arabicFace } }),
                  run(' / ', { size: 16, color: '888888' }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: '888888', font: { ascii: latinFace, hAnsi: latinFace, cs: arabicFace } }),
                ],
              }),
            ],
          }),
        },
        children: [
          new Paragraph({
            bidirectional: rtl,
            alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
            heading: HeadingLevel.HEADING_1,
            children: [run(spec.title || docLabel, { bold: true, color: primary, size: 36 })],
          }),
          para(brand.name, { bold: true, size: 24, color: primary }),
          ...(companyContact ? [para(companyContact, { size: 18, color: '666666' })] : []),
          ...(companyMeta ? [para(companyMeta, { size: 18, color: '666666' })] : []),
          para(metaLine, { size: 18, color: '666666' }),
          ...(spec.kind === 'invoice' && spec.poNumber
            ? [para(`${t.poNumber}: ${spec.poNumber}`, { size: 18, color: '666666' })]
            : []),
          para(`${t.client}: ${spec.client.name || '-'}`, { bold: true }),
          ...(spec.client.address ? [para(spec.client.address, { size: 18, color: '666666' })] : []),
          ...(spec.client.taxId ? [para(`${t.taxId}: ${spec.client.taxId}`, { size: 18, color: '666666' })] : []),
          ...(spec.client.phone || spec.client.email
            ? [para([spec.client.phone, spec.client.email].filter(Boolean).join('  ·  '), { size: 18, color: '666666' })]
            : []),
          new Paragraph({ children: [] }),
          table,
          new Paragraph({ children: [] }),
          totalRow(t.subtotal, computed.subtotal),
          ...(Number(computed.discountAmount) > 0 ? [totalRow(t.discount, computed.discountAmount)] : []),
          totalRow(`${t.tax} (${computed.taxRate}%)`, computed.taxAmount),
          totalRow(t.grand, computed.total, true),
          ...(spec.kind === 'invoice' && Number(computed.amountPaid) > 0
            ? [totalRow(t.amountPaid, computed.amountPaid), totalRow(t.balanceDue, computed.balanceDue, true)]
            : []),
          ...(spec.paymentTerms ? [new Paragraph({ children: [] }), para(`${t.terms}: ${spec.paymentTerms}`)] : []),
          ...(spec.requirements.length
            ? [new Paragraph({ children: [] }), para(`${t.requirements}: ${spec.requirements.map((r) => r.text).join(' • ')}`, { size: 18, color: '666666' })]
            : []),
          ...(spec.notes ? [new Paragraph({ children: [] }), para(`${t.notes}: ${spec.notes}`, { size: 18, color: '666666' })] : []),
          // A thin accent rule closes the document and carries the brand accent
          // colour, which the DOCX otherwise never uses.
          new Paragraph({
            border: { top: { style: BorderStyle.SINGLE, size: 8, color: accent } },
            children: [],
          }),
        ],
      },
    ],
  });

  const blob = await Packer.toBuffer(doc);
  return new Uint8Array(blob);
}
