/**
 * The agent turn service.
 *
 * One user message is one turn. This module owns the turn's state transitions:
 * it loads the transcript and any open pending action, runs the pure loop,
 * persists what the loop produced, and — for a gated tool — stores the pending
 * action instead of executing it. `confirmAction` is the other half: it
 * transitions a pending action and, only then, executes it.
 *
 * Confirmation is idempotent by construction: `decidePending` is a conditional
 * update from `pending`, so a double-clicked confirm finds zero rows the second
 * time and returns the stored outcome without sending again.
 */
import type { AgentMessage, AgentQuestion } from '@monarch/schema';
import { runAgentTurn, ProviderError, type GatedProposal } from '@monarch/engine';
import type { AgentProvider } from '@monarch/engine';
import type { Env } from '../db.js';
import { loadBrand } from '../services.js';
import { AGENT_TOOLS, EXTRA_TOOL_DEFS, LIST_TOOLS_TOOL, executeTool, isGated, summarizeAction, type AgentServices } from './tools.js';
import type { AgentStore } from './store.js';

export interface PendingActionRow {
  id: string;
  conversation_id: string;
  org_id: string;
  tool: string;
  args: unknown;
  summary: string;
  document_id: string | null;
  /** The tool call this action answers, so the closing turn can reply to it. */
  tool_call_id?: string | null;
  findings?: unknown;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  result?: unknown;
}

export interface TurnResponse {
  status: 'ok' | 'awaiting_confirmation' | 'awaiting_answer' | 'error';
  reply: string;
  messages: AgentMessage[];
  pendingAction?: PendingActionRow;
  /** Present when the agent paused to ask the owner a question. */
  question?: AgentQuestion;
}

export interface TurnDeps {
  provider: AgentProvider;
  store: AgentStore;
  services: AgentServices;
}

const HISTORY_LIMIT = 40;
const LOCK_SECONDS = 60;

function systemPrompt(orgName: string, brandName: string, language: string): string {
  return [
    `You are Monarch, the AI employee for ${orgName} (brand: ${brandName}).`,
    'You help the owner create, review and send business documents (quotes, invoices, slides, sheets).',
    'Rules:',
    '- Never invent prices, totals, tax or an audit verdict. Compute them only by calling the tools.',
    '- Always run doc.audit before proposing doc.send.',
    '- doc.send and doc.delete are gated: proposing one ends your turn and asks the owner to confirm. Never claim a document was sent before the owner approves.',
    '- Every document must carry the company brand; you never author the brand yourself.',
    '- If a required detail is missing or ambiguous (client, quantity, price, tax, dates), call ask_user with 2-4 concrete options instead of guessing.',
    '- Before assuming what the owner wants, ask. One short question beats a wrong document.',
    `Answer in ${language === 'en' ? 'English' : 'Arabic'}. Be concise.`,
  ].join('\n');
}

/** Run one turn of a conversation. */
export async function runTurn(
  env: Env,
  orgId: string,
  userId: string | null,
  conversationId: string,
  message: string,
  deps: TurnDeps,
): Promise<TurnResponse> {
  const { provider, store, services } = deps;
  const locked = await store.acquireLock(conversationId, LOCK_SECONDS);
  if (!locked) return { status: 'error', reply: 'المحادثة مشغولة، حاول تاني.', messages: [] };

  try {
    const history = await store.loadMessages(conversationId, HISTORY_LIMIT);
    const openPending = await store.getOpenPending(conversationId);

    await store.appendMessage(conversationId, { role: 'user', content: message });

    const brand = await services.getBrand(orgId).catch(() => null);
    let result;
    try {
      result = await runAgentTurn({
        provider,
        system: systemPrompt('الشركة', brand?.name ?? 'Monarch', 'ar'),
        tools: AGENT_TOOLS,
        extraTools: EXTRA_TOOL_DEFS,
        revealToolName: LIST_TOOLS_TOOL.name,
        history: [...history, { role: 'user', content: message }],
        isGated,
        summarize: (tool, args) => summarizeAction(tool, args, {}),
        execute: (tool, args) => executeTool(services, env, orgId, tool, args),
        existingPending: openPending
          ? ({ tool: openPending.tool, args: openPending.args, summary: openPending.summary } as GatedProposal)
          : null,
        onLog: (event, detail) => console.log('agent', event, detail ? JSON.stringify(detail) : ''),
      });
    } catch (error) {
      // Every provider failed. Answer with a managed error, not a 500: the
      // conversation stays usable and the owner can simply try again. A rate
      // limit is worth naming, because "wait a moment" is actionable and
      // "try again" on a still-hot key is not.
      console.log('agent:turn_failed', error instanceof Error ? error.message : error);
      const rateLimited = error instanceof ProviderError && error.status === 429;
      return {
        status: 'error',
        reply: rateLimited
          ? 'الخدمة مزنوقة شوية دلوقتي (حد الطلبات). استنى دقيقة وجرب تاني.'
          : 'مش قادر أرد دلوقتي، حاول تاني بعد شوية.',
        messages: [],
      };
    }

    // Persist the messages the loop appended (skip the user message, already stored).
    for (const m of result.messages) {
      await store.appendMessage(conversationId, m);
    }

    if (result.status === 'awaiting_confirmation' && result.pending) {
      const ctx = await summaryContext(services, orgId, result.pending);
      const summary = summarizeAction(result.pending.tool, result.pending.args, ctx);
      const findings = await findingsFor(services, orgId, result.pending);
      const row = await store.insertPending({
        id: '',
        conversation_id: conversationId,
        org_id: orgId,
        tool: result.pending.tool,
        args: result.pending.args,
        summary,
        document_id: result.pending.documentId ?? null,
        tool_call_id: result.pending.toolCallId ?? null,
        findings,
        status: 'pending',
      });
      return { status: 'awaiting_confirmation', reply: result.reply, messages: result.messages, pendingAction: row };
    }
    if (result.status === 'awaiting_answer' && result.question) {
      return { status: 'awaiting_answer', reply: result.reply, messages: result.messages, question: result.question };
    }

    return { status: 'ok', reply: result.reply, messages: result.messages };
  } catch (error) {
    // A failure outside the provider loop (a DB blip, a bad tool result) must
    // still read as a managed error, not a 500 — same discipline as runTurn.
    console.log('agent:turn_unexpected', error instanceof Error ? error.message : error);
    return { status: 'error', reply: 'مش قادر أرد دلوقتي، حاول تاني بعد شوية.', messages: [] };
  } finally {
    await store.releaseLock(conversationId);
  }
}

/** Resolve the names the approval card shows, from the document, in code. */
async function summaryContext(
  services: AgentServices,
  orgId: string,
  proposal: GatedProposal,
): Promise<{ documentSerial?: string; recipient?: string }> {
  const id = (proposal.args as { id?: string } | null)?.id;
  if (proposal.tool !== 'doc.send' || !id) return {};
  const doc = await services.getDocument(orgId, id);
  return { documentSerial: doc?.serial ?? undefined, recipient: (proposal.args as { to?: string } | null)?.to };
}

/** The audit findings for a send proposal, so the card can show what is waved through. */
async function findingsFor(services: AgentServices, orgId: string, proposal: GatedProposal): Promise<unknown> {
  if (proposal.tool !== 'doc.send') return undefined;
  const id = (proposal.args as { id?: string } | null)?.id;
  if (!id) return undefined;
  const doc = await services.getDocument(orgId, id);
  if (!doc) return undefined;
  const { audit } = await services.audit(orgId, doc.spec);
  return audit.findings;
}

/** Approve or reject the open pending action, then run the closing turn. */
export async function confirmAction(
  env: Env,
  orgId: string,
  userId: string | null,
  conversationId: string,
  decision: 'approve' | 'reject',
  deps: TurnDeps,
): Promise<TurnResponse> {
  const { provider, store, services } = deps;
  // Confirming runs a closing turn, so it takes the same per-conversation lock
  // as `runTurn`: a confirm cannot interleave with a message on the same thread.
  const locked = await store.acquireLock(conversationId, LOCK_SECONDS);
  if (!locked) return { status: 'error', reply: 'المحادثة مشغولة، حاول تاني.', messages: [] };
  try {
    return await decidePendingAction(env, orgId, userId, conversationId, decision, deps);
  } catch (error) {
    console.log('agent:confirm_unexpected', error instanceof Error ? error.message : error);
    return { status: 'error', reply: 'مش قادر أنفّذ الإجراء دلوقتي، حاول تاني بعد شوية.', messages: [] };
  } finally {
    await store.releaseLock(conversationId);
  }
}

async function decidePendingAction(
  env: Env,
  orgId: string,
  userId: string | null,
  conversationId: string,
  decision: 'approve' | 'reject',
  deps: TurnDeps,
): Promise<TurnResponse> {
  const { provider, store, services } = deps;
  const pending = await store.getOpenPending(conversationId);
  if (!pending) {
    // Already decided earlier: return the stored outcome rather than re-running.
    const decided = await store.getLastDecided(conversationId);
    if (decided) return { status: 'ok', reply: replyForResult(decided.result), messages: [], pendingAction: decided };
    return { status: 'error', reply: 'لا يوجد إجراء معلّق.', messages: [] };
  }

  if (decision === 'reject') {
    const claimed = await store.claimPending(pending.id, userId);
    if (!claimed) {
      const decided = await store.getLastDecided(conversationId);
      return { status: 'ok', reply: replyForResult(decided?.result), messages: [], pendingAction: decided ?? undefined };
    }
    await store.finishPending(pending.id, 'rejected', { rejected: true, reply: 'تم الإلغاء.' });
    await store.appendMessage(conversationId, { role: 'assistant', content: 'تم الإلغاء.', pendingActionId: pending.id });
    return { status: 'ok', reply: 'تم الإلغاء.', messages: [], pendingAction: { ...pending, status: 'rejected' } };
  }

  // Claim the action first (conditional transition). A second confirm finds no
  // open row and returns the stored outcome — it never executes twice.
  const claimed = await store.claimPending(pending.id, userId);
  if (!claimed) {
    const decided = await store.getLastDecided(conversationId);
    return { status: 'ok', reply: replyForResult(decided?.result), messages: [], pendingAction: decided ?? undefined };
  }

  // Execute; a failure flips the claim to rejected rather than approved.
  const outcome = await executeTool(services, env, orgId, pending.tool, pending.args);
  if (!outcome.ok) {
    await store.finishPending(pending.id, 'rejected', outcome);
    const reply = `تعذّر التنفيذ: ${outcome.error ?? 'خطأ'}.`;
    await store.appendMessage(conversationId, { role: 'assistant', content: reply });
    return { status: 'error', reply, messages: [] };
  }

  // Let the agent phrase the outcome. The action already ran, so a provider
  // failure here must not read as a failed send: fall back to a plain reply.
  //
  // The executed call is appended as a tool result *with its id*, because an
  // OpenAI-compatible provider pairs calls to results by `tool_call_id` and
  // rejects a tool message that has none.
  await store.appendMessage(conversationId, {
    role: 'tool',
    toolCallId: toolCallIdFor(pending),
    toolName: pending.tool,
    content: JSON.stringify(outcome.result ?? { ok: true }),
  });

  const history = await store.loadMessages(conversationId, HISTORY_LIMIT);
  let result;
  try {
    result = await runAgentTurn({
      provider,
      system: systemPrompt('الشركة', 'Monarch', 'ar'),
      tools: AGENT_TOOLS,
      extraTools: EXTRA_TOOL_DEFS,
      revealToolName: LIST_TOOLS_TOOL.name,
      history,
      isGated,
      summarize: (tool, args) => summarizeAction(tool, args, {}),
      execute: (tool, args) => executeTool(services, env, orgId, tool, args),
      onLog: () => {},
    });
  } catch (error) {
    console.log('agent:confirm_reply_failed', error instanceof Error ? error.message : error);
    const reply = replyForResult(outcome.result);
    await store.appendMessage(conversationId, { role: 'assistant', content: reply });
    await store.finishPending(pending.id, 'approved', { ok: true, reply });
    return { status: 'ok', reply, messages: [] };
  }
  for (const m of result.messages) await store.appendMessage(conversationId, m);

  // The closing turn can itself propose a gated action (for example, send the
  // duplicate it just made). Persist it, so the owner sees a card instead of a
  // reply that promises an action which silently went nowhere.
  if (result.status === 'awaiting_confirmation' && result.pending) {
    const ctx = await summaryContext(services, orgId, result.pending);
    const summary = summarizeAction(result.pending.tool, result.pending.args, ctx);
    const findings = await findingsFor(services, orgId, result.pending);
    const row = await store.insertPending({
      id: '',
      conversation_id: conversationId,
      org_id: orgId,
      tool: result.pending.tool,
      args: result.pending.args,
      summary,
      document_id: result.pending.documentId ?? null,
      tool_call_id: result.pending.toolCallId ?? null,
      findings,
      status: 'pending',
    });
    const reply = result.reply || 'تم التنفيذ.';
    await store.finishPending(pending.id, 'approved', { ok: true, reply });
    return { status: 'awaiting_confirmation', reply, messages: result.messages, pendingAction: row };
  }

  const reply = result.reply || 'تم التنفيذ.';
  await store.finishPending(pending.id, 'approved', { ok: true, reply });
  return { status: 'ok', reply, messages: result.messages };
}

/**
 * The id to answer a decided action's tool call with. The id is stored on the
 * pending action when the proposal is written; a legacy row without one still
 * needs a stable value, so fall back to the action's own id.
 */
function toolCallIdFor(pending: PendingActionRow): string {
  const stored = (pending as { tool_call_id?: string | null }).tool_call_id;
  return stored ?? `confirm_${pending.id}`;
}

function replyForResult(result: unknown): string {
  if (result && typeof result === 'object' && 'reply' in result) return String((result as { reply: unknown }).reply);
  return 'تم تنفيذ الإجراء.';
}

export type { AgentStore } from './store.js';
export { liveStore } from './store.js';
