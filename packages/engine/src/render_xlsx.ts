/**
 * Spreadsheet renderer.
 *
 * Builds an XLSX workbook by hand with fflate: a line-item sheet plus a totals
 * sheet. Numbers are written as real numbers (not text) so the file stays
 * usable for further calculation, and Arabic strings are marked with the RTL
 * text direction.
 */
import { zipSync, strToU8 } from 'fflate';
import type { BrandKit, ComputedDoc, DocumentSpec } from '@monarch/schema';

const xmlEscape = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const srgb = (hex: string): string => hex.replace('#', '').toUpperCase();

const LABELS = {
  ar: {
    sheet: 'بنود العرض',
    summary: 'الملخص',
    description: 'وصف البند',
    qty: 'الكمية',
    uom: 'الوحدة',
    price: 'سعر الوحدة',
    total: 'الإجمالي',
    subtotal: 'المجموع',
    discount: 'الخصم',
    tax: 'الضريبة',
    grand: 'الإجمالي الكلي',
    amountPaid: 'المدفوع',
    balanceDue: 'المتبقي',
    field: 'البند',
    value: 'القيمة',
    dueDate: 'تاريخ الاستحقاق',
    poNumber: 'أمر الشراء',
    client: 'العميل',
    date: 'التاريخ',
    serial: 'رقم المستند',
    currency: 'العملة',
    company: 'الشركة',
    phone: 'الهاتف',
    email: 'البريد',
    address: 'العنوان',
    taxId: 'الرقم الضريبي',
    paymentTerms: 'شروط الدفع',
    validUntil: 'صالح حتى',
  },
  en: {
    sheet: 'Line items',
    summary: 'Summary',
    description: 'Description',
    qty: 'Qty',
    uom: 'Unit',
    price: 'Unit price',
    total: 'Total',
    subtotal: 'Subtotal',
    discount: 'Discount',
    tax: 'Tax',
    grand: 'Grand total',
    amountPaid: 'Amount paid',
    balanceDue: 'Balance due',
    field: 'Field',
    value: 'Value',
    dueDate: 'Due date',
    poNumber: 'PO number',
    client: 'Client',
    date: 'Date',
    serial: 'Document no',
    currency: 'Currency',
    company: 'Company',
    phone: 'Phone',
    email: 'Email',
    address: 'Address',
    taxId: 'Tax ID',
    paymentTerms: 'Payment terms',
    validUntil: 'Valid until',
  },
} as const;

function colName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function inlineStr(ref: string, text: string, rtl: boolean, style?: number): string {
  const s = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${s} t="inlineStr"><is><t${rtl ? ' xml:space="preserve"' : ''}>${xmlEscape(text)}</t></is></c>`;
}

function num(ref: string, value: number, style?: number): string {
  const s = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${s}><v>${value}</v></c>`;
}

function row(r: number, cells: string): string {
  return `<row r="${r}">${cells}</row>`;
}

/**
 * Brand-locked workbook. Pure: takes JSON + computed numbers + brand kit and
 * returns XLSX bytes.
 */
export function renderSheetXlsx(spec: DocumentSpec, computed: ComputedDoc, brand: BrandKit): Uint8Array {
  const rtl = spec.language === 'ar';
  const t = LABELS[spec.language];

  // Style ids: 0 default, 1 header, 2 title, 3 money, 4 bold.
  const headerCells = [t.description, t.qty, t.uom, t.price, t.total]
    .map((label, i) => inlineStr(`${colName(i)}1`, label, rtl, 1))
    .join('');
  const itemRows = spec.items
    .map((item, i) => {
      const line = computed.lines[i];
      const r = i + 2;
      return row(
        r,
        inlineStr(`A${r}`, item.description, rtl) +
          num(`B${r}`, Number(line?.qty ?? item.qty)) +
          inlineStr(`C${r}`, item.uom, rtl) +
          num(`D${r}`, Number(line?.unitPrice ?? item.unitPrice ?? 0), 3) +
          num(`E${r}`, Number(line?.lineTotal ?? 0), 3),
      );
    })
    .join('');

  const summaryStart = spec.items.length + 4;
  const summaryPairs: [string, number][] = [
    [t.subtotal, Number(computed.subtotal)],
    [t.discount, Number(computed.discountAmount)],
    [`${t.tax} (${computed.taxRate}%)`, Number(computed.taxAmount)],
    [t.grand, Number(computed.total)],
    ...(spec.kind === 'invoice' && Number(computed.amountPaid) > 0
      ? ([[t.amountPaid, Number(computed.amountPaid)], [t.balanceDue, Number(computed.balanceDue)]] as [string, number][])
      : []),
  ];
  const lastSummary = summaryStart + summaryPairs.length - 1;
  const summaryRows = summaryPairs
    .map(([label, value], i) =>
      row(summaryStart + i, inlineStr(`A${summaryStart + i}`, String(label), rtl) + num(`B${summaryStart + i}`, value, summaryStart + i === lastSummary ? 4 : 3)),
    )
    .join('');

  const sheet1 =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetPr><outlinePr/></sheetPr><sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}/></sheetViews>` +
    '<cols><col min="1" max="1" width="42" customWidth="1"/><col min="2" max="2" width="10" customWidth="1"/>' +
    '<col min="3" max="3" width="12" customWidth="1"/><col min="4" max="5" width="16" customWidth="1"/></cols>' +
    `<sheetData>${row(1, headerCells)}${itemRows}${summaryRows}</sheetData></worksheet>`;

  const meta: [string, string][] = [
    [t.company, brand.name],
    [t.serial, spec.serial ?? ''],
    [t.date, spec.date ?? ''],
    [t.client, spec.client.name || ''],
    ...(spec.client.address ? ([[t.address, spec.client.address]] as [string, string][]) : []),
    ...(spec.client.taxId ? ([[t.taxId, spec.client.taxId]] as [string, string][]) : []),
    [t.currency, spec.currency],
    ...(brand.phone ? ([[t.phone, brand.phone]] as [string, string][]) : []),
    ...(brand.email ? ([[t.email, brand.email]] as [string, string][]) : []),
    ...(spec.kind === 'invoice'
      ? ([[t.dueDate, spec.dueDate ?? ''], [t.poNumber, spec.poNumber ?? '']] as [string, string][])
      : []),
    ...(spec.paymentTerms ? ([[t.paymentTerms, spec.paymentTerms]] as [string, string][]) : []),
  ];
  const sheet2 =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}/></sheetViews>` +
    '<cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="2" width="48" customWidth="1"/></cols>' +
    `<sheetData>${meta
      .map(([k, v], i) => row(i + 1, inlineStr(`A${i + 1}`, String(k), rtl, 4) + inlineStr(`B${i + 1}`, String(v), rtl)))
      .join('')}</sheetData></worksheet>`;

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
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>',
  );

  put(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );

  put(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="${xmlEscape(t.sheet)}" sheetId="1" r:id="rId1"/>` +
      `<sheet name="${xmlEscape(t.summary)}" sheetId="2" r:id="rId2"/></sheets></workbook>`,
  );

  put(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
  );

  put(
    'xl/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="3">' +
      '<font><sz val="11"/><name val="Calibri"/></font>' +
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="${xmlEscape(brand.latinFont || 'Calibri')}"/></font>` +
      `<font><b/><sz val="12"/><color rgb="FF${srgb(brand.primaryColor)}"/><name val="${xmlEscape(brand.latinFont || 'Calibri')}"/></font>` +
      '</fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF${srgb(brand.primaryColor)}"/><bgColor indexed="64"/></patternFill></fill></fills>` +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="5">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/>' +
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="4" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>',
  );

  put('xl/worksheets/sheet1.xml', sheet1);
  put('xl/worksheets/sheet2.xml', sheet2);

  return zipSync(files, { level: 6 });
}
