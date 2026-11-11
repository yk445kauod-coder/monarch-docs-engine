import type { Quotation, QuoteItem, DocumentKind } from '../types';

const BASE = (import.meta as { env?: Record<string, string> }).env?.VITE_API_URL ?? '';

const TOKEN_KEY = 'monarch_token';

export const getToken = (): string | null => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string | null): void => {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
};

/** An API failure that keeps the status and the server's error code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? `${code} (${status})`);
    this.name = 'ApiError';
  }
}

/** Auth header for the calls that cannot go through `request` (e.g. sends). */
export function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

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
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? 'request_failed');
  }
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
    kind?: DocumentKind;
    title: string;
    currency: string;
    client: { name: string };
    items: { description: string; qty: number; uom: string; unitPrice: number | null }[];
    notes?: string;
    paymentTerms?: string;
    taxRate?: number | null;
    validityDays?: number | null;
    discount?: number | null;
    dueDate?: string;
    poNumber?: string;
    amountPaid?: number | null;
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

export interface SelectedSkill {
  id: string;
  title: string;
  reason: string;
}

export interface DesignPlanResponse {
  plan: DesignPlan;
  source: 'ai' | 'rules' | 'stored';
  direction: string;
  rationale: string;
  skills: string[];
  skillDetails?: SelectedSkill[];
  theme: DesignPlan['theme'];
  archetypes: string[];
  html?: string;
}

/**
 * Plan a deck for an in-progress quotation. Stateless: nothing is saved, so the
 * designer can be re-run as the user edits.
 */
export async function planDesign(spec: unknown, brand?: unknown): Promise<DesignPlanResponse> {
  return request<DesignPlanResponse>('/design/plan', {
    method: 'POST',
    body: JSON.stringify({ spec, brand, preview: true }),
  });
}

export interface DesignPreviewResponse {
  html: string;
  slideCount: number;
  archetypes: string[];
}

/**
 * Render the design studio's current (possibly hand-edited) plan to preview
 * HTML. Stateless: no model call and nothing persisted, so it can run on every
 * edit.
 */
export async function previewDesign(
  plan: DesignPlan,
  options: { language?: 'ar' | 'en'; brand?: unknown } = {},
): Promise<DesignPreviewResponse> {
  return request<DesignPreviewResponse>('/design/preview', {
    method: 'POST',
    body: JSON.stringify({ plan, language: options.language ?? 'ar', brand: options.brand }),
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

export interface BrandInput {
  name: string;
  website?: string;
  logoUrl?: string;
  email?: string;
  phone?: string;
  address?: string;
  taxId?: string;
  primaryColor?: string;
  accentColor?: string;
  inkColor?: string;
  surfaceColor?: string;
  arabicFont?: string;
  latinFont?: string;
  templateId?: string;
  isDefault?: boolean;
}

export async function createBrand(brand: BrandInput): Promise<{ brand: BrandRecord }> {
  return request<{ brand: BrandRecord }>('/brands', { method: 'POST', body: JSON.stringify(brand) });
}

export async function updateBrand(id: string, brand: Partial<BrandInput>): Promise<{ brand: BrandRecord }> {
  return request<{ brand: BrandRecord }>(`/brands/${id}`, {
    method: 'PUT',
    body: JSON.stringify(brand),
  });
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

/**
 * Ingest a whole site: scan several URLs in order and merge what each one
 * teaches us. The first URL that yields a brand is persisted, and the rest
 * only fill gaps, so the result is never a guess about which page won.
 */
export async function ingestBrandFromUrls(urls: string[]): Promise<{
  applied: BrandFetchResult['brand'];
  pages: { url: string; brand: BrandFetchResult['brand']; warnings: string[] }[];
}> {
  return request('/brands/ingest', {
    method: 'POST',
    body: JSON.stringify({ urls }),
  });
}

export interface TemplateRecord {
  id: string;
  name: string;
  kind: string;
  plan?: DesignPlan | null;
  source: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export async function listTemplates(): Promise<{ templates: TemplateRecord[] }> {
  return request<{ templates: TemplateRecord[] }>('/templates');
}

export async function createTemplate(input: {
  name: string;
  kind?: string;
  plan?: unknown;
  source?: 'manual' | 'ai' | 'upload';
  isDefault?: boolean;
}): Promise<{ template: TemplateRecord }> {
  return request<{ template: TemplateRecord }>('/templates', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateTemplate(
  id: string,
  input: { name?: string; plan?: unknown; isDefault?: boolean },
): Promise<{ template: TemplateRecord }> {
  return request<{ template: TemplateRecord }>(`/templates/${id}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function deleteTemplate(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/templates/${id}`, { method: 'DELETE' });
}

/** Reverse-engineer a template from an uploaded outline or deck. */
export async function templateFromFile(file: File, name?: string): Promise<{ template: TemplateRecord }> {
  const form = new FormData();
  form.append('file', file, file.name);
  if (name) form.append('name', name);
  const res = await fetch(`${BASE}/templates/from-file`, { method: 'POST', headers: authHeaders(), body: form });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'upload_failed', body.error);
  }
  return (await res.json()) as { template: TemplateRecord };
}

/** Upload a logo image and get back a URL the brand kit can point at. */
export async function uploadLogo(file: File): Promise<{ url: string }> {
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch(`${BASE}/brands/logo`, { method: 'POST', headers: authHeaders(), body: form });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'upload_failed', body.error);
  }
  return (await res.json()) as { url: string };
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

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
}

export interface SessionUser {
  id: string;
  email: string;
  role: string;
  org_id: string;
  org_name: string;
  plan: string;
  isPlatformAdmin?: boolean;
  planExpiresAt?: string | null;
  unreadNotifications?: number;
  usage?: { period: string; documentsCreated: number; rendersCount: number; llmTokens: number };
  planDetail?: {
    id: string;
    name: string;
    priceMonthlyUsd: number;
    documentsPerMonth: number | null;
    seats: number | null;
    seatsUsed?: number;
    whatsappEnabled?: boolean;
    webhooksEnabled?: boolean;
    mcpEnabled?: boolean;
    telegramEnabled?: boolean;
  };
}

export async function me(): Promise<SessionUser> {
  // `/me` returns the plan as an object; keep the id available as a plain string too.
  const raw = await request<Omit<SessionUser, 'plan'> & { plan: string | NonNullable<SessionUser['planDetail']> }>('/me');
  const detail = typeof raw.plan === 'object' ? raw.plan : undefined;
  return { ...raw, plan: detail ? detail.id : (raw.plan as string), planDetail: detail };
}

export interface PlanRecord {
  id: string;
  name: string;
  priceMonthlyUsd: number;
  priceMonthlyEgp: number;
  tagline: string | null;
  documentsPerMonth: number | null;
  seats: number | null;
  whatsappEnabled: boolean;
  webhooksEnabled: boolean;
  mcpEnabled: boolean;
  telegramEnabled: boolean;
}

export async function listPlans(): Promise<{ plans: PlanRecord[] }> {
  return request<{ plans: PlanRecord[] }>('/pricing');
}

// ------------------------------------------------------------------ billing

export interface BillingInfo {
  instapayIpa: string;
  supportEmail: string;
  contactWhatsapp: string;
  foreignNote: string;
  foreignPlanName: string;
  /** Every way to reach the team, in display order. */
  contact: ContactChannels;
  plans: {
    id: string;
    name: string;
    priceMonthlyEgp: number;
    priceMonthlyUsd: number;
    tagline: string | null;
    documentsPerMonth: number | null;
  }[];
}

export interface PaymentRequest {
  id: string;
  planId: string;
  method: string;
  reference: string;
  amount: number;
  currency: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  payerName: string | null;
  payerIpa: string | null;
  proofKey: string | null;
  proofNote: string | null;
  reviewNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export async function billingInfo(): Promise<BillingInfo> {
  return request<BillingInfo>('/billing/info');
}

export async function listPaymentRequests(): Promise<{ requests: PaymentRequest[] }> {
  return request<{ requests: PaymentRequest[] }>('/billing/requests');
}

export async function createPaymentRequest(
  planId: 'pro' | 'agency',
): Promise<{ request: PaymentRequest; instapayIpa: string; supportEmail: string }> {
  return request('/billing/requests', { method: 'POST', body: JSON.stringify({ planId, currency: 'EGP' }) });
}

export async function submitPaymentProof(
  id: string,
  proof: { payerName?: string; payerIpa?: string; proofKey?: string; proofNote?: string },
): Promise<{ request: PaymentRequest }> {
  return request(`/billing/requests/${id}/proof`, { method: 'POST', body: JSON.stringify(proof) });
}

export async function redeemCode(code: string): Promise<{ ok: boolean; planId: string; expiresAt: string | null }> {
  return request('/billing/redeem', { method: 'POST', body: JSON.stringify({ code }) });
}

// ------------------------------------------------------------ notifications

export interface NotificationRecord {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export async function listNotifications(): Promise<{ notifications: NotificationRecord[]; unread: number }> {
  return request('/notifications');
}

export async function markNotificationsRead(ids?: string[]): Promise<{ ok: boolean; updated: number }> {
  return request('/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) });
}

export async function registerDevice(input: {
  token: string;
  platform?: 'web' | 'android' | 'ios' | 'desktop';
  label?: string;
}): Promise<{ ok: boolean }> {
  return request('/devices', { method: 'POST', body: JSON.stringify(input) });
}

// ------------------------------------------------------------------ admin

export interface AdminStats {
  orgs: number;
  users: number;
  documents: number;
  pendingPayments: number;
  activeCodes: number;
  byPlan: { plan: string; count: number }[];
  revenue: { currency: string; total: number }[];
}

export interface AdminOrg {
  id: string;
  name: string;
  plan: string;
  plan_started_at: string | null;
  plan_expires_at: string | null;
  created_at: string;
  users: number;
  documents: number;
}

export interface AdminUser {
  id: string;
  email: string;
  role: string;
  is_platform_admin: boolean;
  org_id: string;
  org_name: string;
  created_at: string;
}

export interface RedeemCodeRecord {
  id: string;
  planId: string;
  codeHint: string;
  durationDays: number;
  maxUses: number;
  usedCount: number;
  note: string | null;
  expiresAt: string | null;
  disabled: boolean;
  createdAt: string;
}

export async function adminStats(): Promise<AdminStats> {
  return request('/admin/stats');
}

export async function adminOrgs(q?: string): Promise<{ orgs: AdminOrg[] }> {
  return request(`/admin/orgs${q ? `?q=${encodeURIComponent(q)}` : ''}`);
}

export async function adminUsers(q?: string): Promise<{ users: AdminUser[] }> {
  return request(`/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
}

export async function adminSetOrgPlan(
  orgId: string,
  planId: 'free' | 'pro' | 'agency',
  durationDays: number | null = 30,
): Promise<{ ok: boolean }> {
  return request(`/admin/orgs/${orgId}/plan`, {
    method: 'POST',
    body: JSON.stringify({ planId, durationDays }),
  });
}

export async function adminSetUserAdmin(userId: string, admin: boolean): Promise<{ ok: boolean }> {
  return request(`/admin/users/${userId}/admin`, { method: 'POST', body: JSON.stringify({ admin }) });
}

export async function adminPayments(status = 'pending'): Promise<{ payments: (PaymentRequest & { org_name?: string; orgName?: string })[] }> {
  return request(`/admin/payments?status=${status}`);
}

export async function adminApprovePayment(id: string, note?: string): Promise<{ ok?: boolean }> {
  return request(`/admin/payments/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) });
}

export async function adminRejectPayment(id: string, note?: string): Promise<{ ok?: boolean }> {
  return request(`/admin/payments/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) });
}

export async function adminCodes(): Promise<{ codes: RedeemCodeRecord[] }> {
  return request('/admin/codes');
}

export async function adminCreateCode(input: {
  planId: 'pro' | 'agency';
  durationDays?: number;
  maxUses?: number;
  note?: string;
}): Promise<{ code: string; record: RedeemCodeRecord }> {
  return request('/admin/codes', { method: 'POST', body: JSON.stringify(input) });
}

export async function adminDisableCode(id: string, disabled: boolean): Promise<{ ok: boolean }> {
  return request(`/admin/codes/${id}/disable`, { method: 'POST', body: JSON.stringify({ disabled }) });
}

export async function adminSettings(): Promise<{ settings: Record<string, unknown> }> {
  return request('/admin/settings');
}

export async function adminSaveSettings(settings: Record<string, unknown>): Promise<{ ok: boolean }> {
  return request('/admin/settings', { method: 'PUT', body: JSON.stringify(settings) });
}

export async function adminBroadcast(title: string, body?: string, orgId?: string): Promise<{ ok: boolean; sent: number }> {
  return request('/admin/notify', { method: 'POST', body: JSON.stringify({ title, body, orgId }) });
}

// ------------------------------------------------------------------ support

export interface ContactLink {
  kind: 'whatsapp' | 'email' | 'phone' | 'inapp';
  label: string;
  href: string;
  hint: string;
}

export interface ContactChannels {
  links: ContactLink[];
  email: string;
  whatsapp: string;
  phone: string;
  hours: string;
  supportEmail: string;
}

export interface SupportThread {
  id: string;
  subject: string;
  topic: string;
  status: string;
  orgId: string;
  orgName?: string;
  messageCount?: number;
  lastMessageAt: string;
  createdAt: string;
}

export interface SupportMessage {
  id: string;
  threadId: string;
  body: string;
  authorKind: 'customer' | 'team';
  authorName: string | null;
  createdAt: string;
}

/** Public: the ways to reach the team. Works before signing in. */
export async function contactChannels(): Promise<ContactChannels> {
  return request('/contact');
}

export async function listSupportThreads(): Promise<{ threads: SupportThread[] }> {
  return request('/support/threads');
}

export async function createSupportThread(input: {
  subject: string;
  topic?: string;
  body: string;
}): Promise<{ thread: SupportThread; message: SupportMessage }> {
  return request('/support/threads', { method: 'POST', body: JSON.stringify(input) });
}

export async function getSupportThread(
  id: string,
): Promise<{ thread: SupportThread; messages: SupportMessage[] }> {
  return request(`/support/threads/${id}`);
}

export async function replySupportThread(id: string, body: string): Promise<{ message: SupportMessage }> {
  return request(`/support/threads/${id}/messages`, { method: 'POST', body: JSON.stringify({ body }) });
}

export async function adminSupportThreads(status = 'open'): Promise<{ threads: SupportThread[] }> {
  return request(`/admin/support?status=${status}`);
}

export async function adminSupportThread(
  id: string,
): Promise<{ thread: SupportThread; messages: SupportMessage[] }> {
  return request(`/admin/support/${id}`);
}

export async function adminReplySupport(id: string, body: string): Promise<{ message: SupportMessage }> {
  return request(`/admin/support/${id}/reply`, { method: 'POST', body: JSON.stringify({ body }) });
}

export async function adminSupportStatus(id: string, status: 'open' | 'closed'): Promise<{ ok: boolean }> {
  return request(`/admin/support/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
}

export interface ChannelRecord {
  id: string;
  type: 'webhook' | 'whatsapp' | 'mcp' | 'telegram';
  label: string | null;
  source: string | null;
  enabled: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  /** Returned only by the create call, and only once. */
  secret?: string;
  /** Telegram only, returned once: the secret segment of the webhook URL. */
  webhookSecret?: string;
}

export async function listChannels(): Promise<{ channels: ChannelRecord[] }> {
  return request<{ channels: ChannelRecord[] }>('/channels');
}

export async function createChannel(input: {
  type: 'webhook' | 'whatsapp' | 'mcp' | 'telegram';
  label?: string;
  source?: string;
}): Promise<{ channel: ChannelRecord }> {
  return request<{ channel: ChannelRecord }>('/channels', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteChannel(id: string): Promise<void> {
  await request(`/channels/${id}`, { method: 'DELETE' });
}

/** A wa.me deep link that opens WhatsApp with the message pre-filled. */
export async function whatsappLink(phone: string, text: string): Promise<{ url: string }> {
  return request<{ url: string }>(
    `/channels/whatsapp/link?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}`,
  );
}

/** The public base URL of this API, used to show channel endpoints in the UI. */
export const apiBaseUrl = BASE;

export interface ScoutBudget {
  maxPages: number;
  maxDepth: number;
  sameOrigin: boolean;
  delayMs: number;
  respectRobots: boolean;
  maxPageBytes: number;
  timeoutMs: number;
  maxAiPages: number;
  maxRenderPages: number;
  renderSeconds: number;
}

export interface ScoutJobRecord {
  id: string;
  status: string;
  seed_urls: string[];
  pages_done: number;
  pages_ai: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface ScoutPage {
  url: string;
  role: string;
  title: string;
  language?: string;
  text: string;
}

export interface ScoutEntity {
  type: string;
  name: string;
  attributes: Record<string, unknown>;
  sourceUrl: string;
  confidence: number;
}

export interface ScoutModel {
  seedUrls: string[];
  brand: Record<string, unknown>;
  pages: ScoutPage[];
  entities: ScoutEntity[];
  relations: { from: string; to: string; kind: string; sourceUrl: string }[];
  notes: string[];
}

export async function startScoutCrawl(input: {
  urls: string[];
  maxPages?: number;
}): Promise<{ jobId: string; seedUrls: string[]; budget: ScoutBudget }> {
  return request('/scout/crawl', { method: 'POST', body: JSON.stringify(input) });
}

export async function getScoutJob(jobId: string): Promise<{ job: ScoutJobRecord }> {
  return request<{ job: ScoutJobRecord }>(`/scout/jobs/${jobId}`);
}

export async function getScoutModel(jobId: string): Promise<{ model: ScoutModel }> {
  return request<{ model: ScoutModel }>(`/scout/model/${jobId}`);
}

export async function importScoutPrices(input: {
  jobId: string;
  items: { description: string; uom?: string; unitPrice: number; currency: string; sourceUrl: string }[];
}): Promise<{ listId: string; inserted: number }> {
  return request('/scout/import', { method: 'POST', body: JSON.stringify(input) });
}

export interface ScoutProfile {
  brandName?: string;
  location?: string;
  services: string[];
  products: string[];
  categories: string[];
  cited: number;
}

export async function getScoutProfile(jobId: string): Promise<{ profile: ScoutProfile }> {
  return request<{ profile: ScoutProfile }>(`/scout/profile/${jobId}`);
}

export async function applyScoutProfile(
  jobId: string,
): Promise<{ applied: Record<string, unknown>; profile: ScoutProfile }> {
  return request('/scout/apply', { method: 'POST', body: JSON.stringify({ jobId }) });
}

export interface ClientRecord {
  id: string;
  name: string;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
  tax_id?: string | null;
}

export async function listClients(): Promise<{ clients: ClientRecord[] }> {
  return request<{ clients: ClientRecord[] }>('/clients');
}

export async function createClient(client: {
  name: string;
  address?: string;
  email?: string;
  phone?: string;
}): Promise<{ client: ClientRecord }> {
  return request<{ client: ClientRecord }>('/clients', {
    method: 'POST',
    body: JSON.stringify(client),
  });
}

export interface DocumentRecord {
  id: string;
  kind: string;
  serial: string | null;
  status: 'blocked' | 'review' | 'ok' | 'sent';
  created_at: string;
  updated_at?: string | null;
  archived_at?: string | null;
  client_name?: string | null;
}

export interface DocumentDetail extends DocumentRecord {
  spec: Record<string, unknown>;
  computed: { subtotal: string; taxAmount: string; total: string };
  audit: AuditReport;
}

export type DocumentScope = 'active' | 'archived' | 'all';

export async function listDocuments(scope: DocumentScope = 'active'): Promise<{ documents: DocumentRecord[] }> {
  const qs = scope === 'active' ? '' : `?archived=${scope === 'archived' ? '1' : 'all'}`;
  return request<{ documents: DocumentRecord[] }>(`/documents${qs}`);
}

/** Archive (soft delete) or restore a document without losing its history. */
export async function archiveDocument(id: string, archived: boolean): Promise<{ document: DocumentRecord }> {
  return request(`/documents/${id}/archive`, {
    method: 'POST',
    body: JSON.stringify({ archived }),
  });
}

export interface SendResult {
  ok: boolean;
  document: { id: string; serial: string | null; status: string };
  verdict: string;
  acknowledged: boolean;
}

export class SendBlockedError extends Error {
  constructor(
    public readonly reason: string,
    public readonly verdict: string,
    public readonly blocking: AuditFinding[],
    public readonly hint?: string,
  ) {
    super(reason);
    this.name = 'SendBlockedError';
  }
}

/**
 * Release a document through the send gate. The server decides: `blocked` is
 * refused outright, and a `review` verdict needs `acknowledge` set. A refusal
 * arrives as 409 with the blocking findings, surfaced as SendBlockedError.
 */
export async function sendDocument(
  id: string,
  opts: { channelId?: string; to?: string; acknowledge?: boolean } = {},
): Promise<SendResult> {
  const res = await fetch(`${BASE}/documents/${id}/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(opts),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data?.error) {
    throw new SendBlockedError(data.error, data.verdict ?? 'review', data.blocking ?? [], data.hint);
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `HTTP ${res.status}`);
  return data as SendResult;
}

export async function getDocument(id: string): Promise<{ document: DocumentDetail }> {
  return request<{ document: DocumentDetail }>(`/documents/${id}`);
}

/** Save a new document. The server computes the numbers and runs the audit. */
export async function createDocument(
  spec: unknown,
  clientId?: string,
): Promise<{ document: DocumentRecord; spec: unknown; computed: unknown; audit: AuditReport }> {
  return request('/documents', { method: 'POST', body: JSON.stringify({ spec, clientId }) });
}

/** Update an existing document; clears any stored design plan. */
export async function updateDocument(
  id: string,
  spec: unknown,
  clientId?: string,
): Promise<{ document: DocumentRecord; spec: unknown; computed: unknown; audit: AuditReport }> {
  return request(`/documents/${id}`, { method: 'PUT', body: JSON.stringify({ spec, clientId }) });
}

export async function deleteDocument(id: string): Promise<void> {
  await request(`/documents/${id}`, { method: 'DELETE' });
}

/**
 * Render a stored document to one or more formats and return the first file
 * as a Blob. Multi-format renders return a manifest instead, so this is used
 * one format at a time from the web app.
 */
export async function renderDocument(id: string, format: 'docx' | 'pdf' | 'pptx' | 'xlsx'): Promise<Blob> {
  const token = getToken();
  const res = await fetch(`${BASE}/documents/${id}/render`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ formats: [format] }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? 'render_failed');
  }
  return res.blob();
}

/**
 * The print-locked HTML for a document, fetched with the bearer token so it can
 * be opened as a blob URL (a plain navigation cannot carry the header). The
 * browser's own print engine then paginates it — the same markup the PDF export
 * uses server-side.
 */
export async function renderDocumentPrint(id: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(`${BASE}/documents/${id}/print`, {
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? 'print_failed');
  }
  return res.blob();
}

/**
 * Extraction goes through the API so the audit gate runs server-side.
 * The model never returns totals; the server computes and audits them.
 *
 * An optional attachment (a requirements file) and voice note are sent as a
 * multipart upload; plain text uses the JSON path.
 */
export async function extractQuotation(
  text: string,
  quote: Quotation,
  attachment?: { file?: File; audio?: File },
): Promise<{ patch: Partial<Quotation>; audit: AuditReport }> {
  const data =
    attachment?.file || attachment?.audio
      ? await extractMultipart(text, quote, attachment)
      : await request<ExtractResponse>('/documents/extract', {
          method: 'POST',
          body: JSON.stringify({
            kind: quote.kind,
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
      kind: data.spec.kind,
      taxRate: data.spec.taxRate ?? undefined,
      discount: data.spec.discount ?? undefined,
      dueDate: data.spec.dueDate,
      poNumber: data.spec.poNumber,
      amountPaid: data.spec.amountPaid ?? undefined,
    },
    audit: data.audit,
  };
}

async function extractMultipart(
  text: string,
  quote: Quotation,
  attachment: { file?: File; audio?: File },
): Promise<ExtractResponse> {
  const token = getToken();
  const form = new FormData();
  form.append('kind', quote.kind);
  form.append('language', quote.documentLanguage);
  form.append('currency', quote.currency);
  if (text) form.append('text', text);
  if (attachment.file) form.append('file', attachment.file);
  if (attachment.audio) form.append('audio', attachment.audio);

  const res = await fetch(`${BASE}/documents/extract`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? 'extract_failed');
  }
  return (await res.json()) as ExtractResponse;
}

// ------------------------------------------------------------- agent

export interface AgentFinding {
  code: string;
  level: 'error' | 'warn' | 'info';
  message: string;
}

export interface AgentPendingAction {
  id: string;
  tool: string;
  args: unknown;
  summary: string;
  document_id: string | null;
  findings?: AgentFinding[];
  status: 'pending' | 'approved' | 'rejected' | 'expired';
}

export interface AgentMessageRecord {
  id?: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  tool_name?: string | null;
  pending_action_id?: string | null;
  created_at?: string;
}

export interface AgentQuestionOption {
  label: string;
  description?: string;
}

export interface AgentQuestion {
  question: string;
  header?: string;
  options: AgentQuestionOption[];
  multiSelect: boolean;
}

export interface AgentTurnResponse {
  status: 'ok' | 'awaiting_confirmation' | 'awaiting_answer' | 'error';
  reply: string;
  pendingAction?: AgentPendingAction;
  question?: AgentQuestion;
}

export interface AgentConversationRecord {
  id: string;
  title: string | null;
  status: string;
  /** Present on a fetched thread: whether a turn is running in the background. */
  turn_state?: 'idle' | 'running' | 'failed';
  turn_error?: string | null;
  last_message_at?: string;
  created_at?: string;
}

/** Create a fresh conversation — the console's "new chat". */
export async function agentNewConversation(): Promise<{ conversation: AgentConversationRecord }> {
  return request('/agent/conversations', { method: 'POST', body: '{}' });
}

/** The caller's live web threads, newest activity first. */
export async function agentConversations(): Promise<{ conversations: AgentConversationRecord[] }> {
  return request('/agent/conversations');
}

export async function agentConversation(
  id: string,
): Promise<{
  conversation: AgentConversationRecord;
  messages: AgentMessageRecord[];
  pendingAction: AgentPendingAction | null;
}> {
  return request(`/agent/conversations/${id}`);
}

export async function agentRenameConversation(id: string, title: string): Promise<{ conversation: AgentConversationRecord }> {
  return request(`/agent/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) });
}

/** Soft-delete a thread: it leaves the list but the transcript is kept. */
export async function agentArchiveConversation(id: string): Promise<{ ok: boolean }> {
  return request(`/agent/conversations/${id}`, { method: 'DELETE' });
}

/**
 * Send one user message. The turn runs in the background and the call returns
 * `202 {status:'running'}` at once; the reply arrives on the thread, which the
 * caller picks up by polling `agentConversation`.
 */
export async function agentSend(id: string, message: string): Promise<{ status: string; conversationId: string }> {
  return request(`/agent/conversations/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}

/** Approve or reject the open pending action; the closing turn also runs in the background. */
export async function agentConfirm(id: string, decision: 'approve' | 'reject'): Promise<{ status: string; conversationId: string }> {
  return request(`/agent/conversations/${id}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ decision }),
  });
}

/** Transcribe a voice note; the text is then sent as an ordinary message. */
export async function agentTranscribe(clip: Blob): Promise<{ text: string }> {
  const form = new FormData();
  form.append('audio', clip, 'clip.webm');
  const res = await fetch(`${BASE}/agent/transcribe`, {
    method: 'POST',
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'transcribe_failed', body.error);
  }
  return (await res.json()) as { text: string };
}

/** Attach a requirements file to a thread; its text becomes the next turn. */
export async function agentAttach(id: string, file: File): Promise<{ status: string; conversationId: string }> {
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch(`${BASE}/agent/conversations/${id}/attachments`, {
    method: 'POST',
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'attach_failed', body.error);
  }
  return (await res.json()) as { status: string; conversationId: string };
}
