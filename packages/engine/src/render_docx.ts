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
import type { BrandKit, ComputedDoc, DocumentSpec } from '@monarch/schema';

const hex = (c: string): string => c.replace('#', '').toUpperCase();

const LABELS = {
  ar: {
    quoteNo: 'رقم العرض',
    invoiceNo: 'رقم الفاتورة',
    quote: 'عرض سعر',
    invoice: 'فاتورة',
    date: 'التاريخ',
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
    page: 'صفحة',
    itemsCount: 'عدد البنود',
  },
  en: {
    quoteNo: 'Quotation No',
    invoiceNo: 'Invoice No',
    quote: 'Quotation',
    invoice: 'Invoice',
    date: 'Date',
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
    page: 'Page',
    itemsCount: 'Items',
  },
} as const;

/** Right-to-left paragraph for Arabic documents, left-to-right otherwise. */
function para(
  text: string,
  spec: DocumentSpec,
  opts: { bold?: boolean; size?: number; color?: string } = {},
): Paragraph {
  const rtl = spec.language === 'ar';
  return new Paragraph({
    bidirectional: rtl,
    alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
    children: [
      new TextRun({
        text,
        bold: opts.bold,
        size: opts.size ?? 22,
        color: opts.color,
      }),
    ],
  });
}

/**
 * Brand-locked quotation renderer. Pure: takes JSON + computed numbers +
 * brand kit, returns DOCX bytes. RTL is first-class.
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

  const cell = (text: string, opts: { bold?: boolean; alignRight?: boolean } = {}): TableCell =>
    new TableCell({
      children: [
        new Paragraph({
          bidirectional: rtl,
          alignment: opts.alignRight ? AlignmentType.RIGHT : AlignmentType.CENTER,
          children: [new TextRun({ text, bold: opts.bold, size: 20 })],
        }),
      ],
    });

  const headerRow = new TableRow({
    tableHeader: true,
    children: [t.description, t.qty, t.uom, t.price, t.total].map((label, i) =>
      new TableCell({
        shading: { fill: primary },
        children: [
          new Paragraph({
            bidirectional: rtl,
            alignment: i === 0 && rtl ? AlignmentType.RIGHT : AlignmentType.CENTER,
            children: [new TextRun({ text: label, bold: true, color: 'FFFFFF', size: 20 })],
          }),
        ],
      }),
    ),
  });

  const itemRows = spec.items.map((item, i) => {
    const line = computed.lines[i];
    return new TableRow({
      children: [
        cell(item.description, { alignRight: true }),
        cell(line?.qty ?? '0'),
        cell(item.uom),
        cell(line?.unitPrice ?? '0'),
        cell(line?.lineTotal ?? '0', { bold: true }),
      ],
    });
  });

  const table = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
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
      children: [
        new TextRun({ text: `${label}: ${value} ${spec.currency}`, bold, size: bold ? 26 : 22 }),
      ],
    });

  const docLabel = spec.kind === 'invoice' ? t.invoice : t.quote;
  const serialLabel = spec.kind === 'invoice' ? t.invoiceNo : t.quoteNo;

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
                  new TextRun({ text: `${brand.name}  ·  ${t.itemsCount}: ${spec.items.length}  ·  `, size: 16, color: '888888' }),
                  new TextRun({ text: `${t.page} `, size: 16, color: '888888' }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '888888' }),
                  new TextRun({ text: ' / ', size: 16, color: '888888' }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: '888888' }),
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
            children: [new TextRun({ text: `${spec.title || docLabel}`, bold: true, color: primary, size: 36 })],
          }),
          para(`${brand.name}`, spec, { bold: true, size: 24, color: primary }),
          para(
            `${serialLabel}: ${spec.serial ?? '-'}${spec.date ? `   ${t.date}: ${spec.date}` : ''}${
              spec.kind === 'invoice' && spec.dueDate ? `   ${t.dueDate}: ${spec.dueDate}` : ''
            }`,
            spec,
            { size: 18, color: '666666' },
          ),
          ...(spec.kind === 'invoice' && spec.poNumber
            ? [para(`${t.poNumber}: ${spec.poNumber}`, spec, { size: 18, color: '666666' })]
            : []),
          para(`${t.client}: ${spec.client.name || '-'}`, spec, { bold: true }),
          ...(spec.client.address ? [para(spec.client.address, spec, { size: 18, color: '666666' })] : []),
          new Paragraph({ children: [] }),
          table,
          new Paragraph({ children: [] }),
          totalRow(t.subtotal, computed.subtotal),
          ...(Number(computed.discountAmount) > 0
            ? [totalRow(t.discount, computed.discountAmount)]
            : []),
          totalRow(`${t.tax} (${computed.taxRate}%)`, computed.taxAmount),
          totalRow(t.grand, computed.total, true),
          ...(spec.kind === 'invoice' && Number(computed.amountPaid) > 0
            ? [totalRow(t.amountPaid, computed.amountPaid), totalRow(t.balanceDue, computed.balanceDue, true)]
            : []),
          ...(spec.paymentTerms ? [new Paragraph({ children: [] }), para(`${t.terms}: ${spec.paymentTerms}`, spec)] : []),
          ...(spec.notes ? [new Paragraph({ children: [] }), para(spec.notes, spec, { size: 18, color: '666666' })] : []),
        ],
      },
    ],
  });

  const blob = await Packer.toBuffer(doc);
  return new Uint8Array(blob);
}
