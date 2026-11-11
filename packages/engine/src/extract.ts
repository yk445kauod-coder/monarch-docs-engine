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
  /**
   * Optional audio clip. Gemini reads it inline and transcribes it as part of
   * extraction; providers that cannot handle audio fall back to `text`.
   */
  audio?: { data: Uint8Array; mimeType: string };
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
  // Models sometimes read the line items correctly but drop the client name
  // that sat in the same sentence. The name is deterministic to read, so fill
  // it from the raw text rather than failing the document on CLIENT_MISSING.
  const clientName = d.client.name.trim() || clientFromText(input.text ?? '') || '';
  return {
    kind: d.kind,
    title: d.title,
    currency: d.currency,
    language: d.language,
    client: { ...d.client, name: clientName },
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
    ...(d.dueDate === undefined ? {} : { dueDate: d.dueDate }),
    ...(d.poNumber === undefined ? {} : { poNumber: d.poNumber }),
    ...(d.amountPaid === undefined ? {} : { amountPaid: d.amountPaid }),
    ...(d.declaredTotal === undefined ? {} : { declaredTotal: d.declaredTotal }),
  };
}

const CLIENT_PATTERNS = [
  /(?:لشركة|شركة|لصالح|لعميل|العميل|إلى|الى|client)\s*[:：]?\s*([^\n،,]{2,60})/i,
];

/** Trailing punctuation a client name may pick up from a sentence. */
const CLIENT_TRIM_RE = /[\s:：.،,؛;\-–—]+$/;

/**
 * Read the client name out of free text.
 *
 * Handles both the labelled form (`العميل: شركة النيل`) and the sentence form
 * (`عرض سعر لشركة النيل للمقاولات:`), where the name trails a keyword and the
 * line ends in a colon. Trailing punctuation is trimmed so `شركة الأمل.` reads
 * as `شركة الأمل`. Returns `undefined` when no client is stated.
 */
export function clientFromText(text: string): string | undefined {
  const normalized = normalizeDigits(text);
  for (const pattern of CLIENT_PATTERNS) {
    const m = normalized.match(pattern);
    const name = m?.[1]?.replace(CLIENT_TRIM_RE, '').trim();
    if (name && name.length >= 2) return name;
  }
  return undefined;
}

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
const DESC_LABEL_RE = /^(?:بند|البند|وصف|الوصف|item|description)\s*[:：]?\s*/i;
const QTY_LABEL_RE = /^(?:الكمية|كمية|عدد|qty|quantity)\s*[:：]?/i;
const PRICE_LABEL_RE = /^(?:السعر|سعر|بسعر|price|unit\s*price)\s*[:：]?/i;
/** Column names that can appear in a header row (e.g. a CSV export). */
const HEADER_WORDS = new Set([
  'البند', 'بند', 'وصف', 'الوصف', 'بيان', 'البيان', 'item', 'items', 'description',
  'الكمية', 'كمية', 'العدد', 'عدد', 'qty', 'quantity',
  'السعر', 'سعر', 'price', 'unit price', 'الوحدة', 'وحدة', 'uom', 'unit',
  'المجموع', 'الإجمالي', 'اجمالي', 'total', 'amount', 'المبلغ',
]);

/** True when a line is only column names, so it must not become a line item. */
function isHeaderRow(line: string): boolean {
  if (/\d/.test(line)) return false;
  const tokens = line
    .split(/[,،;\t]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => HEADER_WORDS.has(t));
}

/** Label words that carry no item meaning once the numbers are gone. */
const LABEL_WORDS_RE =
  /(?:^|\s)(?:بند|البند|وصف|الوصف|بيان|البيان|item|description|بسعر|سعر|السعر|@|عدد|كمية|الكمية|qty|quantity|price)(?=\s|$)/gi;

function detectUom(line: string): string {
  for (const [re, uom] of UNIT_WORDS) if (re.test(line)) return uom;
  return 'وحدة';
}

/** Remove the leading number/unit noise so the description reads cleanly. */
function cleanDescription(line: string): string {
  return line
    .replace(/[\d.]+/g, ' ')
    .replace(LABEL_WORDS_RE, ' ')
    .replace(/[،,؛;:：]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A line that is only a description, with no number on it. In a labelled block
 * like `بند: صيانة` / `الكمية: 2` the text lives on one line and the numbers on
 * the next, so the description is carried forward to the next numbered line.
 */
function descriptionOnly(line: string): string | null {
  if (/\d/.test(line)) return null;
  if (TAX_RE.test(line) || DISCOUNT_RE.test(line) || TOTAL_RE.test(line)) return null;
  const text = line.replace(DESC_LABEL_RE, '').replace(/[:：،,؛;]+$/g, '').trim();
  return text.length >= 3 ? text : null;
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

    spec.client.name = clientFromText(text) ?? '';

    const lines = text
      .split(/\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    // A leading column-header row (e.g. a CSV export) carries no item, only
    // labels. Without this it becomes a phantom line item.
    const first = lines[0];
    if (first !== undefined && isHeaderRow(first)) lines.shift();

    // Fold a CSV row (`desc, qty, price`) into one space-separated line, since
    // the parser below splits on commas and would otherwise read the columns as
    // separate lines.
    const normalized = lines.map((line) => {
      const parts = line.split(/[,،;\t]+/).map((p) => p.trim()).filter(Boolean);
      const head = parts[0];
      const numericTail = parts.slice(1).every((p) => /^\d+(?:\.\d+)?$/.test(p));
      if (head !== undefined && parts.length >= 2 && parts.length <= 4 && numericTail && /[^\d\s]/.test(head)) {
        return parts.join(' ');
      }
      return line;
    });

    // Pass 1: merge labelled blocks. `بند: صيانة` / `الكمية: 2` / `السعر: 500`
    // describe one item spread over lines, so they are folded into a single
    // canonical `description qty price` line before parsing.
    const merged: string[] = [];
    let block: { desc?: string; qty?: number; price?: number } | null = null;
    const flush = () => {
      if (!block) return;
      if (block.desc !== undefined) {
        merged.push(
          [block.desc, block.qty ?? 1, block.price ?? block.qty ?? 0].join(' '),
        );
      }
      block = null;
    };

    for (const line of normalized) {
      const isDescLabel = DESC_LABEL_RE.test(line);
      const isQtyLabel = QTY_LABEL_RE.test(line);
      const isPriceLabel = PRICE_LABEL_RE.test(line);

      if (isDescLabel || isQtyLabel || isPriceLabel) {
        // A new description label starts a new item.
        if (isDescLabel && block?.desc !== undefined) flush();
        block ??= {};
        const nums = line.match(/\d+(?:\.\d+)?/g);
        if (isDescLabel) {
          const name = line.replace(DESC_LABEL_RE, '').replace(/[:：،,؛;]+$/g, '').trim();
          if (name) block.desc = name;
        } else if (isQtyLabel && nums?.length) {
          block.qty = Number(nums[0]);
        } else if (isPriceLabel && nums?.length) {
          block.price = Number(nums[nums.length - 1]);
        }
        // A labelled line can also close a block once it has a description.
        if (block.desc !== undefined && block.qty !== undefined && block.price !== undefined) flush();
        continue;
      }

      flush();
      merged.push(line);
    }
    flush();

    const items: DocumentSpec['items'] = [];
    let pending: string | null = null;
    for (const rawLine of merged.join('\n').split(/\n|[،,؛;]|(?:\s+و\s+)/)) {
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
      if (!numbers?.length) {
        // Text-only line: remember it as the description for the next numbers.
        pending = descriptionOnly(line);
        continue;
      }

      // Prefer the line's own description when it has one; only fall back to the
      // carried label text when the line itself cleans down to nothing.
      const description = cleanDescription(line) || pending;
      pending = null;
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
