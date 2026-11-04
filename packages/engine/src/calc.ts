import Decimal from 'decimal.js';
import type { ComputedDoc, DocumentSpec } from '@monarch/schema';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

const MONEY = 2;

const money = (d: Decimal): string => d.toFixed(MONEY);
const rate = (n: number): string => new Decimal(n).toString();

/**
 * All money math for Monarch. Pure function: no DB, no network, no clock.
 * Every value returned is a decimal string.
 */
export function calc(spec: DocumentSpec): ComputedDoc {
  const lines = spec.items.map((item) => {
    const qty = new Decimal(item.qty || 0);
    const unitPrice = new Decimal(item.unitPrice ?? 0);
    return {
      description: item.description,
      qty: qty.toString(),
      unitPrice: money(unitPrice),
      lineTotal: money(qty.times(unitPrice)),
    };
  });

  const subtotal = lines.reduce((acc, l) => acc.plus(l.lineTotal), new Decimal(0));

  const discountPct = new Decimal(spec.discount ?? 0);
  const discountAmount = subtotal.times(discountPct).dividedBy(100);

  const taxable = subtotal.minus(discountAmount);
  const taxRateValue = new Decimal(spec.taxRate ?? 0);
  const taxAmount = taxable.times(taxRateValue).dividedBy(100);
  const total = taxable.plus(taxAmount);

  const amountPaid = new Decimal(spec.amountPaid ?? 0);
  const balanceDue = total.minus(amountPaid);

  return {
    lines,
    subtotal: money(subtotal),
    discountAmount: money(discountAmount),
    taxRate: rate(spec.taxRate ?? 0),
    taxAmount: money(taxAmount),
    total: money(total),
    amountPaid: money(amountPaid),
    balanceDue: money(balanceDue),
  };
}
