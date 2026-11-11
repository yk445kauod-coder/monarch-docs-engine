/**
 * The agent's tools.
 *
 * The agent drives the app through these, and every one routes into the same
 * pipeline the REST routes and MCP server use — no duplicated business logic.
 * Two tools are *gated*: the loop never executes them, it turns them into a
 * pending action a human must approve. Everything else is safe to run inside a
 * turn.
 *
 * `summarizeAction` is a pure function of the validated args, never of model
 * text: the owner approves the words they read, so those words must describe
 * exactly the args that will run.
 */
import type { AgentToolDef, AuditReport, BrandKit, ComputedDoc, DocumentSpec, PriceItem } from '@monarch/schema';
import { DocumentSpecSchema } from '@monarch/schema';
import {
  assembleSite,
  canonicalizeUrl,
  decideSend,
  DEFAULT_BUDGET,
  isPrivateAddress,
  type ExtractInput,
  type ToolOutcome,
  type SiteModel,
} from '@monarch/engine';
import { db, type Env } from '../db.js';
import { consumeDocument, releaseDocument, consumeScoutPages, loadOrgPlan } from '../quota.js';
import { importPricesToStaging, insertJob, loadModel, type StagedPrice } from '../scout/store.js';
import { blobStore } from '../storage.js';
import {
  CONTENT_TYPES,
  loadBrand,
  auditContext,
  extractSpec,
  computeAndAudit,
  insertDocument,
  resolveClientId,
  resolveDesign,
  emptyDesign,
  renderOne,
  type RenderFormat,
} from '../services.js';

/** The document shape the agent sees. */
export interface AgentDocument {
  id: string;
  kind: string;
  spec: DocumentSpec;
  status: string;
  serial: string | null;
  archived: boolean;
}

/** The tool-facing service layer. Kept narrow so tests can supply a fake. */
export interface AgentServices {
  getBrand(orgId: string, brandId?: string): Promise<BrandKit>;
  searchPriceList(orgId: string, query?: string): Promise<PriceItem[]>;
  listClients(orgId: string, query?: string, limit?: number): Promise<{ id: string; name: string }[]>;
  findClient(orgId: string, name: string): Promise<{ id: string; name: string } | null>;
  createClient(
    orgId: string,
    client: { name: string; address?: string; email?: string; phone?: string },
  ): Promise<{ id: string }>;
  extract(orgId: string, input: ExtractInput): Promise<DocumentSpec>;
  audit(orgId: string, spec: DocumentSpec): Promise<{ computed: ComputedDoc; audit: AuditReport }>;
  createDocument(orgId: string, spec: DocumentSpec, createdBy: string): Promise<{ id: string; serial: string }>;
  getDocument(orgId: string, id: string): Promise<AgentDocument | null>;
  updateDocument(
    orgId: string,
    id: string,
    spec: DocumentSpec,
  ): Promise<{ ok: true; document: AgentDocument } | { ok: false; error: 'not_found' | 'already_sent' }>;
  render(
    orgId: string,
    id: string,
    format: RenderFormat,
    persist: boolean,
  ): Promise<{ ok: true; bytes: number; key: string | null } | { ok: false; error: string }>;
  listDocuments(
    orgId: string,
    opts: { limit: number; query?: string; kind?: string; status?: string },
  ): Promise<AgentDocument[]>;
  send(
    orgId: string,
    id: string,
    opts: { acknowledge: boolean; to?: string },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  setArchived(orgId: string, id: string, archived: boolean): Promise<boolean>;
  deleteDocument(orgId: string, id: string): Promise<boolean>;
  crawlSite(orgId: string, urls: string[]): Promise<{ jobId: string }>;
  siteModel(orgId: string, jobId: string): Promise<SiteModel | null>;
  importPrices(orgId: string, jobId: string, items: unknown[]): Promise<{ listId: string; inserted: number }>;
}

const RENDER_FORMATS = ['docx', 'pdf', 'pptx', 'xlsx', 'html'] as const;
const DOC_KINDS = ['quote', 'invoice', 'slides', 'sheet'] as const;

/** Cap a model-supplied limit so it can neither go negative nor scan the table. */
function clampLimit(value: unknown, fallback: number, max = 100): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(n)));
}

export const ALL_AGENT_TOOLS: AgentToolDef[] = [
  { name: 'brand.get', description: 'Get the org brand kit (colours, fonts, logo, company details).', parameters: { type: 'object', properties: { brandId: { type: 'string' } } } },
  { name: 'pricelist.search', description: 'Search the active price list; returns matching items with unit prices.', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'client.list', description: 'List clients, optionally filtered by name fragment. Use before creating a client.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'client.find', description: 'Find one existing client by exact name.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'client.create', description: 'Create a client record. Check client.list first to avoid duplicates.', parameters: { type: 'object', properties: { name: { type: 'string' }, address: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } }, required: ['name'] } },
  { name: 'doc.extract', description: 'Extract a document spec from text; returns the spec, computed totals and audit. Never returns a file.', parameters: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: [...DOC_KINDS] }, language: { type: 'string', enum: ['ar', 'en'] }, currency: { type: 'string' } }, required: ['text'] } },
  { name: 'doc.create', description: 'Create a draft document from a spec (counts against the plan quota). Returns id and serial.', parameters: { type: 'object', properties: { spec: { type: 'object' } }, required: ['spec'] } },
  { name: 'doc.get', description: 'Get a document by id, including its spec.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'doc.list', description: 'List documents, newest first. Optionally filter by text fragment (serial or client), kind, or status.', parameters: { type: 'object', properties: { limit: { type: 'number' }, query: { type: 'string' }, kind: { type: 'string', enum: [...DOC_KINDS] }, status: { type: 'string' } } } },
  { name: 'doc.update', description: 'Replace a document spec; recomputes and re-audits. A sent document is immutable — duplicate it instead.', parameters: { type: 'object', properties: { id: { type: 'string' }, spec: { type: 'object' } }, required: ['id', 'spec'] } },
  { name: 'doc.duplicate', description: 'Copy a document into a new draft. Returns the new id and serial.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'doc.audit', description: 'Compute totals and run audit rules for a spec. The verdict is derived by code, never by a model.', parameters: { type: 'object', properties: { spec: { type: 'object' } }, required: ['spec'] } },
  { name: 'doc.render', description: 'Render a stored document to a file (docx, pdf, pptx, xlsx, html) and save it. Returns format and byte size.', parameters: { type: 'object', properties: { id: { type: 'string' }, format: { type: 'string', enum: [...RENDER_FORMATS] } }, required: ['id', 'format'] } },
  { name: 'doc.archive', description: 'Archive or restore a document (soft delete). Archived documents are hidden and cannot be sent.', parameters: { type: 'object', properties: { id: { type: 'string' }, archived: { type: 'boolean' } }, required: ['id'] } },
  { name: 'doc.send', description: 'Send a document to a client. Requires human confirmation. Run doc.audit first.', parameters: { type: 'object', properties: { id: { type: 'string' }, to: { type: 'string' }, acknowledge: { type: 'boolean' } }, required: ['id'] } },
  { name: 'doc.delete', description: 'Permanently delete a document. Requires human confirmation. Prefer doc.archive.', parameters: { type: 'object', properties: { id: { type: 'string' }, serial: { type: 'string' } }, required: ['id'] } },
  {
    name: 'site.crawl',
    description:
      'Crawl the business website into a structured model (services, products, prices, contacts). Requires human confirmation. Returns a job id.',
    parameters: {
      type: 'object',
      properties: { urls: { type: 'array', items: { type: 'string' }, description: 'Up to five site URLs.' } },
      required: ['urls'],
    },
  },
  {
    name: 'site.entities',
    description: 'Read a finished crawl: brand, pages, entities and relations, each citing its page.',
    parameters: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId'],
    },
  },
  {
    name: 'pricelist.import',
    description:
      'Import crawl prices into the inactive "From your website" price list for review. Requires human confirmation.',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              uom: { type: 'string' },
              unitPrice: { type: 'number' },
              currency: { type: 'string' },
              sourceUrl: { type: 'string' },
            },
            required: ['description', 'unitPrice', 'currency', 'sourceUrl'],
          },
        },
      },
      required: ['jobId', 'items'],
    },
  },
  {
    name: 'ask_user',
    description:
      'Ask a clarifying question when a required detail is missing or ambiguous (client, quantity, tax, dates). Provide 2-4 concrete options. Pauses the turn.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: "The question, in the user's language." },
        header: { type: 'string', description: 'Short label (2-4 words).' },
        options: {
          type: 'array',
          description: 'Ready-made answers.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              description: { type: 'string' },
            },
            required: ['label'],
          },
        },
        multiSelect: { type: 'boolean', description: 'Allow more than one option.' },
      },
      required: ['question'],
    },
  },
];

/**
 * The tools offered on the first step of a turn.
 *
 * The provider is billed for the whole tool catalogue on *every* step, and a
 * turn runs several steps — so the catalogue, not the transcript, dominates the
 * request. A four-step turn with all twenty tools bills roughly 8.7k tokens,
 * which is the entire free-tier per-minute budget and a guaranteed 429. This
 * lean set covers the common document flow; `list_tools` exposes the rest on
 * demand, so no capability is lost.
 */
const CORE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'ask_user',
  'client.find',
  'client.create',
  'pricelist.search',
  'doc.extract',
  'doc.audit',
  'doc.create',
  'doc.get',
  'doc.list',
]);

export const CORE_TOOLS: AgentToolDef[] = ALL_AGENT_TOOLS.filter((t) => CORE_TOOL_NAMES.has(t.name));

/** Tools held back from the first step; reachable via `list_tools`. */
const EXTRA_TOOLS: AgentToolDef[] = ALL_AGENT_TOOLS.filter((t) => !CORE_TOOL_NAMES.has(t.name));

/** The meta-tool that reveals the held-back tools, described so they are discoverable. */
export const LIST_TOOLS_TOOL: AgentToolDef = {
  name: 'list_tools',
  description:
    'List the other tools you can call, beyond the ones already available. Use it when the request needs something not listed, e.g. rendering or sending a document, editing or duplicating one, archiving, crawling the website, or importing prices.',
  parameters: { type: 'object', properties: {} },
};

/** The catalogue offered on the first step: the core tools plus the meta-tool. */
export const AGENT_TOOLS: AgentToolDef[] = [...CORE_TOOLS, LIST_TOOLS_TOOL];

/** Full definitions for the held-back tools, for `list_tools` to describe. */
export const EXTRA_TOOL_DEFS: AgentToolDef[] = EXTRA_TOOLS;

export const GATED_TOOLS: ReadonlySet<string> = new Set([
  'doc.send',
  'doc.delete',
  'site.crawl',
  'pricelist.import',
]);
export const isGated = (tool: string): boolean => GATED_TOOLS.has(tool);

/**
 * The words the owner reads on the approval card. Rendered from `args` (plus
 * already-resolved names in `ctx`) — never from the model, so the approval
 * always describes the action that will actually run.
 */
export function summarizeAction(
  tool: string,
  args: unknown,
  ctx: { documentSerial?: string; recipient?: string } = {},
): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const serial = ctx.documentSerial ?? (a.serial as string | undefined) ?? (a.id as string | undefined) ?? '';
  switch (tool) {
    case 'doc.send': {
      const to = ctx.recipient ?? (a.to as string | undefined);
      return to ? `إرسال المستند ${serial} إلى ${to}؟` : `إرسال المستند ${serial}؟`;
    }
    case 'doc.delete':
      return `حذف المستند ${serial} نهائيًا؟`;
    case 'site.crawl': {
      const urls = Array.isArray(a.urls) ? (a.urls as string[]) : [];
      return `الزحف إلى موقع ${urls.join('، ')}؟`;
    }
    case 'pricelist.import': {
      const items = Array.isArray(a.items) ? a.items.length : 0;
      return `استيراد ${items} سعرًا من الموقع إلى قائمة الأسعار؟`;
    }
    default:
      return `تنفيذ ${tool}؟`;
  }
}

/**
 * Validate a model-supplied spec before it reaches the database. The REST
 * routes do this; the agent must not be the one door that skips it.
 */
function parseSpec(raw: unknown): { ok: true; spec: DocumentSpec } | { ok: false; error: string } {
  const parsed = DocumentSpecSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'invalid_spec' };
  return { ok: true, spec: parsed.data };
}

/** Dispatch one tool call, tenant-scoped. Gated tools still route through here
 * once approved — but only after the caller re-checks the gate. */
export async function executeTool(
  services: AgentServices,
  _env: Env,
  orgId: string,
  tool: string,
  args: unknown,
): Promise<ToolOutcome> {
  const a = (args ?? {}) as Record<string, unknown>;
  try {
    switch (tool) {
      case 'list_tools':
        // Reveal the held-back tools as a compact catalogue the model can then
        // call directly. Only the name and description are needed to choose one;
        // the full parameter schema follows when the model calls the tool.
        return {
          ok: true,
          result: EXTRA_TOOLS.map((t) => ({ name: t.name, description: t.description })),
        };
      case 'brand.get':
        return { ok: true, result: await services.getBrand(orgId, a.brandId as string | undefined) };
      case 'pricelist.search':
        return { ok: true, result: await services.searchPriceList(orgId, a.query as string | undefined) };
      case 'client.list':
        return { ok: true, result: await services.listClients(orgId, a.query as string | undefined, clampLimit(a.limit, 20)) };
      case 'client.find': {
        const found = await services.findClient(orgId, String(a.name ?? ''));
        return found ? { ok: true, result: found } : { ok: false, error: 'client_not_found' };
      }
      case 'client.create':
        if (!String(a.name ?? '').trim()) return { ok: false, error: 'invalid_spec' };
        return { ok: true, result: await services.createClient(orgId, a as { name: string }) };
      case 'doc.extract': {
        const input = {
          kind: (a.kind as DocumentSpec['kind']) ?? 'quote',
          language: (a.language as DocumentSpec['language']) ?? 'ar',
          currency: (a.currency as string) ?? 'EGP',
          text: String(a.text ?? ''),
        } as ExtractInput;
        const spec = await services.extract(orgId, input);
        const { computed, audit } = await services.audit(orgId, spec);
        return { ok: true, result: { spec, computed, audit } };
      }
      case 'doc.create': {
        const parsed = parseSpec(a.spec);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        const created = await services.createDocument(orgId, parsed.spec, String(a.createdBy ?? ''));
        return { ok: true, result: created };
      }
      case 'doc.get': {
        const doc = await services.getDocument(orgId, String(a.id ?? ''));
        return doc ? { ok: true, result: doc } : { ok: false, error: 'not_found' };
      }
      case 'doc.list':
        return {
          ok: true,
          result: await services.listDocuments(orgId, {
            limit: clampLimit(a.limit, 20),
            query: a.query ? String(a.query) : undefined,
            kind: a.kind ? String(a.kind) : undefined,
            status: a.status ? String(a.status) : undefined,
          }),
        };
      case 'doc.update': {
        const parsed = parseSpec(a.spec);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        const updated = await services.updateDocument(orgId, String(a.id ?? ''), parsed.spec);
        return updated.ok ? { ok: true, result: updated.document } : { ok: false, error: updated.error };
      }
      case 'doc.duplicate': {
        const source = await services.getDocument(orgId, String(a.id ?? ''));
        if (!source) return { ok: false, error: 'not_found' };
        // The copy is a fresh draft: drop the serial so a new one is minted.
        const { serial: _serial, ...spec } = source.spec as DocumentSpec & { serial?: string };
        const created = await services.createDocument(orgId, spec as DocumentSpec, '');
        return { ok: true, result: created };
      }
      case 'doc.audit': {
        const parsed = parseSpec(a.spec);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        const { computed, audit } = await services.audit(orgId, parsed.spec);
        return { ok: true, result: { computed, audit } };
      }
      case 'doc.render': {
        const format = a.format as RenderFormat;
        if (!RENDER_FORMATS.includes(format)) return { ok: false, error: 'invalid_format' };
        const rendered = await services.render(orgId, String(a.id ?? ''), format, true);
        return rendered.ok
          ? { ok: true, result: { format, bytes: rendered.bytes, key: rendered.key } }
          : { ok: false, error: rendered.error };
      }
      case 'doc.archive': {
        const archived = a.archived !== false;
        const ok = await services.setArchived(orgId, String(a.id ?? ''), archived);
        return ok ? { ok: true, result: { id: a.id, archived } } : { ok: false, error: 'not_found' };
      }
      case 'doc.send': {
        // Re-check the gate here: the document may have changed since the proposal.
        const doc = await services.getDocument(orgId, String(a.id ?? ''));
        if (!doc) return { ok: false, error: 'not_found' };
        if (doc.archived) return { ok: false, error: 'document_archived' };
        const { audit } = await services.audit(orgId, doc.spec);
        const decision = decideSend({
          verdict: audit.verdict,
          findings: audit.findings,
          acknowledge: a.acknowledge === true,
        });
        if (!decision.allowed) return { ok: false, error: decision.reason ?? 'blocked' };
        return await services.send(orgId, doc.id, {
          acknowledge: a.acknowledge === true,
          to: a.to as string | undefined,
        });
      }
      case 'doc.delete': {
        const ok = await services.deleteDocument(orgId, String(a.id ?? ''));
        return ok ? { ok: true, result: { deleted: true } } : { ok: false, error: 'not_found' };
      }
      case 'site.crawl': {
        const urls = Array.isArray(a.urls) ? (a.urls as string[]) : [];
        if (urls.length === 0) return { ok: false, error: 'invalid_spec' };
        return { ok: true, result: await services.crawlSite(orgId, urls) };
      }
      case 'site.entities': {
        const model = await services.siteModel(orgId, String(a.jobId ?? ''));
        return model ? { ok: true, result: model } : { ok: false, error: 'not_found' };
      }
      case 'pricelist.import': {
        const items = Array.isArray(a.items) ? a.items : [];
        if (items.length === 0) return { ok: false, error: 'invalid_spec' };
        return { ok: true, result: await services.importPrices(orgId, String(a.jobId ?? ''), items) };
      }
      default:
        return { ok: false, error: `unknown_tool:${tool}` };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'tool_failed' };
  }
}

/** The live services: the same pipeline the REST routes and MCP server use. */
export function agentServices(env: Env, orgId: string): AgentServices {
  const sql = db(env, orgId);

  const loadDoc = async (id: string): Promise<AgentDocument | null> => {
    const rows = await sql`
      select id, kind, spec, status, serial, archived_at
      from documents where id = ${id} and org_id = ${orgId} limit 1`;
    const row = rows[0];
    return row
      ? {
          id: row.id as string,
          kind: row.kind as string,
          spec: row.spec as DocumentSpec,
          status: row.status as string,
          serial: (row.serial as string) ?? null,
          archived: row.archived_at !== null && row.archived_at !== undefined,
        }
      : null;
  };

  return {
    getBrand: (orgId, brandId) => loadBrand(env, orgId, brandId),
    async searchPriceList(orgId, query) {
      const { priceList } = await auditContext(env, orgId);
      if (!query) return priceList;
      const needle = query.toLowerCase();
      return priceList.filter((p) => p.description.toLowerCase().includes(needle));
    },
    async listClients(orgId, query, limit = 20) {
      const needle = query ? `%${query.toLowerCase()}%` : null;
      const rows = await sql`
        select id, name from clients
        where org_id = ${orgId}
          and (${needle}::text is null or lower(name) like ${needle})
        order by name limit ${clampLimit(limit, 20)}`;
      return rows.map((r) => ({ id: r.id as string, name: r.name as string }));
    },
    async findClient(orgId, name) {
      const rows = await sql`select id, name from clients where org_id = ${orgId} and name = ${name} limit 1`;
      return rows[0] ? { id: rows[0].id as string, name: rows[0].name as string } : null;
    },
    async createClient(orgId, client) {
      const rows = await sql`
        insert into clients (org_id, name, address, email, phone)
        values (${orgId}, ${client.name}, ${client.address ?? null}, ${client.email ?? null}, ${client.phone ?? null})
        returning id`;
      return { id: rows[0]!.id as string };
    },
    extract: (_orgId, input) => extractSpec(env, input),
    async audit(orgId, spec) {
      const { computed, report } = await computeAndAudit(env, orgId, spec);
      return { computed, audit: report };
    },
    async createDocument(orgId, spec, createdBy) {
      // Same quota gate as POST /documents — the agent does not get a free pass.
      const plan = await loadOrgPlan(env, orgId);
      const decision = await consumeDocument(env, orgId, plan?.documentsPerMonth ?? null);
      if (!decision.allowed) throw new Error('quota_exceeded');
      try {
        const { document } = await insertDocument(env, orgId, spec, { createdBy: createdBy || null });
        return { id: document!.id as string, serial: document!.serial as string };
      } catch (error) {
        // The credit was spent but the document did not land; give it back so a
        // transient insert failure does not silently eat the owner's quota.
        await releaseDocument(env, orgId).catch(() => {});
        throw error;
      }
    },
    getDocument: (_orgId, id) => loadDoc(id),
    async updateDocument(orgId, id, spec) {
      // Mirror PUT /documents/:id: recompute, re-audit, relink the client, and
      // clear the stored design plan so the deck is re-planned. Leaving the old
      // `computed`/`audit` columns in place would make the viewer lie.
      const existing = await sql`select id, status from documents where id = ${id} and org_id = ${orgId} limit 1`;
      if (!existing[0]) return { ok: false as const, error: 'not_found' as const };
      if (existing[0].status === 'sent') return { ok: false as const, error: 'already_sent' as const };
      const { computed, report } = await computeAndAudit(env, orgId, spec);
      const clientId = await resolveClientId(env, orgId, spec);
      const rows = await sql`
        update documents set
          kind = ${spec.kind},
          client_id = ${clientId},
          status = ${report.verdict},
          spec = ${JSON.stringify(spec)}::jsonb,
          computed = ${JSON.stringify(computed)}::jsonb,
          audit = ${JSON.stringify(report)}::jsonb,
          design_plan = null,
          plan_fingerprint = null,
          updated_at = now()
        where id = ${id} and org_id = ${orgId}
        returning id`;
      if (!rows[0]) return { ok: false as const, error: 'not_found' as const };
      const document = await loadDoc(id);
      return { ok: true as const, document: document! };
    },
    async render(orgId, id, format, persist) {
      const doc = await loadDoc(id);
      if (!doc) return { ok: false, error: 'not_found' };
      const brand = await loadBrand(env, orgId);
      const { computed } = await computeAndAudit(env, orgId, doc.spec);
      const spec: DocumentSpec & { serial?: string } = { ...doc.spec, serial: doc.serial ?? undefined };
      const needsDesign = format === 'pptx' || format === 'html';
      const design = needsDesign ? (await resolveDesign(env, spec, brand)).design : emptyDesign();
      const bytes = await renderOne(format, spec, computed, brand, design, env.BROWSER);
      if (!persist) return { ok: true, bytes: bytes.length, key: null };

      // Persist like POST /documents/:id/render does: a blob plus a
      // document_files row, so the render shows up in the library and the file
      // is downloadable. Otherwise the agent's render is invisible.
      const baseName = doc.serial ?? 'document';
      const key = `orgs/${orgId}/documents/${id}/${baseName}.${format}`;
      const store = blobStore(env, orgId);
      await store.put(key, bytes, CONTENT_TYPES[format]);
      await sql`
        insert into document_files (document_id, r2_key, storage_kind, format, bytes)
        values (${id}, ${key}, ${store.kind}, ${format}, ${bytes.length})`;
      return { ok: true, bytes: bytes.length, key };
    },
    async listDocuments(orgId, opts) {
      const query = opts.query ? `%${opts.query.toLowerCase()}%` : null;
      const rows = await sql`
        select d.id, d.kind, d.spec, d.status, d.serial, d.archived_at
        from documents d left join clients c on c.id = d.client_id
        where d.org_id = ${orgId}
          and (${query}::text is null or lower(coalesce(d.serial, '') || ' ' || coalesce(c.name, '')) like ${query})
          and (${opts.kind ?? null}::text is null or d.kind = ${opts.kind ?? null})
          and (${opts.status ?? null}::text is null or d.status = ${opts.status ?? null})
        order by d.created_at desc limit ${clampLimit(opts.limit, 20)}`;
      return rows.map((r) => ({
        id: r.id as string,
        kind: r.kind as string,
        spec: r.spec as DocumentSpec,
        status: r.status as string,
        serial: (r.serial as string) ?? null,
        archived: r.archived_at !== null && r.archived_at !== undefined,
      }));
    },
    async send(orgId, id, opts) {
      // Record the acknowledgement, exactly as POST /documents/:id/send does, so
      // "sent with acknowledged warnings" survives in the audit trail instead of
      // the status column flipping silently.
      const doc = await loadDoc(id);
      if (!doc) return { ok: false, error: 'not_found' };
      if (doc.archived) return { ok: false, error: 'document_archived' };
      const { report } = await computeAndAudit(env, orgId, doc.spec);
      const acknowledged = opts.acknowledge && report.verdict === 'review';
      await sql`
        update documents
        set status = 'sent', sent_at = now(), updated_at = now(),
            send_note = ${acknowledged ? 'sent with acknowledged warnings' : 'sent'}
        where id = ${id} and org_id = ${orgId}`;
      return { ok: true };
    },
    async setArchived(orgId, id, archived) {
      const rows = await sql`
        update documents
        set archived_at = case when ${archived} then now() else null end, updated_at = now()
        where id = ${id} and org_id = ${orgId}
        returning id`;
      return Boolean(rows[0]);
    },
    async deleteDocument(orgId, id) {
      const rows = await sql`delete from documents where id = ${id} and org_id = ${orgId} returning id`;
      return Boolean(rows[0]);
    },
    async crawlSite(orgId, urls) {
      const seeds: string[] = [];
      for (const raw of urls.slice(0, 5)) {
        const url = canonicalizeUrl(String(raw ?? '').trim());
        if (!url) continue;
        try {
          if (isPrivateAddress(new URL(url).hostname)) continue;
        } catch {
          continue;
        }
        if (!seeds.includes(url)) seeds.push(url);
      }
      if (seeds.length === 0) throw new Error('no_valid_urls');

      const plan = await loadOrgPlan(env, orgId);
      const decision = await consumeScoutPages(env, orgId, plan?.scoutPagesPerMonth ?? null, DEFAULT_BUDGET.maxPages);
      if (!decision.allowed) throw new Error('quota_exceeded');

      const { id } = await insertJob(sql, orgId, seeds, DEFAULT_BUDGET);
      if (env.SCOUT) {
        const stub = env.SCOUT.get(env.SCOUT.idFromName(id));
        await stub.fetch('https://scout/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orgId, jobId: id, seedUrls: seeds, budget: DEFAULT_BUDGET }),
        });
      }
      return { jobId: id };
    },
    async siteModel(orgId, jobId) {
      const model = await loadModel(sql, jobId);
      if (!model) return null;
      return assembleSite(model.seedUrls, model.pages, model.entities, model.relations, model.notes);
    },
    importPrices: (orgId, jobId, items) =>
      importPricesToStaging(sql, orgId, jobId, items as StagedPrice[]),
  };
}
