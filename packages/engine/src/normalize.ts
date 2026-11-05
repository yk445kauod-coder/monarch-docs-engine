/**
 * Normalise raw model output into the canonical DocumentSpec shape.
 *
 * Models are good at *reading* a document but sloppy about *naming* fields:
 * one returns `quantity`, another `qty`; one nests the client as an object,
 * another hands back a bare string. Rejecting those outputs made the chain
 * fall through to the rule-based parser, so a capable model produced worse
 * results than a regex. This layer maps the common spellings onto the schema
 * before validation, so a good extraction is never thrown away over a
 * synonym.
 */
import type { ExtractInput } from './extract.js';

/** Arabic-Indic and Extended Arabic-Indic digits to ASCII. */
const ARABIC_DIGITS: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٫': '.', '،': ',',
};

function normalizeDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹٫]/g, (d) => ARABIC_DIGITS[d] ?? d);
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** First present, non-null value among `keys`. */
function pick(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function toStr(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Tolerates numbers, numeric strings, Arabic digits and thousands separators. */
function toNum(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const cleaned = normalizeDigits(value).replace(/[^\d.-]/g, '');
  if (cleaned === '' || cleaned === '-') return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function toNumOrNull(value: unknown): number | null {
  return toNum(value) ?? null;
}

function normalizeClient(raw: Record<string, unknown>): Record<string, unknown> {
  const source = raw.client ?? raw.customer ?? raw.clientName;
  const obj = asRecord(source);
  const name =
    toStr(obj ? pick(obj, ['name', 'clientName', 'company', 'title']) : source) ??
    toStr(pick(raw, ['clientName', 'customerName'])) ??
    '';
  if (!obj) return { name };
  return {
    name,
    address: toStr(pick(obj, ['address', 'location'])),
    email: toStr(pick(obj, ['email', 'mail'])),
    phone: toStr(pick(obj, ['phone', 'tel', 'mobile'])),
    taxId: toStr(pick(obj, ['taxId', 'taxNumber', 'vatNumber'])),
  };
}

function normalizeItem(value: unknown): Record<string, unknown> | null {
  const it = asRecord(value);
  if (!it) {
    const text = toStr(value);
    return text ? { description: text, qty: 1, uom: 'وحدة', unitPrice: null } : null;
  }
  const description =
    toStr(pick(it, ['description', 'desc', 'name', 'item', 'title', 'text'])) ?? '';
  if (description === '') return null;
  return {
    description,
    qty: toNum(pick(it, ['qty', 'quantity', 'count', 'amount', 'units'])) ?? 1,
    uom: toStr(pick(it, ['uom', 'unit', 'unitOfMeasure', 'measure'])) ?? 'وحدة',
    unitPrice: toNumOrNull(pick(it, ['unitPrice', 'price', 'rate', 'unit_price', 'unitCost'])),
    itemNote: toStr(pick(it, ['itemNote', 'note', 'notes'])),
    sourceRef: toStr(pick(it, ['sourceRef', 'ref', 'source'])),
  };
}

function normalizeRequirements(value: unknown): { text: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      const obj = asRecord(entry);
      const text = obj
        ? toStr(pick(obj, ['text', 'requirement', 'description', 'name', 'item']))
        : toStr(entry);
      return text ? { text } : null;
    })
    .filter((r): r is { text: string } => r !== null);
}

function normalizeSlides(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  const slides: Record<string, unknown>[] = [];
  for (const entry of value) {
    const obj = asRecord(entry);
    if (!obj) {
      const title = toStr(entry);
      if (title) slides.push({ title, bullets: [], layout: 'bullets' });
      continue;
    }
    const title = toStr(pick(obj, ['title', 'heading', 'name']));
    if (!title) continue;
    const bullets = Array.isArray(obj.bullets)
      ? obj.bullets.map((b) => toStr(b)).filter((b): b is string => !!b)
      : [];
    const layout = obj.layout === 'title' || obj.layout === 'closing' ? obj.layout : 'bullets';
    slides.push({ title, bullets, layout, note: toStr(obj.note) });
  }
  return slides;
}

function normalizeAssumptions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((a) => toStr(a) ?? toStr(asRecord(a)?.text)).filter((a): a is string => !!a);
}

function defaultTitle(input: ExtractInput): string {
  if (input.kind === 'invoice') return input.language === 'ar' ? 'فاتورة' : 'Invoice';
  if (input.kind === 'slides') return input.language === 'ar' ? 'عرض تقديمي' : 'Presentation';
  if (input.kind === 'sheet') return input.language === 'ar' ? 'جدول' : 'Sheet';
  return input.language === 'ar' ? 'عرض سعر' : 'Quotation';
}

/**
 * Map a raw provider payload onto the canonical field names and coerce value
 * types. Unknown keys are dropped; missing required fields get safe defaults so
 * a partial-but-useful extraction still validates instead of being discarded.
 */
export function normalizeSpec(raw: unknown, input: ExtractInput): Record<string, unknown> {
  const obj = asRecord(raw) ?? {};
  const itemsRaw = Array.isArray(obj.items) ? obj.items : [];
  const items = itemsRaw.map(normalizeItem).filter((i): i is Record<string, unknown> => i !== null);
  const firstItem = asRecord(itemsRaw[0]);

  // Tax and discount are sometimes attached to each line instead of the
  // document; lift the first line's rate up rather than lose it.
  const taxRate =
    toNum(pick(obj, ['taxRate', 'tax', 'taxPercent', 'vatRate', 'vat', 'tax_rate'])) ??
    (firstItem ? toNum(pick(firstItem, ['taxPercent', 'taxRate', 'vat'])) : undefined);
  const discount =
    toNum(pick(obj, ['discount', 'discountPercent', 'discountRate'])) ??
    (firstItem ? toNum(pick(firstItem, ['discountPercent', 'discount'])) : undefined);

  return {
    kind: input.kind,
    title: toStr(pick(obj, ['title', 'subject', 'documentTitle'])) ?? defaultTitle(input),
    currency: toStr(pick(obj, ['currency', 'currencyCode'])) ?? input.currency,
    language: input.language,
    client: normalizeClient(obj),
    items,
    taxRate: taxRate ?? null,
    discount: discount ?? null,
    paymentTerms: toStr(pick(obj, ['paymentTerms', 'terms', 'payment_terms'])),
    validityDays: toNum(pick(obj, ['validityDays', 'validity', 'validForDays', 'validDays'])),
    notes: toStr(pick(obj, ['notes', 'note', 'remarks'])),
    date: toStr(pick(obj, ['date', 'issueDate', 'issuedAt'])),
    dueDate: toStr(pick(obj, ['dueDate', 'due', 'paymentDueDate'])),
    poNumber: toStr(pick(obj, ['poNumber', 'po', 'purchaseOrder'])),
    amountPaid: toNum(pick(obj, ['amountPaid', 'paid', 'paidAmount'])),
    declaredTotal: toNum(pick(obj, ['declaredTotal', 'total', 'grandTotal'])),
    requirements: normalizeRequirements(obj.requirements),
    assumptions: normalizeAssumptions(obj.assumptions),
    slides: normalizeSlides(obj.slides),
  };
}
