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
  status: 'ok' | 'awaiting_confirmation' | 'awaiting_answer';
  /** Messages appended this turn, in order. */
  messages: AgentMessage[];
  reply: string;
  pending?: GatedProposal;
  /** Present when the model paused to ask the user something. */
  question?: AgentQuestion;
}

const DEFAULT_MAX_STEPS = 8;
const DEFAULT_DEADLINE_MS = 45_000;
/** Appended when a turn is cut short, so a truncated turn is never silent. */
const STOPPED_EARLY_NOTE = ' (وقفت بدري عشان الدور طال؛ اكتبلي "كمّل" وأنا أكمل.)';
/**
 * Cap on a single tool result inlined into the transcript. A full price list or
 * document list can be large, and every later step replays the whole transcript
 * to the provider — an uncapped result multiplies the token bill per step.
 */
const MAX_TOOL_RESULT_CHARS = 12_000;

function serializeToolResult(outcome: ToolOutcome): string {
  const body = JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error });
  if (body.length <= MAX_TOOL_RESULT_CHARS) return body;
  return `${body.slice(0, MAX_TOOL_RESULT_CHARS)}…[truncated]`;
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
  const now = deps.now ?? Date.now;
  const started = now();
  const log = deps.onLog ?? (() => {});

  const appended: AgentMessage[] = [];
  const history = [...deps.history, { role: 'system' as const, content: deps.system }];
  let reply = '';

  for (let step = 0; step < maxSteps; step++) {
    if (now() - started > deadlineMs) {
      log('deadline');
      return stoppedEarly(appended, reply);
    }

    let assistant: AgentReply;
    try {
      assistant = await deps.provider.chat([...history, ...appended], deps.tools);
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
