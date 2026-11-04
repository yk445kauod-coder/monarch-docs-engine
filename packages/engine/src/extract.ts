import { DocumentSpecSchema, type DocumentSpec } from '@monarch/schema';

export class ExtractError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'ExtractError';
  }
}

export interface ExtractInput {
  kind: DocumentSpec['kind'];
  language: DocumentSpec['language'];
  currency: string;
  /** Plain text, a transcript, or the text of a requirements file. */
  text: string;
}

/**
 * A model-backed or rule-backed extractor. It may only return the
 * DocumentSpec shape — never totals, never a file, never an audit verdict.
 */
export interface ExtractProvider {
  readonly name: string;
  extract(input: ExtractInput): Promise<unknown>;
}

const EMPTY_SPEC = (input: ExtractInput): DocumentSpec => ({
  kind: input.kind,
  title: input.language === 'ar' ? 'مستند جديد' : 'New document',
  currency: input.currency,
  language: input.language,
  client: { name: '' },
  items: [],
  requirements: [],
  assumptions: [],
  slides: [],
});

/**
 * Runs the provider, validates the output against the schema, and strips
 * anything the provider was not allowed to send (e.g. a `total`).
 */
export async function extractDocument(
  input: ExtractInput,
  provider: ExtractProvider,
): Promise<DocumentSpec> {
  let raw: unknown;
  try {
    raw = await provider.extract(input);
  } catch (cause) {
    throw new ExtractError(`Extraction provider "${provider.name}" failed`, cause);
  }

  const parsed = DocumentSpecSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ExtractError(
      `Extraction provider "${provider.name}" returned an invalid document`,
      parsed.error,
    );
  }

  // Whitelist: rebuild from known fields so unknown keys cannot leak through.
  const d = parsed.data;
  return {
    kind: d.kind,
    title: d.title,
    currency: d.currency,
    language: d.language,
    client: d.client,
    items: d.items,
    requirements: d.requirements,
    assumptions: d.assumptions,
    slides: d.slides,
    ...(d.taxRate === undefined ? {} : { taxRate: d.taxRate }),
    ...(d.discount === undefined ? {} : { discount: d.discount }),
    ...(d.paymentTerms === undefined ? {} : { paymentTerms: d.paymentTerms }),
    ...(d.validityDays === undefined ? {} : { validityDays: d.validityDays }),
    ...(d.notes === undefined ? {} : { notes: d.notes }),
    ...(d.date === undefined ? {} : { date: d.date }),
    ...(d.serial === undefined ? {} : { serial: d.serial }),
    ...(d.declaredTotal === undefined ? {} : { declaredTotal: d.declaredTotal }),
  };
}

const CLIENT_PATTERNS = [
  /(?:لشركة|شركة|لصالح|لعميل|العميل|إلى|الى|client)\s*[:：]?\s*([^\n،,]{2,60})/i,
];

/** Arabic-Indic and Extended Arabic-Indic digits to ASCII. */
const ARABIC_DIGITS: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٫': '.', '،': ',',
};

export function normalizeDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹٫]/g, (d) => ARABIC_DIGITS[d] ?? d);
}

const UNIT_WORDS: [RegExp, string][] = [
  [/ساعات|ساعة|hour/i, 'ساعة'],
  [/أيام|يوم|day/i, 'يوم'],
  [/أشهر|شهر|month/i, 'شهر'],
  [/كرتون|carton/i, 'كرتون'],
  [/متر|meter|m2|م٢/i, 'متر'],
  [/كيلو|kg/i, 'كجم'],
  [/قطعة|حبة|pcs|piece/i, 'قطعة'],
  [/وحدة|unit/i, 'وحدة'],
];

const TAX_RE = /ضريبة|ضرائب|vat|tax/i;
const DISCOUNT_RE = /خصم|discount/i;
const TOTAL_RE = /إجمالي|اجمالي|المجموع|total/i;
const PERCENT_RE = /(\d+(?:\.\d+)?)\s*%/;

function detectUom(line: string): string {
  for (const [re, uom] of UNIT_WORDS) if (re.test(line)) return uom;
  return 'وحدة';
}

/** Remove the leading number/unit noise so the description reads cleanly. */
function cleanDescription(line: string): string {
  return line
    .replace(/[\d.]+/g, ' ')
    .replace(/بسعر|سعر|@|عدد|كمية|qty|price/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic fallback used when no model provider is configured or when the
 * model is unavailable. Never throws for empty input.
 */
export const ruleBasedProvider: ExtractProvider = {
  name: 'rule-based',
  async extract(input: ExtractInput): Promise<DocumentSpec> {
    const spec = EMPTY_SPEC(input);
    const raw = input.text ?? '';
    if (!raw.trim()) return spec;

    const text = normalizeDigits(raw);

    for (const pattern of CLIENT_PATTERNS) {
      const m = text.match(pattern);
      if (m?.[1]) {
        spec.client.name = m[1].trim();
        break;
      }
    }

    const items: DocumentSpec['items'] = [];
    for (const rawLine of text.split(/\n|[،,؛;]|(?:\s+و\s+)/)) {
      const line = rawLine.trim();
      if (!line || line.length < 2) continue;

      // A line that only carries tax, discount or a total is metadata, not an item.
      if (TAX_RE.test(line)) {
        const pct = PERCENT_RE.exec(line);
        if (pct) spec.taxRate = Number(pct[1]);
        continue;
      }
      if (DISCOUNT_RE.test(line)) {
        const pct = PERCENT_RE.exec(line);
        if (pct) spec.discount = Number(pct[1]);
        continue;
      }
      if (TOTAL_RE.test(line) && !/بسعر|سعر/.test(line)) {
        const nums = line.match(/\d+(?:\.\d+)?/g);
        if (nums?.length) spec.declaredTotal = Number(nums[nums.length - 1]);
        continue;
      }

      const numbers = line.match(/\d+(?:\.\d+)?/g);
      if (!numbers?.length) continue;

      const description = cleanDescription(line);
      if (!description) continue;

      const qty = Number(numbers[0]);
      // With one number the line states a price; with two, a quantity and a price.
      const unitPrice = numbers.length > 1 ? Number(numbers[numbers.length - 1]) : qty;
      const quantity = numbers.length > 1 ? qty : 1;
      if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) continue;

      items.push({ description, qty: quantity, uom: detectUom(line), unitPrice });
    }

    spec.items = items;
    if (items.length === 0 && text.trim()) {
      spec.assumptions.push(
        input.language === 'ar'
          ? 'لم يتم التعرف على أي بنود — أضفها يدوياً'
          : 'No line items recognised — add them manually',
      );
    }
    return spec;
  },
};
