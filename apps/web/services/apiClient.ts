import type { Quotation, QuoteItem } from '../types';

const BASE = (import.meta as { env?: Record<string, string> }).env?.VITE_API_URL ?? 'http://localhost:8787';

const TOKEN_KEY = 'monarch_token';

export const getToken = (): string | null => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string | null): void => {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return (await res.json()) as T;
}

export interface AuditFinding {
  code: string;
  level: 'error' | 'warn' | 'info';
  message: string;
  itemIndex?: number;
}

export interface AuditReport {
  verdict: 'blocked' | 'review' | 'ok';
  findings: AuditFinding[];
}

export interface ExtractResponse {
  spec: {
    title: string;
    currency: string;
    client: { name: string };
    items: { description: string; qty: number; uom: string; unitPrice: number | null }[];
    notes?: string;
    paymentTerms?: string;
    taxRate?: number | null;
    validityDays?: number | null;
  };
  computed: { total: string; subtotal: string; taxAmount: string };
  audit: AuditReport;
}

export interface FontDef {
  id: string;
  family: string;
  script: 'arabic' | 'latin';
  category: string;
  rtl: boolean;
  pdfSafe: boolean;
  weights: number[];
  note?: string;
}

export interface DesignPlanSlide {
  title: string;
  subtitle?: string;
  layout: string;
  bullets: string[];
  pairs: { label: string; value: string }[];
  body?: string;
  emphasis: string;
}

export interface DesignPlan {
  direction: string;
  rationale: string;
  skills: string[];
  theme: {
    background: string;
    titleWeight: number;
    scale: number;
    radius: number;
    decoration: string;
    accent2?: string;
  };
  slides: DesignPlanSlide[];
}

export interface DesignPlanResponse {
  plan: DesignPlan;
  source: 'ai' | 'rules' | 'stored';
  direction: string;
  rationale: string;
  skills: string[];
  theme: DesignPlan['theme'];
  archetypes: string[];
  html?: string;
}

/**
 * Plan a deck for an in-progress quotation. Stateless: nothing is saved, so the
 * designer can be re-run as the user edits.
 */
export async function planDesign(spec: unknown, brand?: Record<string, unknown>): Promise<DesignPlanResponse> {
  return request<DesignPlanResponse>('/design/plan', {
    method: 'POST',
    body: JSON.stringify({ spec, brand, preview: true }),
  });
}

/** The font catalogue. Arabic and Latin faces come from one endpoint. */
export async function listFonts(script?: 'arabic' | 'latin'): Promise<{ fonts: FontDef[]; stylesheetUrl: string }> {
  return request<{ fonts: FontDef[]; stylesheetUrl: string }>(`/fonts${script ? `?script=${script}` : ''}`);
}

export interface BrandRecord {
  id: string;
  name: string;
  website?: string | null;
  logo_url?: string | null;
  colors?: { primary?: string; accent?: string } | null;
  ink_color?: string | null;
  surface_color?: string | null;
  arabic_font?: string | null;
  latin_font?: string | null;
  source?: string;
}

export async function listBrands(): Promise<{ brands: BrandRecord[] }> {
  return request<{ brands: BrandRecord[] }>('/brands');
}

export interface BrandFetchResult {
  brand: {
    name?: string;
    website?: string;
    logoUrl?: string | null;
    primaryColor?: string;
    accentColor?: string;
    fonts?: string[];
  };
  signals?: { colors?: string[]; fonts?: string[]; logoCandidates?: string[] };
}

/**
 * Fetch a business website's design system: colours, fonts and logo candidates.
 * Pass apply to persist the result onto the org's brand kit.
 */
export async function fetchBrandFromWebsite(website: string, apply = false): Promise<BrandFetchResult> {
  return request<BrandFetchResult>('/brands/fetch', {
    method: 'POST',
    body: JSON.stringify({ website, apply }),
  });
}

export async function register(orgName: string, email: string, password: string) {
  return request<{ token: string; org: { id: string; name: string } }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ orgName, email, password }),
  });
}

export async function login(email: string, password: string) {
  return request<{ token: string; org: { id: string; name: string } }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

/**
 * Extraction goes through the API so the audit gate runs server-side.
 * The model never returns totals; the server computes and audits them.
 */
export async function extractQuotation(
  text: string,
  quote: Quotation,
): Promise<{ patch: Partial<Quotation>; audit: AuditReport }> {
  const data = await request<ExtractResponse>('/documents/extract', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'quote',
      language: quote.documentLanguage,
      currency: quote.currency,
      text,
    }),
  });

  const items: QuoteItem[] = data.spec.items.map((item) => ({
    ...item,
    unitPrice: item.unitPrice ?? 0,
    quantity: item.qty,
    total: (item.unitPrice ?? 0) * item.qty,
  })) as unknown as QuoteItem[];

  return {
    patch: {
      title: data.spec.title,
      currency: data.spec.currency,
      items,
      notes: data.spec.notes,
      paymentTerms: data.spec.paymentTerms,
    },
    audit: data.audit,
  };
}
