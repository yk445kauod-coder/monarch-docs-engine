import Decimal from 'decimal.js';
import {
  AUDIT_CODES,
  verdictFor,
  type AuditFinding,
  type AuditReport,
  type ComputedDoc,
  type DocumentSpec,
  type HistoryLine,
  type PriceItem,
} from '@monarch/schema';

export interface AuditDefaults {
  taxRate: number;
  highDiscountThreshold: number;
}

export interface AuditInputs {
  spec: DocumentSpec;
  computed: ComputedDoc;
  priceList: PriceItem[];
  history: HistoryLine[];
  defaults: AuditDefaults;
}

const normalize = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

const money = (n: number | null | undefined): Decimal => new Decimal(n ?? 0);

const differsByAtLeastOneCent = (a: Decimal, b: Decimal): boolean =>
  a.minus(b).abs().greaterThanOrEqualTo('0.01');

const isParseableDate = (value: string): boolean => {
  if (!Number.isNaN(Date.parse(value))) return true;
  return /^\d{1,4}[/\-.]\d{1,2}[/\-.]\d{1,4}$/.test(value.trim());
};

const find = (priceList: PriceItem[], description: string): PriceItem | undefined =>
  priceList.find((p) => normalize(p.description) === normalize(description));

/**
 * Rule-based audit. The verdict is derived from the rule levels by code,
 * never from the LLM.
 */
export function audit(input: AuditInputs): AuditReport {
  const { spec, computed, priceList, history, defaults } = input;
  const findings: AuditFinding[] = [];

  const push = (
    code: keyof typeof AUDIT_CODES,
    itemIndex?: number,
    messageOverride?: string,
  ): void => {
    const entry = AUDIT_CODES[code];
    findings.push({
      code,
      level: entry.level,
      message: messageOverride ?? entry.message,
      ...(itemIndex === undefined ? {} : { itemIndex }),
    });
  };

  if (!spec.client.name || normalize(spec.client.name) === '') push('CLIENT_MISSING');
  if (spec.items.length === 0) push('NO_ITEMS');

  if (spec.date && !isParseableDate(spec.date)) push('BAD_DATE');

  spec.items.forEach((item, i) => {
    if (item.qty <= 0) push('BAD_QTY', i);
    if (item.unitPrice !== null && item.unitPrice < 0) push('NEG_PRICE', i);
    if (item.unitPrice === 0) push('ZERO_PRICE', i);
  });

  if (spec.declaredTotal !== null && spec.declaredTotal !== undefined) {
    if (differsByAtLeastOneCent(money(spec.declaredTotal), new Decimal(computed.total))) {
      push(
        'TOTAL_MISMATCH',
        undefined,
        `الإجمالي المعلن ${spec.declaredTotal} لا يطابق المحسوب ${computed.total}`,
      );
    }
  }

  // Duplicate line descriptions.
  const seen = new Map<string, number>();
  spec.items.forEach((item, i) => {
    const key = normalize(item.description);
    if (seen.has(key)) push('DUPLICATE', i);
    else seen.set(key, i);
  });

  // Price list comparisons (only meaningful when a price list exists).
  if (priceList.length > 0) {
    spec.items.forEach((item, i) => {
      const match = find(priceList, item.description);
      if (!match) {
        push('NOT_IN_PRICELIST', i);
        return;
      }
      if (item.unitPrice !== null && item.unitPrice > 0) {
        if (differsByAtLeastOneCent(money(item.unitPrice), money(match.unitPrice))) {
          push('PRICE_MISMATCH', i, `سعر "${item.description}" يختلف عن قائمة الأسعار (${match.unitPrice})`);
        }
      }
    });
  }

  // Comparison against prior quotes for the same client.
  if (history.length > 0 && spec.client.name) {
    const clientName = normalize(spec.client.name);
    spec.items.forEach((item, i) => {
      const prior = history.find(
        (h) =>
          normalize(h.clientName) === clientName &&
          normalize(h.description) === normalize(item.description),
      );
      if (
        prior &&
        item.unitPrice !== null &&
        item.unitPrice > 0 &&
        differsByAtLeastOneCent(money(item.unitPrice), money(prior.unitPrice))
      ) {
        push('DIFF_FROM_HISTORY', i, `سعر "${item.description}" يختلف عن عرض سابق (${prior.unitPrice})`);
      }
    });
  }

  if ((spec.discount ?? 0) > defaults.highDiscountThreshold) push('HIGH_DISCOUNT');

  // Requirements coverage.
  const haystack = spec.items.map((i) => normalize(i.description)).join(' | ');
  spec.requirements.forEach((req) => {
    const needle = normalize(req.text);
    if (!haystack.includes(needle)) {
      push('REQ_NOT_COVERED', undefined, `متطلب غير مغطى: ${req.text}`);
    }
  });

  if (spec.taxRate !== null && spec.taxRate !== undefined && spec.taxRate !== defaults.taxRate) {
    push('TAX_DIFFERS', undefined, `الضريبة ${spec.taxRate}% تختلف عن الافتراضي ${defaults.taxRate}%`);
  }
  if (!spec.paymentTerms || normalize(spec.paymentTerms) === '') push('NO_PAYMENT_TERMS');

  // Invoices settle on a due date, not a validity window.
  const isInvoice = spec.kind === 'invoice';
  if (isInvoice) {
    if (!spec.dueDate || !isParseableDate(spec.dueDate)) push('DUE_DATE_MISSING');
    if (new Decimal(computed.amountPaid).greaterThan(computed.total)) push('PAID_EXCEEDS_TOTAL');
  } else if (spec.validityDays === null || spec.validityDays === undefined) {
    push('NO_VALIDITY');
  }

  return { verdict: verdictFor(findings), findings };
}
