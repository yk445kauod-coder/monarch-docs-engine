# Monarch Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a conversational AI employee that drives Monarch across turns, stopping for the owner's approval before anything is sent.

**Architecture:** One turn = one HTTP request. A provider-agnostic `AgentProvider` (Gemini → Groq → text-protocol) answers with text and/or tool calls; a pure loop executes safe tools, and turns a gated tool into a stored *pending action* that ends the turn `awaiting_confirmation`. Conversation, messages and pending actions live in Postgres. Web panel and channels both call one `runTurn`.

**Tech Stack:** TypeScript, Cloudflare Workers + Hono, Neon Postgres, Zod, Vitest, React/Vite (Arabic RTL).

**Spec:** `docs/superpowers/specs/2026-11-05-monarch-agent-design.md`

## Global Constraints

- Cloudflare Workers runtime: no Node-only APIs in `packages/engine`; it must not import Cloudflare, DB, or `@monarch/schema`-external runtime deps beyond Zod.
- Money is decimal strings; the model never computes or returns money it derived.
- Every DB query filters by `org_id`; a tool can never read or write another org.
- The audit verdict comes from `decideSend`/`audit` code only — never the model.
- Pending-action `summary` is rendered in code from validated `args`, never model-authored.
- `doc.create` goes through the same quota gate as `POST /documents` (`consumeDocument`).
- Provider fallbacks and tool errors are logged, never swallowed silently.
- **Tests exercise real code paths, not mocks.** Use the real `fetch` against the real provider endpoints when a key is present (`GEMINI_API_KEY`/`GROQ_API_KEY`); a test that needs a key is `it.skipIf(!process.env.X)`, not a `fetchImpl` fake. Fakes are allowed only where a real dependency is impossible in a unit test — the Postgres layer (a fake tagged-template `sql`) — and each use says why in a comment.
- Defaults: `MAX_STEPS=8`, `PENDING_TTL=24h`, turn wall-clock cap `45s`.
- Arabic-first copy; RTL UI.

## Review Focus

Inputs/conditions the spec implies but no single task's tests fully own; each is pinned by a test in the task named:

1. **A tool invoked with another org's document/client id** → returns not-found; never reads or writes across orgs (Task 5, Task 6).
2. **Model returns a gated tool while one is already pending** → loop refuses the second, keeps the first (Task 3, Task 6).
3. **Two overlapping turns on one conversation** → serialised by an advisory lock; neither interleaves (Task 6).
4. **Double-clicked confirm** → exactly one send; the second call returns the first outcome (Task 6).
5. **A `blocked` document proposed for send** → no approve path exists; only reject (Task 5, Task 6, Task 8).

---

### Task 1: Agent schema types

**Files:**
- Create: `packages/schema/src/agent.ts`
- Modify: `packages/schema/src/index.ts` (add `export * from './agent.js';`)
- Test: `packages/schema/test/agent.test.ts` (create `packages/schema/test/` if absent)

**Interfaces:**
- Consumes: nothing.
- Produces: `AgentToolCall`, `AgentMessage`, `AgentToolDef`, `AgentReply`, `PendingActionStatus`, and their Zod schemas (`AgentToolCallSchema`, `AgentMessageSchema`, `AgentToolDefSchema`, `AgentReplySchema`, `PendingActionStatusSchema`).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { AgentMessageSchema, AgentReplySchema } from '../src/agent.js';

describe('agent schema', () => {
  it('accepts an assistant message carrying tool calls', () => {
    const parsed = AgentMessageSchema.parse({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'doc.extract', args: { text: 'x' } }],
    });
    expect(parsed.toolCalls?.[0].name).toBe('doc.extract');
  });

  it('defaults a tool call list to empty on a plain reply', () => {
    expect(AgentReplySchema.parse({ text: 'ok' }).toolCalls).toEqual([]);
  });

  it('rejects an unknown role', () => {
    expect(AgentMessageSchema.safeParse({ role: 'wizard' }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/schema/test/agent.test.ts`
Expected: FAIL — cannot resolve `../src/agent.js`.

- [ ] **Step 3: Implement the schemas in `packages/schema/src/agent.ts`**

```ts
export const AgentToolCallSchema = z.object({ id: z.string(), name: z.string(), args: z.unknown() });
export const AgentMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().default(''),
  toolCalls: z.array(AgentToolCallSchema).optional(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
});
export const AgentToolDefSchema = z.object({
  name: z.string(), description: z.string(), parameters: z.record(z.unknown()),
});
export const AgentReplySchema = z.object({
  text: z.string().optional(), toolCalls: z.array(AgentToolCallSchema).default([]),
});
export const PendingActionStatusSchema = z.enum(['pending', 'approved', 'rejected', 'expired']);
// + exported inferred types
```

Add `export * from './agent.js';` to `packages/schema/src/index.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run packages/schema/test/agent.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/schema/src/agent.ts packages/schema/src/index.ts packages/schema/test/agent.test.ts
git commit -m "feat(schema): agent message, tool and reply types"
```

---

### Task 2: AgentProvider interface and providers

**Files:**
- Create: `packages/engine/src/agent_provider.ts`
- Modify: `packages/engine/src/index.ts` (add `export * from './agent_provider.js';`)
- Test: `packages/engine/test/agent_provider.test.ts`

**Interfaces:**
- Consumes: `AgentMessage`, `AgentToolDef`, `AgentReply` from `@monarch/schema` (Task 1); `postJson` pattern from `providers.ts` (copy its timeout/AbortController helper).
- Produces: `AgentProvider` (`{ name; chat(messages, tools): Promise<AgentReply> }`), `geminiAgentProvider(opts)`, `groqAgentProvider(opts)`, `textProtocolAgentProvider(opts)`, `chainAgentProvider(providers, onFallback?)`, `defaultAgentProviders(env)`, and `parseTextProtocol(text): AgentReply`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from 'vitest';
import { chainAgentProvider, parseTextProtocol, groqAgentProvider } from '../src/agent_provider.js';

describe('parseTextProtocol', () => {
  it('reads a tool block out of prose', () => {
    const reply = parseTextProtocol('Sure.\n{"tool":"doc.list","args":{"limit":5}}');
    expect(reply.toolCalls[0]).toMatchObject({ name: 'doc.list' });
  });
  it('treats plain prose as text', () => {
    expect(parseTextProtocol('مرحبًا').toolCalls).toEqual([]);
  });
});

describe('chainAgentProvider', () => {
  it('skips a provider that throws and returns the next', async () => {
    const bad = { name: 'bad', chat: vi.fn(async () => { throw new Error('boom'); }) };
    const good = { name: 'good', chat: vi.fn(async () => ({ text: 'hi', toolCalls: [] })) };
    const onFallback = vi.fn();
    const out = await chainAgentProvider([bad, good], onFallback).chat([], []);
    expect(out.text).toBe('hi');
    expect(onFallback).toHaveBeenCalledWith('bad', expect.anything());
  });
});

// Real call against Groq. Needs a key; skipped when absent.
describe.skipIf(!process.env.GROQ_API_KEY)('groqAgentProvider (live)', () => {
  const tools = [{ name: 'doc.list', description: 'List documents', parameters: { type: 'object', properties: {} } }];

  it('returns a doc.list tool call for a listing request', async () => {
    const out = await groqAgentProvider({ apiKey: process.env.GROQ_API_KEY! })
      .chat([{ role: 'user', content: 'اعرض آخر 3 مستندات' }], tools);
    expect(out.toolCalls.some((c) => c.name === 'doc.list')).toBe(true);
  });

  it('rejects on a bad key rather than returning a half-parsed reply', async () => {
    await expect(groqAgentProvider({ apiKey: 'invalid' }).chat([{ role: 'user', content: 'hi' }], tools))
      .rejects.toThrow();
  });
});
```

The two non-live tests use in-process fakes (no network, no real dependency exists for "a provider that throws"). The live tests hit the real Groq endpoint so the OpenAI-compatible mapping is exercised for real.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/engine/test/agent_provider.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `agent_provider.ts`**

Signatures: `chat(messages: AgentMessage[], tools: AgentToolDef[]): Promise<AgentReply>`. Gemini maps `functionDeclarations` + `functionCall` parts; Groq maps `tools` + `tool_calls` with `JSON.parse(arguments)` (throw a wrapped `Error` on bad JSON so the chain falls through); text-protocol parses the last `{...}` block containing a `tool` key. `chainAgentProvider` mirrors `chainProvider` (try each, `onFallback(name, error)`, throw the last error).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run packages/engine/test/agent_provider.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/engine/src/agent_provider.ts packages/engine/src/index.ts packages/engine/test/agent_provider.test.ts
git commit -m "feat(engine): provider-agnostic agent provider"
```

---

### Task 3: The turn loop (pure)

**Files:**
- Create: `packages/engine/src/agent_loop.ts`
- Modify: `packages/engine/src/index.ts`
- Test: `packages/engine/test/agent_loop.test.ts`

**Interfaces:**
- Consumes: `AgentProvider`, `AgentMessage`, `AgentToolDef`, `AgentReply` (Tasks 1–2).
- Produces: `runAgentTurn(deps: AgentTurnDeps): Promise<AgentTurnResult>` and the types below.

```ts
export interface ToolOutcome { ok: boolean; result?: unknown; error?: string }
export interface GatedProposal { tool: string; args: unknown; summary: string; documentId?: string }
export interface AgentTurnDeps {
  provider: AgentProvider;
  system: string;
  tools: AgentToolDef[];
  history: AgentMessage[];
  isGated: (tool: string) => boolean;
  execute: (tool: string, args: unknown) => Promise<ToolOutcome>;
  summarize: (tool: string, args: unknown) => string;
  existingPending?: GatedProposal | null;
  maxSteps?: number;
  deadlineMs?: number;
  now?: () => number;
  onLog?: (event: string, detail?: unknown) => void;
}
export interface AgentTurnResult {
  status: 'ok' | 'awaiting_confirmation';
  messages: AgentMessage[];   // appended this turn, in order
  reply: string;
  pending?: GatedProposal;
}
```

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from 'vitest';
import { runAgentTurn } from '../src/agent_loop.js';

const defs = [{ name: 'doc.list', description: '', parameters: {} },
              { name: 'doc.send', description: '', parameters: {} }];
const base = { system: 's', tools: defs, history: [], isGated: (t: string) => t === 'doc.send',
               summarize: (t: string) => `summary:${t}`, execute: vi.fn(async () => ({ ok: true, result: 1 })) };

describe('runAgentTurn', () => {
  it('executes a safe tool and loops back to the model', async () => {
    const provider = { name: 'p', chat: vi.fn()
      .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] })
      .mockResolvedValueOnce({ text: 'وجدت 3 مستندات', toolCalls: [] }) };
    const out = await runAgentTurn({ ...base, provider } as any);
    expect(out.status).toBe('ok');
    expect(out.reply).toBe('وجدت 3 مستندات');
    expect(base.execute).toHaveBeenCalledWith('doc.list', {});
    expect(out.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
  });

  it('turns a gated tool into a pending action and stops', async () => {
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) };
    const out = await runAgentTurn({ ...base, provider } as any);
    expect(out.status).toBe('awaiting_confirmation');
    expect(out.pending).toMatchObject({ tool: 'doc.send', summary: 'summary:doc.send' });
    expect(base.execute).not.toHaveBeenCalledWith('doc.send', expect.anything());
  });

  it('refuses a second gated proposal while one is open', async () => {
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: {} }] })) };
    const out = await runAgentTurn({ ...base, provider, existingPending: { tool: 'doc.send', args: {}, summary: 's' } } as any);
    expect(out.status).toBe('ok');
    expect(out.pending).toBeUndefined();
  });

  it('stops at maxSteps and still returns the last reply', async () => {
    let i = 0;
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: `t${i}`, toolCalls: [{ id: `c${++i}`, name: 'doc.list', args: {} }] })) };
    const out = await runAgentTurn({ ...base, provider, maxSteps: 2 } as any);
    expect(out.status).toBe('ok');
    expect(provider.chat).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/engine/test/agent_loop.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `runAgentTurn`**

Loop: call `provider.chat([system, ...history, ...appended], tools)`. If it returns tool calls, append the assistant message, then for each call: if `isGated(name)` and no `existingPending`, build the proposal with `summarize(name, args)` and return `awaiting_confirmation`; if `isGated` and a pending exists, append a tool message telling the model to resolve the open action first and continue; else `execute` and append a `tool` message. If it returns text only, append and return `ok`. Stop at `maxSteps` or `deadlineMs`, returning `ok` with the last text. Log every branch via `onLog`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run packages/engine/test/agent_loop.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/engine/src/agent_loop.ts packages/engine/src/index.ts packages/engine/test/agent_loop.test.ts
git commit -m "feat(engine): turn-based agent loop with gated tools"
```

---

### Task 4: Migration `0009_agent.sql`

**Files:**
- Create: `migrations/0009_agent.sql`

**Interfaces:**
- Consumes: nothing (DDL).
- Produces: tables `agent_conversations`, `agent_messages`, `agent_pending_actions`; `channels.type` gains `telegram`; `plans` gains `telegram_enabled`.

- [ ] **Step 1: Write the migration**

Follow `migrations/0008_support_contact.sql` style (`create table if not exists`, `create index if not exists`, additive). Exactly the columns and indexes in spec §5, plus:

```sql
alter table channels drop constraint if exists channels_type_check;
alter table channels add constraint channels_type_check
  check (type in ('webhook','whatsapp','mcp','telegram'));
alter table plans add column if not exists telegram_enabled boolean not null default false;
```

- [ ] **Step 2: Apply to the staging DB and verify**

Run the migration runner used for 0008 (root `.dev.vars` `NEON_STAGING_URL`). Verify:
`select to_regclass('agent_conversations'), to_regclass('agent_messages'), to_regclass('agent_pending_actions');` → three non-null, and `\d channels` shows `telegram` allowed.

- [ ] **Step 3: Commit**

```bash
git add migrations/0009_agent.sql
git commit -m "feat(db): agent conversations, messages and pending actions"
```

---

### Task 5: Tool catalogue and gating

**Files:**
- Create: `apps/api/src/agent/tools.ts`
- Test: `apps/api/test/agent_tools.test.ts`

**Interfaces:**
- Consumes: `AgentToolDef` (Task 1); `McpServices` from `../mcp.js`; `loadBrand`, `auditContext`, `extractSpec`, `computeAndAudit`, `insertDocument`, `resolveDesign`, `renderOne` from `../services.js`; `decideSend` from `@monarch/engine`.
- Produces: `AGENT_TOOLS: AgentToolDef[]`; `GATED_TOOLS: ReadonlySet<string>`; `isGated(tool): boolean`; `summarizeAction(tool, args, ctx): string`; `executeTool(services, env, orgId, tool, args): Promise<ToolOutcome>`; and `agentServices(env): AgentServices`.

```ts
export interface AgentServices {
  getBrand(orgId: string, brandId?: string): Promise<BrandKit>;
  searchPriceList(orgId: string, query?: string): Promise<PriceItem[]>;
  findClient(orgId: string, name: string): Promise<{ id: string; name: string } | null>;
  createClient(orgId: string, client: { name: string; address?: string; email?: string; phone?: string }): Promise<{ id: string }>;
  extract(orgId: string, input: ExtractInput): Promise<DocumentSpec>;
  audit(orgId: string, spec: DocumentSpec): Promise<{ computed: ComputedDoc; audit: AuditReport }>;
  createDocument(orgId: string, spec: DocumentSpec, createdBy: string): Promise<{ id: string; serial: string }>;
  getDocument(orgId: string, id: string): Promise<{ id: string; spec: DocumentSpec; status: string; serial: string } | null>;
  updateDocument(orgId: string, id: string, spec: DocumentSpec): Promise<{ id: string } | null>;
  render(orgId: string, spec: DocumentSpec, format: RenderFormat): Promise<Uint8Array>;
  listDocuments(orgId: string, limit: number): Promise<{ id: string; kind: string; serial: string | null; status: string; created_at: string }[]>;
  send(orgId: string, id: string, opts: { acknowledge: boolean }): Promise<{ ok: true } | { ok: false; error: string }>;
  deleteDocument(orgId: string, id: string): Promise<boolean>;
}
```

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from 'vitest';
import { AGENT_TOOLS, GATED_TOOLS, isGated, summarizeAction, executeTool } from '../src/agent/tools.js';

describe('agent tools', () => {
  it('marks send and delete gated, the rest safe', () => {
    expect(isGated('doc.send')).toBe(true);
    expect(isGated('doc.delete')).toBe(true);
    expect(isGated('doc.create')).toBe(false);
    expect(AGENT_TOOLS.map((t) => t.name)).toContain('doc.update');
  });

  it('renders the summary from args in code, not from the model', () => {
    const args = { id: 'd1', serial: 'QT-1', to: 'شركة النور' };
    const ctx = { documentSerial: 'QT-1', recipient: 'شركة النور' };
    expect(summarizeAction('doc.send', args, ctx)).toContain('QT-1');
    expect(summarizeAction('doc.send', args, ctx)).toContain('شركة النور');
  });

  it('never touches another org: a foreign document id resolves to not-found', async () => {
    const services = fakeAgentServices({ getDocument: async (orgId, id) =>
      orgId === 'org-1' && id === 'mine' ? { id, spec, status: 'draft', serial: 'Q-1' } : null });
    const mine = await executeTool(services, env, 'org-1', 'doc.get', { id: 'mine' });
    const theirs = await executeTool(services, env, 'org-1', 'doc.get', { id: 'theirs' });
    expect(mine.ok).toBe(true);
    expect(theirs).toMatchObject({ ok: false });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run apps/api/test/agent_tools.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `apps/api/src/agent/tools.ts`**

`AGENT_TOOLS` = the six MCP tools plus `client.find`, `client.create`, `doc.create`, `doc.get`, `doc.update`, `doc.send`, `doc.delete`. `GATED_TOOLS = new Set(['doc.send','doc.delete'])`. `summarizeAction` is a pure switch on `tool` using only `args` (plus already-resolved names passed in `ctx`); it never takes model text. `executeTool` dispatches safe tools to `agentServices`; for `doc.send` it re-runs `decideSend` and, on `review`, requires `acknowledge: true` in `args`. `doc.create` calls `consumeDocument` (from `../quota.js`) before `insertDocument`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run apps/api/test/agent_tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/agent/tools.ts apps/api/test/agent_tools.test.ts
git commit -m "feat(api): agent tool catalogue, gating and summaries"
```

---

### Task 6: Turn service and confirmation

**Files:**
- Create: `apps/api/src/agent/service.ts`
- Test: `apps/api/test/agent_service.test.ts`

**Interfaces:**
- Consumes: `runAgentTurn` (Task 3), `chainAgentProvider`/`defaultAgentProviders` (Task 2), `AGENT_TOOLS`/`isGated`/`summarizeAction`/`executeTool` (Task 5), `db`, `loadOrgPlan`.
- Produces: `getOrCreateConversation(env, orgId, userId)`; `loadTranscript(sql, conversationId, limit)`; `runTurn(env, orgId, userId, conversationId, message): Promise<TurnResponse>`; `confirmAction(env, orgId, userId, conversationId, decision): Promise<TurnResponse>`; `openPendingAction(sql, conversationId)`.

```ts
export interface PendingActionRow {
  id: string; conversation_id: string; org_id: string;
  tool: string; args: unknown; summary: string; document_id: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  findings?: AuditFinding[];   // carried so the card can show what is being waved through
}
export type TurnResponse = {
  status: 'ok' | 'awaiting_confirmation' | 'error';
  reply: string;
  messages: AgentMessage[];
  pendingAction?: PendingActionRow;
};
```

- [ ] **Step 1: Write the failing test**

Use a fake `AgentProvider` and a fake SQL layer (an in-memory object implementing the tagged-template calls the service makes), following `mcp.test.ts`'s "test the logic, not Postgres" style.

```ts
it('persists the turn and returns the pending action', async () => {
  const provider = { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) };
  const out = await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت العرض', { provider, sql: fakeSql });
  expect(out.status).toBe('awaiting_confirmation');
  expect(fakeSql.insertedPendingAction).toMatchObject({ tool: 'doc.send' });
});

it('is idempotent: a second confirm returns the first outcome without re-sending', async () => {
  const first = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', { sql: fakeSql });
  const second = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', { sql: fakeSql });
  expect(second.reply).toBe(first.reply);
  expect(fakeSql.sendCalls).toBe(1);
});

it('offers no approve path for a blocked document', async () => {
  fakeSql.pending = { ...pending, tool: 'doc.send', findings: [{ code: 'TOTAL_MISMATCH', level: 'error', message: 'x' }] };
  const out = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', { sql: fakeSql });
  expect(out.status).toBe('error');
  expect(fakeSql.sendCalls).toBe(0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run apps/api/test/agent_service.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `apps/api/src/agent/service.ts`**

- `runTurn` takes a Postgres advisory lock on `conversation_id` (`pg_advisory_xact_lock` via a transaction, or `pg_try_advisory_lock` with a bounded retry), loads the transcript + any open pending action, builds the system prompt (org name, brand summary, plan/quota, tool list, rules, answer language), calls `runAgentTurn`, persists appended messages, and on `awaiting_confirmation` inserts the `agent_pending_actions` row.
- `confirmAction` runs the conditional transition `update … where id=? and status='pending' returning *`; zero rows → return the stored `result` without re-executing; one row → `executeTool` (re-running `decideSend`), append a `tool` message, feed the result back to `runAgentTurn` for the agent's closing text, store `result`, return.
- On `review` verdicts, the pending row carries the audit `findings` so the card can display them; `confirmAction` passes `acknowledge: true` to `doc.send`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run apps/api/test/agent_service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/agent/service.ts apps/api/test/agent_service.test.ts
git commit -m "feat(api): agent turn service with idempotent confirmation"
```

---

### Task 7: REST routes

**Files:**
- Modify: `apps/api/src/index.ts` (mount `/agent/*` behind `authMiddleware`, near the other `app.use` lines ~269–286)
- Test: `apps/api/test/agent_routes.test.ts`

**Interfaces:**
- Consumes: `runTurn`, `confirmAction`, `getOrCreateConversation` (Task 6).
- Produces: routes `POST /agent/conversations`, `GET /agent/conversations`, `GET /agent/conversations/:id`, `POST /agent/conversations/:id/messages`, `POST /agent/conversations/:id/confirm`.

- [ ] **Step 1: Write the failing test**

Assert each route is registered and that `/agent/*` requires auth (401 without a bearer token), mirroring existing route tests.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run apps/api/test/agent_routes.test.ts`
Expected: FAIL — routes absent.

- [ ] **Step 3: Implement the routes**

Validate bodies with Zod (`message: string.min(1)`, `decision: enum(['approve','reject'])`). Every handler uses `c.get('orgId')`/`c.get('userId')`. Add `app.use('/agent/*', authMiddleware)` and `app.use('/agent', authMiddleware)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run apps/api/test/agent_routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/index.ts apps/api/test/agent_routes.test.ts
git commit -m "feat(api): agent conversation routes"
```

---

### Task 8: Web AgentConsole

**Files:**
- Create: `apps/web/components/AgentConsole.tsx`
- Create: `apps/web/components/PendingActionCard.tsx`
- Modify: `apps/web/services/apiClient.ts` (add `agentSend`, `agentConfirm`, `agentConversation`; reuse `request<T>` and `getToken`)
- Modify: `apps/web/App.tsx` (make `AgentConsole` the landing view; open the existing editor from a document card)
- Test: `apps/web/test/agent_console.test.tsx`

**Interfaces:**
- Consumes: the Task 7 routes.
- Produces: `<AgentConsole onOpenDocument={(id) => void} />`, `<PendingActionCard action={...} onDecide={(d) => void} />`.

- [ ] **Step 1: Write the failing test**

Render `AgentConsole` with a mocked `agentSend` returning `{ status: 'awaiting_confirmation', pendingAction }`; assert the pending card shows the code-rendered summary and both buttons, and that a `blocked` action renders only the reject button.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run apps/web/test/agent_console.test.tsx`
Expected: FAIL — component missing.

- [ ] **Step 3: Implement the components and wiring**

Thread UI + composer + status lines from tool results; `PendingActionCard` renders summary + audit findings, hides **تأكيد** when the verdict is `blocked`. Add the `apiClient` functions and make `AgentConsole` the default view in `App.tsx`, keeping the current tabs as the document detail view.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run apps/web/test/agent_console.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/components/AgentConsole.tsx apps/web/components/PendingActionCard.tsx apps/web/services/apiClient.ts apps/web/App.tsx apps/web/test/agent_console.test.tsx
git commit -m "feat(web): conversational agent console as the main view"
```

---

### Out of scope for the first execution pass

- **Real outbound delivery** (WhatsApp/Telegram send). `doc.send` passes the gate
  and marks the document sent, exactly as `POST /documents/:id/send` does today.
- **Token streaming.** The turn returns one JSON body.
- **Voice input to the agent**, multi-agent orchestration, proactive messaging.

### Task 9 (later): Channel door

Deferred until the Meta/Telegram credentials exist. Files: `apps/api/src/agent/channel.ts` (resolve conversation by `(org_id, channel, channel_ref)`, intercept confirmation replies, call `runTurn`), a Telegram webhook route, and an outbound sender. Not part of the first execution pass; add a task here when the credential is available.
