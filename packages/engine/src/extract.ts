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

const LINE_PATTERN =
  /([^\n،,؛;]{2,80}?)\s*(?:عدد|كمية|qty)?\s*(\d+(?:\.\d+)?)\s*(?:بسعر|سعر|@)?\s*(\d+(?:\.\d+)?)/i;

/**
 * Deterministic fallback used when no model provider is configured or when the
 * model is unavailable. Never throws for empty input.
 */
export const ruleBasedProvider: ExtractProvider = {
  name: 'rule-based',
  async extract(input: ExtractInput): Promise<DocumentSpec> {
    const spec = EMPTY_SPEC(input);
    const text = input.text ?? '';
    if (!text.trim()) return spec;

    for (const pattern of CLIENT_PATTERNS) {
      const m = text.match(pattern);
      if (m?.[1]) {
        spec.client.name = m[1].trim();
        break;
      }
    }

    const items: DocumentSpec['items'] = [];
    for (const rawLine of text.split(/[\n،,؛;]/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const m = line.match(LINE_PATTERN);
      if (!m) continue;
      const description = m[1]!.trim();
      const qty = Number(m[2]);
      const unitPrice = Number(m[3]);
      if (!description || !Number.isFinite(qty) || !Number.isFinite(unitPrice)) continue;
      items.push({ description, qty, uom: 'وحدة', unitPrice });
    }
    spec.items = items;
    return spec;
  },
};
