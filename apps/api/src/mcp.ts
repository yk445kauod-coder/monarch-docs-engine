/**
 * Monarch MCP server.
 *
 * Exposes the engine to any MCP client (Claude Desktop, IDE agents, another
 * agent) as tools: brand.get, pricelist.search, doc.extract, doc.audit,
 * doc.render, doc.list. Every tool is tenant-scoped by the org key that
 * authenticated the request, so a client can only ever touch its own data.
 *
 * The tools are defined against `McpServices` so the protocol layer can be
 * tested without a database; `liveServices` wires the real pipeline in.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import {
  audit as runAudit,
  assembleSite,
  calc,
  canonicalizeUrl,
  DEFAULT_BUDGET,
  isPrivateAddress,
  type ExtractInput,
  type SiteModel,
} from '@monarch/engine';
import {
  DocumentSpecSchema,
  type AuditReport,
  type BrandKit,
  type ComputedDoc,
  type DocumentSpec,
  type PriceItem,
} from '@monarch/schema';
import { adminDb, db, type Env } from './db.js';
import { consumeScoutPages, loadOrgPlan } from './quota.js';
import { sha256 } from './channels.js';
import { insertJob, loadModel } from './scout/store.js';
import {
  auditContext,
  loadBrand,
  extractSpec,
  resolveDesign,
  emptyDesign,
  renderOne,
  type RenderFormat,
} from './services.js';

/** The operations the tools call. Kept narrow so tests can supply a fake. */
export interface McpServices {
  getBrand(orgId: string, brandId?: string): Promise<BrandKit>;
  searchPriceList(orgId: string, query?: string): Promise<PriceItem[]>;
  extract(orgId: string, input: ExtractInput): Promise<DocumentSpec>;
  audit(orgId: string, spec: DocumentSpec): Promise<{ computed: ComputedDoc; audit: AuditReport }>;
  render(
    orgId: string,
    spec: DocumentSpec,
    format: RenderFormat,
    brand?: BrandKit,
  ): Promise<Uint8Array>;
  listDocuments(
    orgId: string,
    limit: number,
  ): Promise<{ id: string; kind: string; serial: string | null; status: string; created_at: string }[]>;
  crawl(orgId: string, urls: string[]): Promise<{ jobId: string }>;
  siteModel(orgId: string, jobId: string): Promise<SiteModel | null>;
}

/** Tool descriptors, shared by the list handler and the docs. */
export const MCP_TOOLS = [
  {
    name: 'brand.get',
    description: 'Get the organisation brand kit (colours, fonts, logo, company details).',
    inputSchema: {
      type: 'object' as const,
      properties: { brandId: { type: 'string', description: 'Optional brand id; default brand when omitted.' } },
    },
  },
  {
    name: 'pricelist.search',
    description: 'Search the active price list by description. Returns matching items with unit prices.',
    inputSchema: {
      type: 'object' as const,
      properties: { query: { type: 'string', description: 'Case-insensitive substring to match.' } },
    },
  },
  {
    name: 'doc.extract',
    description:
      'Extract a document spec from text (an email, a note, a requirements list). Returns the spec, the computed totals and the audit report. Never returns a file.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        text: { type: 'string', description: 'The source text to extract from.' },
        kind: { type: 'string', enum: ['quote', 'invoice', 'slides', 'sheet'] },
        language: { type: 'string', enum: ['ar', 'en'] },
        currency: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'doc.audit',
    description:
      'Compute totals and run the audit rules for a document spec. The verdict (blocked/review/ok) is derived by code, never by a model.',
    inputSchema: {
      type: 'object' as const,
      properties: { spec: { type: 'object', description: 'A DocumentSpec.' } },
      required: ['spec'],
    },
  },
  {
    name: 'doc.render',
    description:
      'Render a document spec to a file and return it base64-encoded. Formats: docx, pdf, pptx, xlsx, html.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        spec: { type: 'object', description: 'A DocumentSpec.' },
        format: { type: 'string', enum: ['docx', 'pdf', 'pptx', 'xlsx', 'html'] },
        brandId: { type: 'string' },
      },
      required: ['spec', 'format'],
    },
  },
  {
    name: 'doc.list',
    description: 'List recent documents for the organisation.',
    inputSchema: {
      type: 'object' as const,
      properties: { limit: { type: 'number', description: 'Max rows (1-100, default 20).' } },
    },
  },
  {
    name: 'scout.crawl',
    description:
      'Crawl one or more website URLs into a structured model of the business (services, products, prices, contacts). Spends the plan crawl budget. Returns a job id to poll with scout.model.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        urls: { type: 'array', items: { type: 'string' }, description: 'Up to five site URLs.' },
      },
      required: ['urls'],
    },
  },
  {
    name: 'scout.model',
    description:
      'Read a finished crawl as a site model: brand, pages, entities and relations, each citing the page it came from.',
    inputSchema: {
      type: 'object' as const,
      properties: { jobId: { type: 'string', description: 'The id returned by scout.crawl.' } },
      required: ['jobId'],
    },
  },
] as const;

const asText = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

const asError = (message: string): CallToolResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

/** A loose record read from the tool call arguments. */
type Args = Record<string, unknown>;

/**
 * Turn Zod issues into a short, model-readable list like
 * `items.0.uom: Required`. A bare "invalid spec" leaves the caller guessing
 * which field is wrong, so the path is always included.
 */
function describeIssues(issues: readonly { path?: PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 5)
    .map((issue) => `${(issue.path ?? []).map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

function parseSpec(args: Args): { spec: DocumentSpec } | { error: string } {
  const parsed = DocumentSpecSchema.safeParse(args.spec);
  if (parsed.success) return { spec: parsed.data };
  return { error: `invalid spec — ${describeIssues(parsed.error.issues)}` };
}

/**
 * Build an MCP server bound to one organisation. A fresh instance is created per
 * request (stateless transport), so no session state leaks between callers.
 */
export function createMonarchMcpServer(services: McpServices, orgId: string): Server {
  const server = new Server(
    { name: 'monarch', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...MCP_TOOLS] }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const args = (request.params.arguments ?? {}) as Args;
    try {
      switch (request.params.name) {
        case 'brand.get': {
          const brand = await services.getBrand(orgId, args.brandId as string | undefined);
          return asText({ brand });
        }
        case 'pricelist.search': {
          const items = await services.searchPriceList(orgId, args.query as string | undefined);
          return asText({ items });
        }
        case 'doc.extract': {
          if (typeof args.text !== 'string' || !args.text.trim()) {
            return asError('text is required');
          }
          const input: ExtractInput = {
            kind: (args.kind as DocumentSpec['kind']) ?? 'quote',
            language: (args.language as DocumentSpec['language']) ?? 'ar',
            currency: (args.currency as string) ?? 'EGP',
            text: args.text,
          };
          const spec = await services.extract(orgId, input);
          const { computed, audit } = await services.audit(orgId, spec);
          return asText({ spec, computed, audit });
        }
        case 'doc.audit': {
          const parsed = parseSpec(args);
          if ('error' in parsed) return asError(parsed.error);
          const { computed, audit } = await services.audit(orgId, parsed.spec);
          return asText({ computed, audit });
        }
        case 'doc.render': {
          const parsed = parseSpec(args);
          if ('error' in parsed) return asError(parsed.error);
          const spec = parsed.spec;
          const format = args.format as RenderFormat;
          if (!['docx', 'pdf', 'pptx', 'xlsx', 'html'].includes(format)) {
            return asError('format must be one of docx, pdf, pptx, xlsx, html');
          }
          const brand = args.brandId
            ? await services.getBrand(orgId, args.brandId as string)
            : undefined;
          const bytes = await services.render(orgId, spec, format, brand);
          return asText({
            format,
            bytes: bytes.length,
            encoding: 'base64',
            base64: Buffer.from(bytes).toString('base64'),
          });
        }
        case 'doc.list': {
          const limit = Math.min(Math.max(Number(args.limit ?? 20) || 20, 1), 100);
          const documents = await services.listDocuments(orgId, limit);
          return asText({ documents });
        }
        case 'scout.crawl': {
          const urls = Array.isArray(args.urls) ? (args.urls as string[]) : [];
          if (urls.length === 0) return asError('urls is required');
          return asText(await services.crawl(orgId, urls));
        }
        case 'scout.model': {
          if (typeof args.jobId !== 'string' || !args.jobId) return asError('jobId is required');
          const model = await services.siteModel(orgId, args.jobId);
          return model ? asText({ model }) : asError('not_found');
        }
        default:
          return asError(`unknown tool: ${request.params.name}`);
      }
    } catch (error) {
      return asError(error instanceof Error ? error.message : 'tool failed');
    }
  });

  return server;
}

/** The live services: the same pipeline the REST routes use. */
export function liveServices(env: Env): McpServices {
  return {
    getBrand: (orgId, brandId) => loadBrand(env, orgId, brandId),
    async searchPriceList(orgId, query) {
      const { priceList } = await auditContext(env, orgId);
      if (!query) return priceList;
      const needle = query.toLowerCase();
      return priceList.filter((p) => p.description.toLowerCase().includes(needle));
    },
    extract: (orgId, input) => extractSpec(env, input),
    async audit(orgId, spec) {
      const { priceList, history } = await auditContext(env, orgId);
      const computed = calc(spec);
      const report = runAudit({
        spec,
        computed,
        priceList,
        history,
        defaults: { taxRate: Number(env.DEFAULT_TAX_RATE || '14'), highDiscountThreshold: 20 },
      });
      return { computed, audit: report };
    },
    async render(orgId, spec, format, brand) {
      const kit = brand ?? (await loadBrand(env, orgId));
      const computed = calc(spec);
      const needsDesign = format === 'pptx' || format === 'html';
      const design = needsDesign ? (await resolveDesign(env, spec, kit)).design : emptyDesign();
      return renderOne(format, spec, computed, kit, design, env.BROWSER);
    },
    async listDocuments(orgId, limit) {
      const rows = await db(env, orgId)`
        select id, kind, serial, status, created_at from documents
        where org_id = ${orgId} order by created_at desc limit ${limit}`;
      return rows.map((r) => ({
        id: r.id as string,
        kind: r.kind as string,
        serial: (r.serial as string) ?? null,
        status: r.status as string,
        created_at: String(r.created_at),
      }));
    },
    async crawl(orgId, urls) {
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

      const sql = db(env, orgId);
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
      const model = await loadModel(db(env, orgId), jobId);
      if (!model) return null;
      return assembleSite(model.seedUrls, model.pages, model.entities, model.relations, model.notes);
    },
  };
}

/**
 * Resolve an org key to its organisation, but only when the plan allows MCP.
 * The key is matched by hash, so a leaked list of hashes is not a list of keys.
 */
export async function resolveMcpOrg(
  env: Env,
  key: string,
): Promise<{ orgId: string } | null> {
  const hash = await sha256(key);
  const rows = await adminDb(env)`
    select org_id from channels
    where type = 'mcp' and enabled = true and secret_hash = ${hash} limit 1`;
  const row = rows[0];
  if (!row) return null;
  const orgId = row.org_id as string;
  const plan = await loadOrgPlan(env, orgId);
  if (!plan?.mcpEnabled) return null;
  return { orgId };
}
