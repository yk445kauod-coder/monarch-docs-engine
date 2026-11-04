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
