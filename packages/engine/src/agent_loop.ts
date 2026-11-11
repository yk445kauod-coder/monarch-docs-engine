/**
 * The agent turn loop.
 *
 * Pure: it knows nothing about HTTP, Postgres, or which vendor answered. It is
 * given a provider, a tool catalogue, an `execute` for safe tools, and an
 * `isGated` predicate. It calls the provider until it stops asking for tools.
 *
 * A gated tool is never executed here. The loop turns it into a pending
 * proposal and returns `awaiting_confirmation`, which is what makes
 * confirm-to-send work: the turn ends, a human approves on a later turn, and
 * the caller resumes. The loop holds no state between calls.
 */
import type { AgentMessage, AgentReply, AgentToolCall, AgentToolDef, AgentQuestion } from '@monarch/schema';
import { ASK_USER_TOOL, AgentQuestionSchema } from '@monarch/schema';
import type { AgentProvider } from './agent_provider.js';

export interface ToolOutcome {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface GatedProposal {
  tool: string;
  args: unknown;
  summary: string;
  documentId?: string;
  /** The provider's call id, so the closing turn can answer it by id. */
  toolCallId?: string;
}

export interface AgentTurnDeps {
  provider: AgentProvider;
  system: string;
  tools: AgentToolDef[];
  /** Held-back tool definitions, revealed once `revealToolName` runs. */
  extraTools?: AgentToolDef[];
  /** The meta-tool that reveals `extraTools` (e.g. `list_tools`). */
  revealToolName?: string;
  history: AgentMessage[];
  isGated: (tool: string) => boolean;
  execute: (tool: string, args: unknown) => Promise<ToolOutcome>;
  summarize: (tool: string, args: unknown) => string;
  existingPending?: GatedProposal | null;
  maxSteps?: number;
  deadlineMs?: number;
  /** Override the per-request character budget (mainly for tests). */
  requestCharBudget?: number;
  now?: () => number;
  onLog?: (event: string, detail?: unknown) => void;
}

export interface AgentTurnResult {
  status: 'ok' | 'awaiting_confirmation' | 'awaiting_answer';
  /** Messages appended this turn, in order. */
  messages: AgentMessage[];
  reply: string;
  pending?: GatedProposal;
  /** Present when the model paused to ask the user something. */
  question?: AgentQuestion;
}

const DEFAULT_MAX_STEPS = 8;
/**
 * Wall-clock bound for one turn. Generous, because a free-tier provider spends
 * time waiting out rate limits between steps; still under Cloudflare's 100s
 * proxy limit so a long turn returns a real answer rather than a 524.
 */
const DEFAULT_DEADLINE_MS = 90_000;
/** Appended when a turn is cut short, so a truncated turn is never silent. */
const STOPPED_EARLY_NOTE = ' (وقفت بدري عشان الدور طال؛ اكتبلي "كمّل" وأنا أكمل.)';
/**
 * Cap on a single tool result inlined into the transcript. Every later step
 * replays the whole transcript, so one oversized result (a full client or price
 * list) is billed again on each step and can push a turn past a free-tier
 * per-minute limit on its own. Results the model needs to reason over are small
 * (a quote spec, a handful of matches); anything longer is truncated with a
 * marker, and the model can re-query more narrowly.
 */
const MAX_TOOL_RESULT_CHARS = 3_000;
/**
 * Approximate character budget for one provider request. The whole transcript
 * (history + system + tools + everything appended this turn) is replayed on
 * every step, so on a free-tier tokens-per-minute limit a long transcript is
 * rejected outright — the model never sees it. Keeping the request under a
 * budget the free tiers accept is what makes the agent usable at zero cost.
 * A rough 4 chars/token is used; the budget is deliberately conservative.
 */
const REQUEST_CHAR_BUDGET = 11_000;

function serializeToolResult(outcome: ToolOutcome): string {
  const value = outcome.ok ? outcome.result : { error: outcome.error };
  const body = JSON.stringify(value);
  if (body.length <= MAX_TOOL_RESULT_CHARS) return body;
  // A list is the common oversized result. Keep whole items rather than cutting
  // the JSON mid-object, so the model still reads valid JSON and knows how many
  // rows it did not see.
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    for (const item of value) {
      if (JSON.stringify([...kept, item]).length > MAX_TOOL_RESULT_CHARS) break;
      kept.push(item);
    }
    if (kept.length > 0) {
      return JSON.stringify({ items: kept, truncated: true, omitted: value.length - kept.length });
    }
  }
  return `${body.slice(0, MAX_TOOL_RESULT_CHARS)}…[truncated]`;
}

/**
 * Trim the transcript from the oldest end until the request fits the budget,
 * then return it with the system line pinned to the front. Old tool results are
 * shrunk first (they carry the most bulk and the least value once superseded),
 * then whole old turns are dropped. The system line and the newest messages are
 * always kept: the system line carries the rules, and the newest messages carry
 * the question the model is answering.
 */
function fitToBudget(
  history: AgentMessage[],
  system: string,
  tools: AgentToolDef[],
  appended: AgentMessage[],
  requestCharBudget: number,
): AgentMessage[] {
  const toolChars = tools.reduce(
    (n, t) => n + t.name.length + t.description.length + JSON.stringify(t.parameters ?? {}).length,
    0,
  );
  const overhead = system.length + toolChars + 200;
  const budget = requestCharBudget - overhead;

  const size = (m: AgentMessage): number => m.content.length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0);

  let kept = [...history, ...appended];
  let total = kept.reduce((n, m) => n + size(m), 0);
  if (total > budget) {
    // Pass 1: shrink old tool results, oldest first, to a short stub.
    for (let i = 0; i < kept.length && total > budget; i++) {
      const m = kept[i];
      if (!m || m.role !== 'tool' || m.content.length <= 400) continue;
      const stubbed = `${m.content.slice(0, 200)}…[ملخص: النتيجة الطويلة اتقصّرت]`;
      total -= m.content.length - stubbed.length;
      kept[i] = { ...m, content: stubbed };
    }
  }
  if (total > budget) {
    // Pass 2: drop the oldest messages, but never the tail.
    const keepTail = Math.min(kept.length, 6);
    let cut = 0;
    while (cut < kept.length - keepTail && total > budget) {
      total -= size(kept[cut]!);
      cut += 1;
    }
    // The slice must begin on a user turn. Gemini rejects a transcript that
    // starts on a function-call turn ("function call turn comes immediately
    // after a user turn or a function response"), and OpenAI-compatible
    // providers reject an orphan tool result. Step forward to the first user
    // message; if the remaining tail holds no user turn, start at the last one.
    while (cut < kept.length && kept[cut]?.role !== 'user') cut += 1;
    if (cut >= kept.length) {
      let lastUser = kept.length - 1;
      while (lastUser > 0 && kept[lastUser]?.role !== 'user') lastUser -= 1;
      cut = lastUser;
    }
    kept = cut > 0 ? kept.slice(cut) : kept;
  }

  return [{ role: 'system', content: system }, ...kept];
}


/**
 * Answer any tool call left unanswered when a turn ends early.
 *
 * The loop pushes the assistant message with *all* its tool calls and then
 * returns on the first gated call or `ask_user`. The remaining calls in that
 * same message have no result, and a provider that pairs calls to results by id
 * (the OpenAI-compatible ones do) rejects the next request. Every call must be
 * answered before the turn ends.
 */
function closeDanglingCalls(appended: AgentMessage[], calls: AgentToolCall[] | undefined): void {
  if (!calls) return;
  const answered = new Set(appended.filter((m) => m.role === 'tool').map((m) => m.toolCallId));
  for (const call of calls) {
    if (answered.has(call.id)) continue;
    appended.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: call.name,
      content: JSON.stringify({ deferred: true, note: 'Resolved on a later turn.' }),
    });
  }
}

export async function runAgentTurn(deps: AgentTurnDeps): Promise<AgentTurnResult> {
  const maxSteps = deps.maxSteps ?? DEFAULT_MAX_STEPS;
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const budget = deps.requestCharBudget ?? REQUEST_CHAR_BUDGET;
  const now = deps.now ?? Date.now;
  const started = now();
  const log = deps.onLog ?? (() => {});

  const appended: AgentMessage[] = [];
  const history = [...deps.history];
  // The catalogue starts lean; `list_tools` swaps in the full set so the model
  // can call the held-back tools. Growing the catalogue costs tokens on later
  // steps, but only a turn that actually needed the extra tools pays it.
  let tools = deps.tools;
  let reply = '';

  for (let step = 0; step < maxSteps; step++) {
    if (now() - started > deadlineMs) {
      log('deadline');
      return stoppedEarly(appended, reply);
    }

    let assistant: AgentReply;
    try {
      assistant = await deps.provider.chat(fitToBudget(history, deps.system, tools, appended, budget), tools);
    } catch (error) {
      log('provider_error', error);
      throw error;
    }

    if (assistant.toolCalls.length === 0) {
      reply = assistant.text ?? '';
      appended.push({ role: 'assistant', content: reply });
      return { status: 'ok', messages: appended, reply };
    }

    appended.push({ role: 'assistant', content: assistant.text ?? '', toolCalls: assistant.toolCalls });
    if (assistant.text) reply = assistant.text;

    for (const call of assistant.toolCalls) {
      if (call.name === ASK_USER_TOOL) {
        const parsed = AgentQuestionSchema.safeParse(call.args);
        if (!parsed.success) {
          appended.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: 'Invalid question: provide { question: string, options?: { label }[] }.',
          });
          continue;
        }
        log('asked_user', { options: parsed.data.options.length });
        closeDanglingCalls(appended, assistant.toolCalls);
        return {
          status: 'awaiting_answer',
          messages: appended,
          reply,
          question: parsed.data,
        };
      }

      if (deps.isGated(call.name)) {
        if (deps.existingPending) {
          log('gated_refused', call.name);
          appended.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: 'There is already an action awaiting the user\'s confirmation. Ask the user to confirm or cancel it before proposing another.',
          });
          continue;
        }
        const summary = deps.summarize(call.name, call.args);
        log('gated_proposed', { tool: call.name });
        closeDanglingCalls(appended, assistant.toolCalls);
        return {
          status: 'awaiting_confirmation',
          messages: appended,
          reply,
          pending: {
            tool: call.name,
            args: call.args,
            summary,
            documentId: (call.args as { id?: string } | null)?.id,
            toolCallId: call.id,
          },
        };
      }

      const outcome = await deps.execute(call.name, call.args);
      log('tool_executed', { tool: call.name, ok: outcome.ok });
      appended.push({
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        content: serializeToolResult(outcome),
      });
      // `list_tools` revealed the rest; offer them from the next step on, so the
      // model can act on what it just learned without another round trip.
      if (deps.revealToolName && call.name === deps.revealToolName && deps.extraTools?.length) {
        tools = [...deps.tools, ...deps.extraTools];
        log('tools_revealed', { count: deps.extraTools.length });
      }
    }
  }

  log('max_steps');
  return stoppedEarly(appended, reply);
}

/**
 * Ends a turn that hit its step or time bound. The spec forbids a silent
 * truncation, so the last thing the model said is kept and a short note is
 * appended — to the reply and to the transcript — telling the owner it stopped.
 */
function stoppedEarly(appended: AgentMessage[], reply: string): AgentTurnResult {
  const note = reply.trim() ? reply + STOPPED_EARLY_NOTE : STOPPED_EARLY_NOTE.trim();
  appended.push({ role: 'assistant', content: note });
  return { status: 'ok', messages: appended, reply: note };
}
