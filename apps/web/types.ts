
export interface QuoteItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  uom: string; // Unit of Measure
  itemNote?: string;
}

export interface CompanyInfo {
  name: string;
  address: string;
  email?: string;
  phone: string;
  taxNumber?: string;
  logo?: string;
  defaultCurrency: string;
}

export interface ClientInfo {
  name: string;
  address: string;
  email?: string;
  phone: string;
}

export type TemplateType = 
  | 'professional' | 'office2010' | 'formal' | 'silk_gradient' | 'aura_gradient';

export type FontType = 
  | 'tajawal' | 'cairo' | 'amiri' | 'almarai' | 'lalezar' | 'reem' | 'changa' 
  | 'lateef' | 'lemonada' | 'katibeh' | 'aref' | 'vibes' | 'noto'
  | 'scheherazade' | 'ibm' | 'messiri' | 'kufam' | 'harmattan' | 'jomhuria' | 'miriam';

export type DocumentLanguage = 'ar' | 'en';

/** Brand kit used to lock the document to the company identity. */
export interface BrandKit {
  name: string;
  website?: string;
  logoUrl?: string;
  primaryColor: string;
  accentColor: string;
  inkColor: string;
  surfaceColor: string;
  /** Separate faces so a document can pair an Arabic and a Latin typeface. */
  arabicFont: string;
  latinFont: string;
  source: 'manual' | 'website';
}

export interface Quotation {
  id: string;
  serialNumber: string;
  date: string;
  expiryDate: string;
  currency: string;
  items: QuoteItem[];
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
  notes: string;
  paymentTerms: string;
  company: CompanyInfo;
  client: ClientInfo;
  title: string;
  templateId: TemplateType;
  fontFamily: FontType;
  documentLanguage: DocumentLanguage;
  signatureLabel?: string;
  showSignature: boolean;
  lastUpdated?: number;
  labels: Record<string, string>; // Allow real-time editing of static labels
  /** Company identity that the documents are locked to. */
  brand: BrandKit;
  /** quote | invoice — invoices add a due date, PO number and paid amount. */
  kind: DocumentKind;
  /** Discount as a percentage of the subtotal. */
  discount?: number;
  /** Invoice due date (ISO-ish). */
  dueDate?: string;
  /** Customer purchase-order reference, printed on invoices. */
  poNumber?: string;
  /** Amount already paid against an invoice. */
  amountPaid?: number;
}

export type DocumentKind = 'quote' | 'invoice' | 'slides' | 'sheet';

export enum ExportFormat {
  PDF = 'pdf',
  HTML = 'html',
  DOC = 'doc',
  IMAGE = 'image'
}
