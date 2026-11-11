/**
 * Print-locked HTML document renderer.
 *
 * The export technology: instead of drawing a PDF by hand, a document is
 * emitted as one self-contained HTML page and laid out by the browser's own
 * print engine. That buys what a hand-rolled renderer cannot: real page breaks
 * (`@page`), repeating table headers (`thead` on every page), widow/orphan
 * control, automatic column widths, and — crucially for Arabic — a shaping and
 * bidi engine that is already correct, so `direction: rtl` and the brand's
 * Arabic face need no per-glyph work.
 *
 * The HTML is then turned into a PDF by a headless browser (Cloudflare Browser
 * Rendering). `renderQuotePdf` stays as the offline fallback for environments
 * without a browser binding.
 *
 * Layout rules the document obeys, all expressed in CSS so they survive any
 * engine that honours print styles:
 *   - A4 with a running header and footer on every page (`position: fixed`).
 *   - The items table repeats its header row on each page and never splits a row.
 *   - Totals and notes are kept with the table, not orphaned onto a blank page.
 *   - Numbers use tabular figures so money columns line up.
 */
import { fontStack, googleFontsUrl } from '@monarch/schema';
import type { BrandKit, ComputedDoc, DocumentSpec } from '@monarch/schema';

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Format a decimal string as grouped money, keeping the currency beside it. */
function money(amount: string, currency: string): string {
  const n = Number(amount);
  const formatted = Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : amount;
  return `${formatted} ${currency}`;
}

export interface DocumentHtmlOptions {
  direction?: 'rtl' | 'ltr';
  labels?: Record<string, string>;
  /** Google Fonts stylesheet URL; defaults to one built from the brand fonts. */
  fontsUrl?: string;
  /** Base URL a headless browser should resolve relative asset URLs against. */
  baseUrl?: string;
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
  itemsCount: 'عدد البنود',
  generated: 'أُنشئ بواسطة',
  taxId: 'الرقم الضريبي',
};

/**
 * Render a quote/invoice as a print-ready HTML document. Pure: the same inputs
 * always produce the same bytes.
 */
export function renderDocumentHtml(
  spec: DocumentSpec & { serial?: string },
  computed: ComputedDoc,
  brand: BrandKit,
  options: DocumentHtmlOptions = {},
): Uint8Array {
  const rtl = (options.direction ?? 'rtl') === 'rtl';
  const labels = { ...DEFAULT_LABELS, ...(options.labels ?? {}) };
  const currency = spec.currency || 'EGP';
  const arabicStack = fontStack(brand.arabicFont, 'arabic');
  const latinStack = fontStack(brand.latinFont, 'latin');
  const font = rtl ? arabicStack : latinStack;
  const fontsUrl = options.fontsUrl ?? googleFontsUrl([brand.arabicFont, brand.latinFont].filter(Boolean) as string[]);
  const base = options.baseUrl ? `<base href="${escapeHtml(options.baseUrl)}" />` : '';

  const docLabel = labels[spec.kind] ?? labels.bill ?? '';
  const brandName = brand.name || spec.client?.name || '';
  const logo = brand.logoUrl ?? '';

  const contactLine = [brand.email, brand.phone, brand.website].filter(Boolean).join(' · ');
  const clientLines = [spec.client?.name, spec.client?.address].filter(Boolean) as string[];

  // A validity date is derived, not stored: date + validityDays.
  let validUntil = '';
  if (spec.kind !== 'invoice' && spec.validityDays) {
    const from = spec.date ? new Date(spec.date) : new Date();
    validUntil = new Date(from.getTime() + spec.validityDays * 86400000).toISOString().slice(0, 10);
  }

  const metaRows: [string, string][] = [];
  if (spec.date) metaRows.push([labels.date ?? '', spec.date]);
  if (spec.kind === 'invoice') {
    if (spec.dueDate) metaRows.push([labels.dueDate ?? '', spec.dueDate]);
    if (spec.poNumber) metaRows.push([labels.poNumber ?? '', spec.poNumber]);
  } else if (validUntil) {
    metaRows.push([labels.validUntil ?? '', validUntil]);
  }
  if (brand.taxId) metaRows.push([labels.taxId ?? '', brand.taxId]);

  const rows = computed.lines
    .map((line, index) => {
      const uom = spec.items[index]?.uom ?? '';
      return `<tr>
        <td class="desc">${escapeHtml(line.description)}</td>
        <td class="num">${escapeHtml(String(line.qty))}</td>
        <td class="uom">${escapeHtml(uom)}</td>
        <td class="num">${escapeHtml(money(line.unitPrice, currency))}</td>
        <td class="num strong">${escapeHtml(money(line.lineTotal, currency))}</td>
      </tr>`;
    })
    .join('');

  const totalRow = (label: string, value: string, kind = '') =>
    `<tr class="${kind}"><th scope="row">${escapeHtml(label)}</th><td class="num">${escapeHtml(value)}</td></tr>`;

  const totals: string[] = [totalRow(labels.subtotal ?? '', money(computed.subtotal, currency))];
  if (Number(computed.discountAmount) > 0) {
    totals.push(totalRow(labels.discount ?? '', `- ${money(computed.discountAmount, currency)}`));
  }
  totals.push(totalRow(`${labels.tax ?? ''} (${computed.taxRate}%)`, money(computed.taxAmount, currency)));
  totals.push(totalRow(labels.total ?? '', money(computed.total, currency), 'grand'));
  if (spec.kind === 'invoice' && Number(computed.amountPaid) > 0) {
    totals.push(totalRow(labels.amountPaid ?? '', `- ${money(computed.amountPaid, currency)}`));
    totals.push(totalRow(labels.balanceDue ?? '', money(computed.balanceDue, currency), 'grand'));
  }

  const section = (heading: string, body?: string) =>
    body
      ? `<section class="block">
          <h2>${escapeHtml(heading)}</h2>
          <p>${escapeHtml(body).replace(/\n/g, '<br />')}</p>
        </section>`
      : '';

  const requirements =
    spec.requirements?.length
      ? `<section class="block">
          <h2>${escapeHtml(labels.requirements ?? '')}</h2>
          <ul>${spec.requirements.map((r) => `<li>${escapeHtml(r.text ?? String(r))}</li>`).join('')}</ul>
        </section>`
      : '';

  const html = `<!doctype html>
<html lang="${rtl ? 'ar' : 'en'}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(docLabel)} — ${escapeHtml(brandName)}</title>
${base}
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="${escapeHtml(fontsUrl)}" />
<style>
  :root {
    --primary: ${brand.primaryColor};
    --accent: ${brand.accentColor};
    --ink: ${brand.inkColor};
    --surface: ${brand.surfaceColor};
    --muted: color-mix(in srgb, var(--ink) 55%, white);
    --rule: color-mix(in srgb, var(--ink) 14%, white);
    --font: ${font};
  }
  @page {
    size: A4;
    margin: 20mm 16mm 22mm;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: var(--font);
    color: var(--ink);
    font-size: 10.5pt;
    line-height: 1.5;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  /* Running header and footer repeat on every printed page. */
  .running {
    position: fixed;
    inset-inline: 0;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 8pt;
    color: var(--muted);
    padding: 0 16mm;
  }
  .running.top { top: 0; height: 12mm; }
  .running.bottom { bottom: 0; height: 12mm; border-top: 1px solid var(--rule); }
  .running .brand { font-weight: 700; color: var(--primary); }

  header.masthead {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 12px;
    border-bottom: 3px solid var(--primary);
    margin-bottom: 18px;
  }
  .masthead .who { display: flex; flex-direction: column; gap: 4px; }
  .masthead .logo { max-height: 56px; max-width: 180px; object-fit: contain; }
  .masthead h1 { margin: 0; font-size: 20pt; color: var(--primary); }
  .masthead .contact { font-size: 8.5pt; color: var(--muted); }
  .masthead .doc { text-align: end; }
  .masthead .doc .label { font-size: 18pt; font-weight: 700; color: var(--primary); }
  .masthead .doc .serial { font-size: 9pt; color: var(--muted); }

  .meta {
    display: flex;
    justify-content: space-between;
    gap: 24px;
    margin-bottom: 20px;
  }
  .meta .client { font-size: 10pt; }
  .meta .client .h { font-size: 8pt; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin-bottom: 2px; }
  .meta .client .name { font-weight: 700; font-size: 12pt; }
  .meta dl { margin: 0; display: grid; grid-template-columns: auto auto; gap: 2px 14px; font-size: 9.5pt; }
  .meta dt { color: var(--muted); }
  .meta dd { margin: 0; font-weight: 600; text-align: end; }

  h2.doc-title { font-size: 13pt; color: var(--primary); margin: 0 0 10px; }

  table.items {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }
  table.items thead th {
    background: var(--surface);
    color: var(--primary);
    font-size: 9pt;
    text-align: start;
    padding: 8px 8px;
    border-bottom: 1px solid var(--rule);
  }
  /* Repeating header on every page the table spans. */
  table.items thead { display: table-header-group; }
  table.items tfoot { display: table-footer-group; }
  table.items tr { break-inside: avoid; page-break-inside: avoid; }
  table.items tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--surface) 60%, white); }
  table.items td { padding: 7px 8px; border-bottom: 1px solid var(--rule); vertical-align: top; }
  table.items td.num, table.items th.num { text-align: end; white-space: nowrap; }
  table.items td.uom { text-align: center; color: var(--muted); }
  table.items td.desc { width: 46%; }
  table.items td.strong { font-weight: 700; }

  .summary { display: flex; justify-content: flex-end; margin-top: 14px; break-inside: avoid; }
  table.totals { border-collapse: collapse; min-width: 260px; font-variant-numeric: tabular-nums; }
  table.totals th { text-align: start; font-weight: 500; color: var(--muted); padding: 5px 10px; }
  table.totals td { text-align: end; padding: 5px 10px; font-weight: 600; }
  table.totals tr.grand th, table.totals tr.grand td { background: var(--primary); color: #fff; font-weight: 700; }

  section.block { margin-top: 18px; break-inside: avoid; }
  section.block h2 { font-size: 9pt; text-transform: uppercase; letter-spacing: .05em; color: var(--primary); margin: 0 0 4px; border-bottom: 1px solid var(--rule); padding-bottom: 3px; }
  section.block p, section.block ul { margin: 0; font-size: 9.5pt; }
  section.block ul { padding-inline-start: 18px; }

  @media print { .no-print { display: none !important; } }
</style>
</head>
<body>
  <div class="running top">
    <span class="brand">${escapeHtml(brandName)}</span>
    <span>${escapeHtml(docLabel)}${spec.serial ? ` · ${escapeHtml(spec.serial)}` : ''}</span>
  </div>
  <div class="running bottom">
    <span>${escapeHtml(contactLine)}</span>
    <span>${escapeHtml(labels.itemsCount ?? '')}: ${computed.lines.length}</span>
  </div>

  <header class="masthead">
    <div class="who">
      ${logo ? `<img class="logo" src="${escapeHtml(logo)}" alt="${escapeHtml(brandName)}" />` : `<h1>${escapeHtml(brandName)}</h1>`}
      ${contactLine ? `<div class="contact">${escapeHtml(contactLine)}</div>` : ''}
      ${brand.address ? `<div class="contact">${escapeHtml(brand.address)}</div>` : ''}
    </div>
    <div class="doc">
      <div class="label">${escapeHtml(docLabel)}</div>
      ${spec.serial ? `<div class="serial">${escapeHtml(labels.serial ?? '')} ${escapeHtml(spec.serial)}</div>` : ''}
    </div>
  </header>

  <div class="meta">
    <div class="client">
      <div class="h">${escapeHtml(labels.billTo ?? '')}</div>
      ${clientLines.map((line, i) => `<div class="${i === 0 ? 'name' : ''}">${escapeHtml(line)}</div>`).join('')}
    </div>
    <dl>${metaRows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>
  </div>

  ${spec.title ? `<h2 class="doc-title">${escapeHtml(spec.title)}</h2>` : ''}

  <table class="items">
    <thead>
      <tr>
        <th scope="col">${escapeHtml(labels.description ?? '')}</th>
        <th scope="col" class="num">${escapeHtml(labels.qty ?? '')}</th>
        <th scope="col" class="uom">${escapeHtml(labels.uom ?? '')}</th>
        <th scope="col" class="num">${escapeHtml(labels.unitPrice ?? '')}</th>
        <th scope="col" class="num">${escapeHtml(labels.lineTotal ?? '')}</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="summary">
    <table class="totals"><tbody>${totals.join('')}</tbody></table>
  </div>

  ${section(labels.paymentTerms ?? '', spec.paymentTerms)}
  ${requirements}
  ${section(labels.notes ?? '', spec.notes)}
</body>
</html>`;

  return new TextEncoder().encode(html);
}
