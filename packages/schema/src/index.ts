export * from './agent.js';
import { z } from 'zod';

export * from './fonts.js';
export * from './design.js';

/**
 * DocumentSpec is the single source of truth produced by extraction.
 * The LLM may only produce this shape — never totals, never files.
 */
export const QuoteItemSchema = z.object({
  description: z.string().min(1),
  qty: z.number(),
  uom: z.string().min(1),
  /** null means "not priced yet" (not found in the price list). */
  unitPrice: z.number().nullable(),
  itemNote: z.string().optional(),
  /** Where this line came from in the source document, for REQ_NOT_COVERED tracing. */
  sourceRef: z.string().optional(),
});

export const ClientSchema = z.object({
  name: z.string(),
  address: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  taxId: z.string().optional(),
});

export const RequirementSchema = z.object({
  text: z.string().min(1),
  sourceRef: z.string().optional(),
});

export const SlideSchema = z.object({
  title: z.string().min(1),
  /** Bullet points; kept short so a slide never overflows. */
  bullets: z.array(z.string()).default([]),
  /** Optional speaker note, not rendered on the slide face. */
  note: z.string().optional(),
  layout: z.enum(['title', 'bullets', 'closing']).default('bullets'),
});
export type Slide = z.infer<typeof SlideSchema>;

export const DocumentSpecSchema = z.object({
  kind: z.enum(['quote', 'invoice', 'slides', 'sheet']),
  title: z.string().min(1),
  currency: z.string().min(1),
  language: z.enum(['ar', 'en']),
  client: ClientSchema,
  items: z.array(QuoteItemSchema),
  taxRate: z.number().nullable().optional(),
  discount: z.number().nullable().optional(),
  paymentTerms: z.string().optional(),
  validityDays: z.number().int().nullable().optional(),
  notes: z.string().optional(),
  date: z.string().optional(),
  serial: z.string().optional(),
  /** A total read from the source document, compared against the computed total. */
  declaredTotal: z.number().nullable().optional(),
  /** Requirements extracted from a requirements file, checked by REQ_NOT_COVERED. */
  requirements: z.array(RequirementSchema).default([]),
  /** What the extractor assumed, surfaced for human review. */
  assumptions: z.array(z.string()).default([]),
  /** Slide deck outline. Only used when kind is 'slides'. */
  slides: z.array(SlideSchema).default([]),
  /** Invoice due date, ISO-ish. Used when kind is 'invoice'. */
  dueDate: z.string().optional(),
  /** Amount already paid against an invoice; the balance is total - paid. */
  amountPaid: z.number().nullable().optional(),
  /** The customer's purchase-order reference, printed on invoices. */
  poNumber: z.string().optional(),
});

export type QuoteItem = z.infer<typeof QuoteItemSchema>;
export type Client = z.infer<typeof ClientSchema>;
export type DocumentSpec = z.infer<typeof DocumentSpecSchema>;

export const BrandKitSchema = z.object({
  name: z.string(),
  /** Business website. Used to fetch the design system, logo and fonts. */
  website: z.string().nullable().optional(),
  logoUrl: z.string().nullable().optional(),
  /** Alternate logo for dark surfaces. */
  logoDarkUrl: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  taxId: z.string().nullable().optional(),
  primaryColor: z.string().default('#0B1B3A'),
  accentColor: z.string().default('#F59E0B'),
  /** Text and surface tokens pulled from the site's design system. */
  inkColor: z.string().default('#111827'),
  surfaceColor: z.string().default('#F8FAFC'),
  /** Separate font choices so a document can pair an Arabic and a Latin face. */
  arabicFont: z.string().default('ibm-plex-arabic'),
  latinFont: z.string().default('inter'),
  fontFamily: z.string().default('Reem Kufi'),
  templateId: z.string().default('professional'),
  /** Provenance of the brand kit, shown in the UI. */
  source: z.enum(['manual', 'website']).default('manual'),
  fetchedAt: z.string().nullable().optional(),
});
export type BrandKit = z.infer<typeof BrandKitSchema>;

export const PriceItemSchema = z.object({
  description: z.string(),
  uom: z.string(),
  unitPrice: z.number(),
  sku: z.string().optional(),
});
export type PriceItem = z.infer<typeof PriceItemSchema>;

export const HistoryLineSchema = z.object({
  clientName: z.string(),
  description: z.string(),
  unitPrice: z.number(),
});
export type HistoryLine = z.infer<typeof HistoryLineSchema>;

export type AuditLevel = 'error' | 'warn' | 'info';

export interface AuditFinding {
  code: AuditCode;
  level: AuditLevel;
  message: string;
  /** Index into spec.items when the finding is about a specific line. */
  itemIndex?: number;
}

export type AuditVerdict = 'blocked' | 'review' | 'ok';

export interface AuditReport {
  verdict: AuditVerdict;
  findings: AuditFinding[];
}

/**
 * Audit rule table. `level` is the authority; the verdict is derived from it,
 * never from the LLM.
 */
export const AUDIT_CODES = {
  CLIENT_MISSING: { level: 'error', message: 'اسم العميل مفقود' },
  NO_ITEMS: { level: 'error', message: 'لا توجد بنود في المستند' },
  BAD_DATE: { level: 'error', message: 'التاريخ غير صالح' },
  BAD_QTY: { level: 'error', message: 'كمية غير صالحة' },
  NEG_PRICE: { level: 'error', message: 'سعر سالب' },
  TOTAL_MISMATCH: { level: 'error', message: 'الإجمالي المحسوب لا يطابق الإجمالي المعلن' },
  PRICE_MISMATCH: { level: 'warn', message: 'السعر يختلف عن قائمة الأسعار' },
  DIFF_FROM_HISTORY: { level: 'warn', message: 'السعر يختلف عن عرض سابق لنفس العميل' },
  HIGH_DISCOUNT: { level: 'warn', message: 'خصم مرتفع يحتاج مراجعة' },
  DUPLICATE: { level: 'warn', message: 'بند مكرر' },
  ZERO_PRICE: { level: 'warn', message: 'سعر صفر' },
  REQ_NOT_COVERED: { level: 'warn', message: 'متطلب غير مغطى بأي بند' },
  TAX_DIFFERS: { level: 'warn', message: 'نسبة الضريبة تختلف عن الافتراضي' },
  NO_PAYMENT_TERMS: { level: 'warn', message: 'شروط الدفع مفقودة' },
  NO_VALIDITY: { level: 'warn', message: 'مدة الصلاحية مفقودة' },
  NOT_IN_PRICELIST: { level: 'info', message: 'بند خارج قائمة الأسعار' },
  DUE_DATE_MISSING: { level: 'error', message: 'تاريخ استحقاق الفاتورة مفقود' },
  PAID_EXCEEDS_TOTAL: { level: 'error', message: 'المبلغ المدفوع أكبر من الإجمالي' },
} as const satisfies Record<string, { level: AuditLevel; message: string }>;

export type AuditCode = keyof typeof AUDIT_CODES;

export function verdictFor(findings: AuditFinding[]): AuditVerdict {
  if (findings.some((f) => f.level === 'error')) return 'blocked';
  if (findings.some((f) => f.level === 'warn')) return 'review';
  return 'ok';
}

export interface ComputedLine {
  description: string;
  qty: string;
  unitPrice: string;
  lineTotal: string;
}

/** All money values are decimal strings — never floats. */
export interface ComputedDoc {
  lines: ComputedLine[];
  subtotal: string;
  discountAmount: string;
  taxRate: string;
  taxAmount: string;
  total: string;
  /** Paid-to-date and the remaining balance. Zero/total for non-invoices. */
  amountPaid: string;
  balanceDue: string;
}
