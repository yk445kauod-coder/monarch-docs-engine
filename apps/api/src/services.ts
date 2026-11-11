/**
 * Shared engine services.
 *
 * The REST routes and the MCP server both drive the same pipeline
 * (extract → calc → audit → design → render) and both are tenant-scoped. Keeping
 * that logic here means an MCP tool call and a web request can never drift apart.
 */
import {
  calc,
  audit,
  extractDocument,
  renderQuoteDocx,
  renderQuotePdf,
  renderDocumentPdf,
  type BrowserFetcher,
  renderDeckPptx,
  renderSheetXlsx,
  renderDeckHtml,
  planDeckDetailed,
  composeDesign,
  defaultDesignProviders,
  chainDesignProvider,
  ruleBasedProvider,
  defaultProviders,
  chainProvider,
  contextFor,
  describeSkills,
  type ExtractInput,
  type ExtractProvider,
  type PlanResult,
} from '@monarch/engine';
import {
  BrandKitSchema,
  DeckPlanSchema,
  type BrandKit,
  type ComputedDoc,
  type DeckDesign,
  type DeckPlan,
  type DocumentSpec,
  type HistoryLine,
  type PriceItem,
} from '@monarch/schema';
import { db, type Env, type Sql } from './db.js';
import { newSerial, sha256Hex } from './auth.js';

/** Map a DB row onto the BrandKit the engine and renderers expect. */
export function toBrandKit(row: Record<string, any> | undefined): BrandKit {
  const colors = (row?.colors ?? {}) as { primary?: string; accent?: string };
  return BrandKitSchema.parse({
    name: row?.name ?? 'Monarch',
    website: row?.website ?? undefined,
    logoUrl: row?.logo_url ?? undefined,
    logoDarkUrl: row?.logo_dark_url ?? undefined,
    email: row?.email ?? undefined,
    phone: row?.phone ?? undefined,
    address: row?.address ?? undefined,
    taxId: row?.tax_id ?? undefined,
    primaryColor: colors.primary ?? '#0B1B3A',
    accentColor: colors.accent ?? '#F59E0B',
    inkColor: row?.ink_color ?? '#111827',
    surfaceColor: row?.surface_color ?? '#F8FAFC',
    arabicFont: row?.arabic_font ?? 'ibm-plex-arabic',
    latinFont: row?.latin_font ?? 'inter',
    fontFamily: row?.arabic_font ?? 'Reem Kufi',
    templateId: row?.template_id ?? 'professional',
    source: row?.source === 'website' ? 'website' : 'manual',
    fetchedAt: row?.fetched_at ? String(row.fetched_at) : undefined,
  });
}

export async function loadBrand(env: Env, orgId: string, brandId?: string): Promise<BrandKit> {
  const sql = db(env, orgId);
  const picked = brandId
    ? await sql`
        select id, name, website, logo_url, logo_dark_url, email, phone, address, tax_id,
               colors, ink_color, surface_color, arabic_font, latin_font, template_id, source,
               fetched_at, is_default, created_at, updated_at
        from brands where id = ${brandId} and org_id = ${orgId} limit 1`
    : await sql`
        select id, name, website, logo_url, logo_dark_url, email, phone, address, tax_id,
               colors, ink_color, surface_color, arabic_font, latin_font, template_id, source,
               fetched_at, is_default, created_at, updated_at
        from brands where org_id = ${orgId} order by is_default desc, created_at desc limit 1`;
  return toBrandKit(picked[0]);
}

/** The price list and prior quotes the audit compares a document against. */
export async function auditContext(env: Env, orgId: string) {
  const sql = db(env, orgId);
  const priceRows = await sql`
    select pi.description, pi.uom, pi.unit_price from price_items pi
    join price_lists pl on pl.id = pi.price_list_id
    where pl.org_id = ${orgId} and pl.is_active = true`;
  const historyRows = await sql`
    select d.spec, c.name as client_name from documents d
    left join clients c on c.id = d.client_id
    where d.org_id = ${orgId} and d.kind = 'quote'
    order by d.created_at desc limit 50`;

  const priceList: PriceItem[] = priceRows.map((r) => ({
    description: r.description as string,
    uom: r.uom as string,
    unitPrice: Number(r.unit_price),
  }));

  const history: HistoryLine[] = [];
  for (const row of historyRows) {
    const spec = row.spec as DocumentSpec | null;
    if (!spec?.items) continue;
    for (const item of spec.items) {
      if (item.unitPrice === null || item.unitPrice === undefined) continue;
      history.push({
        clientName: (row.client_name as string) ?? spec.client?.name ?? '',
        description: item.description,
        unitPrice: item.unitPrice,
      });
    }
  }
  return { priceList, history };
}

/**
 * Compute the numbers and run the audit for a spec. The audit verdict is
 * derived from code rules only — the model never supplies it.
 */
export async function computeAndAudit(env: Env, orgId: string, spec: DocumentSpec) {
  const computed = calc(spec);
  const { priceList, history } = await auditContext(env, orgId);
  const report = audit({
    spec,
    computed,
    priceList,
    history,
    defaults: { taxRate: Number(env.DEFAULT_TAX_RATE || '14'), highDiscountThreshold: 20 },
  });
  return { computed, report };
}

/** The extraction provider chain, always ending in the deterministic fallback. */
export function extractionProvider(env: Env): ExtractProvider {
  const providers = defaultProviders(env);
  if (providers.length === 0) return ruleBasedProvider;
  return chainProvider([...providers, ruleBasedProvider]);
}

/** Extract a spec from text (or an audio clip) and validate it. */
export async function extractSpec(env: Env, input: ExtractInput): Promise<DocumentSpec> {
  return extractDocument(input, extractionProvider(env));
}
/**
 * Find or create the client row for a spec's client name, so documents link to
 * the org's client memory (and the history audit can compare per client).
 */
export async function resolveClientId(
  env: Env,
  orgId: string,
  spec: DocumentSpec,
  explicit?: string,
): Promise<string | null> {
  if (explicit) return explicit;
  const name = spec.client?.name?.trim();
  if (!name || name === '—') return null;
  const sql = db(env, orgId);
  const existing = await sql`
    select id from clients where org_id = ${orgId} and name = ${name} limit 1`;
  if (existing[0]) return existing[0].id as string;
  const [created] = await sql`
    insert into clients (org_id, name, address, email, phone, tax_id)
    values (${orgId}, ${name}, ${spec.client.address ?? null}, ${spec.client.email ?? null},
            ${spec.client.phone ?? null}, ${spec.client.taxId ?? null})
    returning id`;
  return (created?.id as string) ?? null;
}

export const CONTENT_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  html: 'text/html; charset=utf-8',
} as const;

export type RenderFormat = keyof typeof CONTENT_TYPES;

/** The plan-driven formats go through the design director and layout engine. */
export const DESIGN_FORMATS: RenderFormat[] = ['pptx', 'html'];

export function renderOne(
  format: RenderFormat,
  spec: DocumentSpec & { serial?: string },
  computed: ComputedDoc,
  brand: BrandKit,
  design: DeckDesign,
  browser?: BrowserFetcher | null,
  /** Filled for `pdf` with the engine that produced it, for diagnostics. */
  meta?: { via?: 'browser' | 'fallback' },
): Promise<Uint8Array> {
  switch (format) {
    case 'pdf':
      // Prefer the browser print engine (real pagination, correct Arabic); the
      // hand-rolled pdf-lib renderer is the fallback when no binding is present.
      return renderDocumentPdf(spec, computed, brand, {
        direction: spec.language === 'en' ? 'ltr' : 'rtl',
        browser: browser ?? null,
      }).then((r) => {
        if (meta) meta.via = r.via;
        return r.bytes;
      });
    case 'pptx':
      return Promise.resolve(renderDeckPptx(design, brand));
    case 'xlsx':
      return Promise.resolve(renderSheetXlsx(spec, computed, brand));
    case 'html':
      return Promise.resolve(renderDeckHtml(design, brand));
    default:
      return renderQuoteDocx(spec, computed, brand);
  }
}

/** A plan plus its rendered design, and where the plan came from. */
export interface ResolvedDesign {
  plan: DeckPlan;
  design: DeckDesign;
  source: PlanResult['source'];
  skills: ReturnType<typeof describeSkills>;
}

/**
 * Resolve a design for a document. An explicit plan is validated and used as
 * given (the human already approved it); otherwise the design director plans it,
 * with the rule-based designer as the fallback.
 */
export async function resolveDesign(
  env: Env,
  spec: DocumentSpec & { serial?: string },
  brand: BrandKit,
  providedPlan?: unknown,
): Promise<ResolvedDesign> {
  const rtl = spec.language !== 'en';
  if (providedPlan) {
    const parsed = DeckPlanSchema.safeParse(providedPlan);
    if (parsed.success) {
      return {
        plan: parsed.data,
        design: composeDesign(parsed.data, { rtl }),
        source: 'ai' as const,
        skills: describeSkills(parsed.data.skills, contextFor(spec, brand)),
      };
    }
  }
  const providers = defaultDesignProviders(env);
  const provider = providers.length > 0 ? chainDesignProvider(providers) : undefined;
  const { plan, source, skills } = await planDeckDetailed(spec, brand, {
    provider,
    onFallback: (error) =>
      console.warn('design:fallback', String((error as Error)?.message ?? error).slice(0, 300)),
  });
  return { plan, design: composeDesign(plan, { rtl }), source, skills };
}

/**
 * Fingerprint of everything a plan is derived from. A stored plan is only
 * reused while this still matches, so editing the document or the brand
 * re-plans it instead of rendering a stale design.
 */
export async function planFingerprint(
  spec: DocumentSpec & { serial?: string },
  brand: BrandKit,
): Promise<string> {
  return sha256Hex(JSON.stringify({ spec, brand }));
}

export async function persistPlan(sql: Sql, docId: string, plan: DeckPlan, fingerprint: string) {
  await sql`
    update documents set design_plan = ${JSON.stringify(plan)}::jsonb,
                        plan_fingerprint = ${fingerprint}
    where id = ${docId}`;
}

/**
 * Resolve the plan for a stored document, persisting an approved plan so that
 * re-rendering does not call the model again.
 *
 * Order of preference: an explicit plan from the caller, then the stored plan
 * if the document has not changed since it was approved, then a fresh plan.
 */
export async function resolveDocumentDesign(
  env: Env,
  sql: Sql,
  docId: string,
  spec: DocumentSpec & { serial?: string },
  brand: BrandKit,
  providedPlan: unknown,
  stored: { plan?: unknown; fingerprint?: string | null },
): Promise<ResolvedDesign> {
  if (providedPlan) {
    const resolved = await resolveDesign(env, spec, brand, providedPlan);
    await persistPlan(sql, docId, resolved.plan, await planFingerprint(spec, brand));
    return resolved;
  }
  const fingerprint = await planFingerprint(spec, brand);
  if (stored.plan && stored.fingerprint === fingerprint) {
    const parsed = DeckPlanSchema.safeParse(stored.plan);
    if (parsed.success) {
      return {
        plan: parsed.data,
        design: composeDesign(parsed.data, { rtl: spec.language !== 'en' }),
        source: 'stored' as const,
        skills: describeSkills(parsed.data.skills, contextFor(spec, brand)),
      };
    }
  }
  const resolved = await resolveDesign(env, spec, brand);
  await persistPlan(sql, docId, resolved.plan, fingerprint);
  return resolved;
}

/** An empty design, used for formats that do not go through the planner. */
export function emptyDesign(): DeckDesign {
  return {
    direction: 'corporate',
    rationale: '',
    skills: [],
    theme: DeckPlanSchema.shape.theme.parse({}),
    slides: [],
  } as DeckDesign;
}

/**
 * Persist a draft document from an extracted spec, running calc + audit and
 * linking (or creating) the client. Shared by the REST create route and the
 * inbound channels so a document is always stored the same way.
 */
export async function insertDocument(
  env: Env,
  orgId: string,
  spec: DocumentSpec,
  opts: { clientId?: string | null; createdBy?: string | null; status?: string } = {},
) {
  const { computed, report } = await computeAndAudit(env, orgId, spec);
  const clientId = opts.clientId ?? (await resolveClientId(env, orgId, spec));
  const serial = spec.serial ?? newSerial(spec.kind);
  const sql = db(env, orgId);
  const [doc] = await sql`
    insert into documents (org_id, kind, serial, client_id, status, spec, computed, audit, created_by)
    values (${orgId}, ${spec.kind}, ${serial}, ${clientId}, ${opts.status ?? report.verdict},
            ${JSON.stringify(spec)}::jsonb, ${JSON.stringify(computed)}::jsonb,
            ${JSON.stringify(report)}::jsonb, ${opts.createdBy ?? null})
    returning id, kind, serial, status`;
  return { document: doc, spec, computed, audit: report };
}
