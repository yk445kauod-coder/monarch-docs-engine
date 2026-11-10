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
import type { AgentToolDef } from '@monarch/schema';
import { decideSend, type ToolOutcome } from '@monarch/engine';
import type {
  AuditReport,
  BrandKit,
  ComputedDoc,
  DocumentSpec,
  PriceItem,
} from '@monarch/schema';
import type { ExtractInput } from '@monarch/engine';
import { db, type Env } from '../db.js';
import { consumeDocument, loadOrgPlan } from '../quota.js';
import {
  loadBrand,
  auditContext,
  extractSpec,
  computeAndAudit,
  insertDocument,
  resolveDesign,
  emptyDesign,
  renderOne,
  type RenderFormat,
} from '../services.js';

/** The tool-facing service layer. Kept narrow so tests can supply a fake. */
export interface AgentServices {
  getBrand(orgId: string, brandId?: string): Promise<BrandKit>;
  searchPriceList(orgId: string, query?: string): Promise<PriceItem[]>;
  findClient(orgId: string, name: string): Promise<{ id: string; name: string } | null>;
  createClient(
    orgId: string,
    client: { name: string; address?: string; email?: string; phone?: string },
  ): Promise<{ id: string }>;
  extract(orgId: string, input: ExtractInput): Promise<DocumentSpec>;
  audit(orgId: string, spec: DocumentSpec): Promise<{ computed: ComputedDoc; audit: AuditReport }>;
  createDocument(orgId: string, spec: DocumentSpec, createdBy: string): Promise<{ id: string; serial: string }>;
  getDocument(orgId: string, id: string): Promise<{ id: string; spec: DocumentSpec; status: string; serial: string } | null>;
  updateDocument(orgId: string, id: string, spec: DocumentSpec): Promise<{ id: string } | null>;
  render(orgId: string, spec: DocumentSpec, format: RenderFormat): Promise<Uint8Array>;
  listDocuments(
    orgId: string,
    limit: number,
  ): Promise<{ id: string; kind: string; serial: string | null; status: string; created_at: string }[]>;
  send(orgId: string, id: string, opts: { acknowledge: boolean }): Promise<{ ok: true } | { ok: false; error: string }>;
  deleteDocument(orgId: string, id: string): Promise<boolean>;
}

export const AGENT_TOOLS: AgentToolDef[] = [
  { name: 'brand.get', description: 'Get the organisation brand kit (colours, fonts, logo, company details).', parameters: { type: 'object', properties: { brandId: { type: 'string' } } } },
  { name: 'pricelist.search', description: 'Search the active price list by description; returns matching items with unit prices.', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'client.find', description: 'Find an existing client by name.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'client.create', description: 'Create a client record.', parameters: { type: 'object', properties: { name: { type: 'string' }, address: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } }, required: ['name'] } },
  { name: 'doc.extract', description: 'Extract a document spec from text and return the spec, computed totals and audit report. Never returns a file.', parameters: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['quote', 'invoice', 'slides', 'sheet'] }, language: { type: 'string', enum: ['ar', 'en'] }, currency: { type: 'string' } }, required: ['text'] } },
  { name: 'doc.create', description: 'Create a draft document from a spec (counts against the plan quota). Returns the new id and serial.', parameters: { type: 'object', properties: { spec: { type: 'object' } }, required: ['spec'] } },
  { name: 'doc.get', description: 'Get a document by id, including its spec.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'doc.update', description: 'Replace a document spec. Sent documents are immutable.', parameters: { type: 'object', properties: { id: { type: 'string' }, spec: { type: 'object' } }, required: ['id', 'spec'] } },
  { name: 'doc.audit', description: 'Compute totals and run the audit rules for a spec. The verdict is derived by code, never by a model.', parameters: { type: 'object', properties: { spec: { type: 'object' } }, required: ['spec'] } },
  { name: 'doc.render', description: 'Render a spec to a file, returned base64-encoded. Formats: docx, pdf, pptx, xlsx, html.', parameters: { type: 'object', properties: { spec: { type: 'object' }, format: { type: 'string', enum: ['docx', 'pdf', 'pptx', 'xlsx', 'html'] } }, required: ['spec', 'format'] } },
  { name: 'doc.list', description: 'List recent documents for the organisation.', parameters: { type: 'object', properties: { limit: { type: 'number' } } } },
  { name: 'doc.send', description: 'Send a document to a client. Requires human confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' }, to: { type: 'string' }, acknowledge: { type: 'boolean' } }, required: ['id'] } },
  { name: 'doc.delete', description: 'Delete a document. Requires human confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' }, serial: { type: 'string' } }, required: ['id'] } },
  {
    name: 'ask_user',
    description:
      'Ask the owner a clarifying question instead of guessing, when a required detail is missing or ambiguous (client, quantity, tax, dates). Provide 2-4 concrete answer options; the UI also lets them type a custom answer. Pauses the turn until they answer.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, in the user\'s language.' },
        header: { type: 'string', description: 'A very short label for the question (2-4 words).' },
        options: {
          type: 'array',
          description: 'Ready-made answers.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              description: { type: 'string', description: 'Optional one-line explanation.' },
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

export const GATED_TOOLS: ReadonlySet<string> = new Set(['doc.send', 'doc.delete']);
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
    default:
      return `تنفيذ ${tool}؟`;
  }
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
      case 'brand.get':
        return { ok: true, result: await services.getBrand(orgId, a.brandId as string | undefined) };
      case 'pricelist.search':
        return { ok: true, result: await services.searchPriceList(orgId, a.query as string | undefined) };
      case 'client.find': {
        const found = await services.findClient(orgId, String(a.name ?? ''));
        return found ? { ok: true, result: found } : { ok: false, error: 'client_not_found' };
      }
      case 'client.create':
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
        const created = await services.createDocument(orgId, a.spec as DocumentSpec, String(a.createdBy ?? ''));
        return { ok: true, result: created };
      }
      case 'doc.get': {
        const doc = await services.getDocument(orgId, String(a.id ?? ''));
        return doc ? { ok: true, result: doc } : { ok: false, error: 'not_found' };
      }
      case 'doc.update': {
        const updated = await services.updateDocument(orgId, String(a.id ?? ''), a.spec as DocumentSpec);
        return updated ? { ok: true, result: updated } : { ok: false, error: 'not_found' };
      }
      case 'doc.audit': {
        const { computed, audit } = await services.audit(orgId, a.spec as DocumentSpec);
        return { ok: true, result: { computed, audit } };
      }
      case 'doc.render': {
        const bytes = await services.render(orgId, a.spec as DocumentSpec, a.format as RenderFormat);
        return { ok: true, result: { format: a.format, bytes: bytes.length } };
      }
      case 'doc.list':
        return { ok: true, result: await services.listDocuments(orgId, Number(a.limit ?? 20) || 20) };
      case 'doc.send': {
        // Re-check the gate here: the document may have changed since the proposal.
        const doc = await services.getDocument(orgId, String(a.id ?? ''));
        if (!doc) return { ok: false, error: 'not_found' };
        const { audit } = await services.audit(orgId, doc.spec);
        const decision = decideSend({
          verdict: audit.verdict,
          findings: audit.findings,
          acknowledge: a.acknowledge === true,
        });
        if (!decision.allowed) return { ok: false, error: decision.reason ?? 'blocked' };
        return await services.send(orgId, doc.id, { acknowledge: a.acknowledge === true });
      }
      case 'doc.delete': {
        const ok = await services.deleteDocument(orgId, String(a.id ?? ''));
        return ok ? { ok: true, result: { deleted: true } } : { ok: false, error: 'not_found' };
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
  return {
    getBrand: (orgId, brandId) => loadBrand(env, orgId, brandId),
    async searchPriceList(orgId, query) {
      const { priceList } = await auditContext(env, orgId);
      if (!query) return priceList;
      const needle = query.toLowerCase();
      return priceList.filter((p) => p.description.toLowerCase().includes(needle));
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
      const { document } = await insertDocument(env, orgId, spec, { createdBy: createdBy || null });
      return { id: document!.id as string, serial: document!.serial as string };
    },
    async getDocument(orgId, id) {
      const rows = await sql`select id, spec, status, serial from documents where id = ${id} and org_id = ${orgId} limit 1`;
      const row = rows[0];
      return row
        ? { id: row.id as string, spec: row.spec as DocumentSpec, status: row.status as string, serial: row.serial as string }
        : null;
    },
    async updateDocument(orgId, id, spec) {
      const rows = await sql`
        update documents set spec = ${JSON.stringify(spec)}::jsonb, updated_at = now()
        where id = ${id} and org_id = ${orgId} and status <> 'sent' returning id`;
      return rows[0] ? { id: rows[0].id as string } : null;
    },
    async render(orgId, spec, format) {
      const brand = await loadBrand(env, orgId);
      const computed = (await computeAndAudit(env, orgId, spec)).computed;
      const needsDesign = format === 'pptx' || format === 'html';
      const design = needsDesign ? (await resolveDesign(env, spec, brand)).design : emptyDesign();
      return renderOne(format, spec, computed, brand, design);
    },
    async listDocuments(orgId, limit) {
      const rows = await sql`select id, kind, serial, status, created_at from documents where org_id = ${orgId} order by created_at desc limit ${limit}`;
      return rows.map((r) => ({
        id: r.id as string,
        kind: r.kind as string,
        serial: (r.serial as string) ?? null,
        status: r.status as string,
        created_at: String(r.created_at),
      }));
    },
    async send(orgId, id) {
      const rows = await sql`
        update documents set status = 'sent', sent_at = now(), updated_at = now()
        where id = ${id} and org_id = ${orgId} returning id`;
      if (!rows[0]) return { ok: false, error: 'not_found' };
      return { ok: true };
    },
    async deleteDocument(orgId, id) {
      const rows = await sql`delete from documents where id = ${id} and org_id = ${orgId} returning id`;
      return Boolean(rows[0]);
    },
  };
}
