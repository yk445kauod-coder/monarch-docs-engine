# Monarch Agent — design (2026-11-05)

A conversational AI employee that drives Monarch across turns: you give it a
goal in plain Arabic or English, it decides what to do, calls the app's own
capabilities, and stops for your "yes" before anything leaves the building.

## Intent and why

Today Monarch is a document console. The owner fills a form, optionally asks the
AI to fill it from a sentence, then renders and sends. The AI is a single-shot
field extractor: one model call, JSON back, no memory, no tools, no judgement.

The product promise — *brand-locked documents, audited before they go out* — is
kept by code, not by the model. The agent must inherit that: it may do anything
inside the app, but it can never bypass the audit gate or the brand lock, and it
can never send without the owner's explicit approval.

What changes: the **main screen becomes a conversation**. The document editor
becomes a secondary view you open when you want to inspect or hand-tweak what the
agent produced. The agent is not a helper bolted onto an editor; it is the thing
you talk to, and documents are what it hands you.

## Goals

1. One **agent core** — a turn-based reasoning loop with tools — that both front
   doors call. Web panel and messaging channels are wiring, not forks.
2. **Confirm-to-send** woven through the loop: a gated action pauses the turn and
   resumes on approval, from either a UI button or a chat reply.
3. The agent's tools **are** the existing pipeline (extract → calc → audit →
   render → store) and the MCP tool surface. No duplicated business logic.
4. Every tool call is **tenant-scoped by `orgId`** — structurally unable to touch
   another organisation.
5. Provider-agnostic: one `AgentProvider` interface, Gemini primary, Groq
   fallback, native tool calling where available.
6. The audit verdict stays **code-derived**. The agent may not wave its own
   document through.

## Non-goals

- Real-time streaming token-by-token into the chat (a later refinement).
- Background work between turns, scheduled jobs, or proactive messaging.
- Autonomous sending. Ever. There is no "auto-send" setting.
- Multi-agent orchestration, sub-agents, or agent-to-agent messaging.
- Voice input to the agent (the existing voice-note *extraction* stays as is).
- Replacing the editor. It stays, demoted to a detail view.

## Anti-goals

- The agent inventing numbers, tax, or totals. Money is computed in code.
- The agent sending, or claiming to have sent, without an approval row.
- A tool that can read or write across organisations.
- Silent degradation that looks like success (the bug fixed this session — a
  model's valid-but-differently-named output being discarded — must not recur at
  the agent layer; the loop logs every fallback and every tool error).

## Constraints

- **Runtime:** Cloudflare Workers. Each turn is one HTTP request; no long-lived
  process. A turn must finish inside the request budget (cap steps, cap wall
  clock, stream is optional).
- **State:** Neon Postgres, the only durable store. No Durable Objects (approach
  B was rejected).
- **Channels today are inbound-only.** `waLink` builds a `wa.me` deep link; there
  is no outbound WhatsApp send and no Telegram. Outbound messaging and a
  sender→org identity link are new work.
- **External credential:** WhatsApp outbound needs a Meta Cloud API account
  (phone-number id + token) that must be supplied. Telegram needs only a bot
  token. This is why the web door ships first.
- **LLM keys** are Worker secrets (`GEMINI_API_KEY`, `GROQ_API_KEY`), not in
  `.dev.vars`.
- **Money is decimal strings** end to end; the model never sees or returns money
  it computed.

## Approaches considered

**A — Turn-based loop, state in Postgres, MCP tools as the agent's tools.**
*(chosen)* One user message is one HTTP turn. The loop (model → tool calls →
results → model) runs inside the request; conversation messages, task memory,
and pending actions live in Postgres. A gated tool does not execute — it writes a
*pending action* row and ends the turn as `awaiting_confirmation`; the next
message (button or chat reply) resumes it. Both front doors call the same
`runTurn(orgId, conversationId, message)`.
Trade-off: no work between turns (fine — confirm-to-send is inherently
turn-based) and a many-step turn must fit the request budget (mitigated by step
and time caps). In return: survives deploys, one code path for both doors, and
it is testable exactly like the MCP layer already is — fake provider, fake
services, real loop.

**B — Durable Object per conversation.** A DO holds the loop and hibernates;
alarms resume it; streaming over WebSocket.
Trade-off: new infrastructure, conversation state outside Postgres (harder to
audit, harder to query for the owner), and reaching into a DO from a channel
webhook adds moving parts — for a feature that is turn-based anyway. Rejected.

**C — ReAct text loop (no native tool calling).** The model emits
`{thought, action, args}` JSON we parse.
Trade-off: fragile parsing and more tokens, and both Gemini and Groq already
support native tool calling. Rejected as the primary path, but its *discipline*
— an explicit step record — is kept inside the loop for observability.

**Why A:** it reuses the pipeline that is already safe, keeps all durable state
in one queryable store, gives both front doors a single entry point, and is
testable without a browser or a network.

## The design

### 1. The loop (one turn)

```
user message ──► load conversation + last N messages + org/brand/plan context
             ──► provider.chat(system, messages, tools)  ──► assistant message
                    │
                    ├─ plain text?  ──► persist, return {status:'ok', reply}
                    │
                    └─ tool calls?
                         ├─ safe tool   ──► execute (org-scoped) ──► tool result
                         │                 loop back to provider (≤ MAX_STEPS)
                         └─ gated tool  ──► write pending_action row
                                           persist assistant message
                                           return {status:'awaiting_confirmation', action}
```

- `MAX_STEPS` (default 8) and a wall-clock cap (default 45s) bound the turn. On
  hitting either, the turn ends `status:'ok'` with the agent's best reply plus a
  note that it stopped early — never a silent truncation.
- The system prompt carries: who the user is (org name, brand summary, plan and
  remaining quota), the tool catalogue, the rules (never invent numbers; always
  audit before send; send is gated), and the language to answer in.
- Every provider fallback and tool error is logged (same discipline as
  `chainProvider`).

### 2. Provider interface (provider-agnostic)

`packages/engine/src/agent_provider.ts`, mirroring `providers.ts`:

```ts
export interface AgentToolDef { name: string; description: string; parameters: object }
export interface AgentMessage { role: 'system'|'user'|'assistant'|'tool'; content: string;
                                toolCallId?: string; toolCalls?: AgentToolCall[] }
export interface AgentToolCall { id: string; name: string; args: unknown }
export interface AgentReply { text?: string; toolCalls: AgentToolCall[] }
export interface AgentProvider {
  readonly name: string;
  chat(messages: AgentMessage[], tools: AgentToolDef[]): Promise<AgentReply>;
}
```

- `geminiAgentProvider` — native function calling
  (`generationConfig` + `tools: [{functionDeclarations}]`).
- `groqAgentProvider` — OpenAI-compatible `tools` + `tool_calls`.
- `textProtocolAgentProvider` — fallback adapter for a model without tool
  calling: parse a `{"tool":"...","args":{...}}` JSON block. Keeps the "one
  interface, any model" promise.
- `chainAgentProvider([...], onFallback)` — first that answers wins; a provider
  that throws or returns unparseable output is skipped. Same shape as the
  existing `chainProvider`.

### 3. Tools

The agent's tools are the MCP tools plus the write actions, all org-scoped, all
routed through `services.ts`:

| Tool | Gated? | Backed by |
|------|--------|-----------|
| `brand.get` | no | `loadBrand` |
| `pricelist.search` | no | `auditContext` |
| `client.find` / `client.create` | no | `clients` table |
| `doc.extract` | no | `extractSpec` + `computeAndAudit` |
| `doc.create` | no | `insertDocument` |
| `doc.audit` | no | `computeAndAudit` |
| `doc.render` | no | `resolveDesign` + `renderOne` |
| `doc.list` / `doc.get` | no | `documents` table |
| `doc.update` | no | `PUT /documents/:id` rules (sent docs immutable) |
| `doc.send` | **yes** | `decideSend` + existing send route |
| `doc.delete` | **yes** | documents table |

Two rules the builder must not relax:

- **The pending-action `summary` is rendered in code from the validated `args`,
  never authored by the model.** The owner approves what they read; if the model
  wrote the summary it could describe a different recipient or document than the
  `args` it is approving. The summary is a pure function of `(tool, args)`.
- **Agent-created documents go through the same quota gate as the REST route**
  (`consumeDocument` / `documentsPerMonth`), and `doc.create` counts a document
  exactly as the create button does. Routing the tool straight through
  `insertDocument` would silently bypass the plan limit.

### 3a. What an approved action does

An approval executes the stored action, then **feeds the result back into the
model** (appending a `tool` message) so the agent can phrase the outcome, explain
a blocked or failed send, and continue — it does not return a canned reply. If
the action fails, the agent sees the error and can propose a fix; the turn still
ends `status:'ok'` with the agent's account of what happened.

For `doc.send`, execution **re-runs `decideSend` at that moment** (the document
may have changed since the proposal) and then does exactly what the existing
`POST /documents/:id/send` does: gate, status change, delivery record, and the
rendered file. Whether that includes a real outbound message is the open question
in *Parts the human decided* below.

### 3b. Concurrency and idempotency

- **At most one open pending action per conversation.** A second gated proposal
  while one is open is refused to the model (it must resolve the first). The
  card UI and the `GET` endpoint therefore always show a single action.
- **Turns are serialised per conversation** with a Postgres advisory lock taken
  on `conversation_id`, so two overlapping requests cannot interleave steps.
- **Approval is a conditional transition**: `update agent_pending_actions set
  status='approved' … where id=? and status='pending' returning *`. Zero rows
  means it was already decided — the handler returns the prior outcome instead of
  executing twice. A double-clicked **تأكيد** therefore cannot double-send.

A gated tool never executes inside the loop. Instead the loop writes a
`pending_action` row (tool name, validated args, a human-readable summary, the
target document) and ends the turn `awaiting_confirmation`. This is the
mechanism that makes confirm-to-send work identically for a button and a chat
reply.

### 4. Confirmation mechanism

A pending action is the unit of approval. It has states
`pending → approved | rejected | expired`, a summary the owner reads
("إرسال عرض السعر QT-2026-9557 إلى شركة النور عبر واتساب؟"), and the exact args.

- **Web door:** the chat renders the pending action as a card with **تأكيد** /
  **إلغاء**. Confirming calls `POST /agent/conversations/:id/confirm`; the server
  re-checks `decideSend` at execution time (the document may have changed since
  the proposal) and only then sends.
- **The card shows the audit findings, and confirming a `review` document sets
  `acknowledge=true`.** A `review` verdict is exactly the "needs a human eye"
  case; the owner sees the warnings (from `report.findings`) on the card and
  approving the card *is* the acknowledgement. This keeps the gate honest — the
  owner waved through specific, displayed warnings — rather than making review
  documents unsendable through the agent. A `blocked` document cannot be
  approved at all: the card renders the blocking findings and only **إلغاء**.
- **Chat door:** the owner replies "تمام" / "أرسل" / "لا" (or 👍 / 👎). The
  channel handler resolves the open pending action for that conversation and
  treats the reply as approve/reject. The confirmation wording and the accepted
  replies are defined once, in the core.
- **Expiry:** a pending action older than `PENDING_TTL` (default 24h) is expired
  and the agent says so if asked. It never auto-approves.
- The approval is always recorded: `pending_actions.decided_by`,
  `decided_at`, `decision`. There is no code path that sends without one.

### 5. Data model (migration `0009_agent.sql`)

```
agent_conversations
  id uuid pk · org_id uuid fk · created_by uuid fk users (nullable — channel
  conversations have no user)
  channel text check (web|whatsapp|telegram) · channel_ref text (external thread
  id; NULL for web)
  title text · status text check (active|archived)
  last_message_at timestamptz · created_at
  unique (org_id, channel, channel_ref)
  -- web has no channel_ref, and NULLs are distinct in a unique index, so web
  -- threads are deduped by a partial index instead:
  unique (org_id, created_by) where channel = 'web' and status = 'active'

agent_messages
  id uuid pk · conversation_id uuid fk · role text check (user|assistant|tool|system)
  content text
  -- An assistant turn may emit several tool calls; the transcript must replay
  -- to the provider exactly as it arrived, so calls and results are stored as
  -- provider-shaped JSON, not a single flattened tool_name/args/result.
  tool_calls jsonb (nullable) · tool_call_id text (nullable) · tool_name text (nullable)
  tool_result jsonb (nullable)
  pending_action_id uuid fk (nullable) · created_at
  index (conversation_id, created_at)
```

Replaying history to `provider.chat` rebuilds each assistant message with its
`tool_calls` array and each result as a `tool` message keyed by `tool_call_id`,
so a multi-call turn round-trips intact.

```
agent_pending_actions
  id uuid pk · conversation_id uuid fk · org_id uuid fk
  tool text · args jsonb · summary text · document_id uuid fk (nullable)
  status text check (pending|approved|rejected|expired)
  decided_by uuid fk users (nullable) · decided_at · result jsonb · created_at
  index (org_id, status)
  -- at most one open action per conversation (enforces §3b):
  unique (conversation_id) where status = 'pending'
```

All three carry `org_id` and every query filters on it — the same rule as every
other tenant table.

### 6. API surface

```
POST /agent/conversations                 create (or fetch) a web conversation
GET  /agent/conversations                 list (web)
GET  /agent/conversations/:id             messages + open pending action
POST /agent/conversations/:id/messages    send a user message → run one turn
POST /agent/conversations/:id/confirm     approve/reject a pending action
```

All authenticated and `orgId`-scoped. The turn endpoint returns
`{ status: 'ok'|'awaiting_confirmation'|'error', reply, messages, pendingAction }`
so the client renders the card without a second call.

Channel door reuses the same core from the webhook handler: an inbound message
resolves (or creates) the conversation by `(org_id, channel, channel_ref)`, then
`runTurn`. Confirmation replies are intercepted before the loop and mapped to
approve/reject.

### 7. Front end (the main screen becomes the assistant)

- New `AgentConsole` is the app's landing view: a message thread, the composer,
  and inline cards for pending actions and rendered documents.
- The existing editor/console (`App.tsx` tabs) moves behind the assistant as a
  "فتح المستند" detail view, reachable from a document card in the thread.
- The agent streams *status* lines ("أبحث في قائمة الأسعار…", "راجعت العرض…")
  as tool results land, even before token streaming exists.
- RTL Arabic first, matching the current UI.

### 8. Provider-agnostic and skills

- One `AgentProvider` interface, Gemini → Groq → text-protocol chain. A new
  vendor is a new file implementing one method.
- The skills system (`design_skills.ts`) is exposed to the agent as read-only
  context (`GET /skills` already exists), so the agent's *reasoning* about
  design uses the same craft guidance the deck planner does — but the agent does
  not replace the design director; `doc.render` still plans via `resolveDesign`.

## Parts the human decided

- Approach A (turn-based, Postgres state, MCP tools as agent tools).
- **Confirm-to-send**, not drafts-only and not autonomous.
- **Both front doors** from one core; the web door is built first because the
  WhatsApp door needs an external Meta credential.
- The main app is the **AI employee**, not a document editor.
- Audit gate and brand lock stay the spine; the agent drives them, never bypasses.

## Open questions — resolved

1. **A send approval passes the gate and marks the document sent; real outbound
   delivery arrives with the channel door.** The web door ships first, so
   `doc.send` = `decideSend` re-check + `status='sent'` + delivery record, exactly
   what the route does today. The outbound sender and the Meta credential are
   channel-door work (rollout step 4). When real delivery lands, the approval
   card's wording changes from "تسجيل الإرسال" to the actual channel — nothing in
   the loop changes.
2. **`0009` anticipates Telegram now.** Add `telegram` to the `channels.type`
   check and a `telegram_enabled` column to `plans` (default false), so the
   channel door needs wiring, not a schema change. WhatsApp gating keeps using
   the existing `whatsapp_enabled`.

## Left to the builder

- Exact system-prompt wording and tool descriptions (drive behaviour; expect
  iteration against real prompts).
- Whether the turn uses a streaming HTTP response or a single JSON body
  (single body is the baseline; streaming is a refinement).
- Concrete `MAX_STEPS`, `PENDING_TTL`, and timeouts (start at 8 / 24h / 45s).
- The pending-action card's exact copy and layout.
- Telegram vs WhatsApp first among the channels, and the Meta/Telegram account
  setup (the human supplies credentials).
- How much of `App.tsx` is refactored vs. kept as the detail view (aim: reuse
  the existing tabs unchanged, wrap them).
- Rate limiting and quota interaction (a turn consumes LLM tokens; whether that
  counts against `llmTokens` usage is the builder's call, default: count it).

## Rollout

1. Core loop + provider interface + tools + tests (no UI), proven with a fake
   provider and the real pipeline against the staging DB.
2. `agent_*` tables + REST surface + web `AgentConsole`.
3. Confirmation flow end to end (button), then chat-reply confirmation.
4. Channel door: Telegram first (bot token only), then WhatsApp when the Meta
   credential is available.
