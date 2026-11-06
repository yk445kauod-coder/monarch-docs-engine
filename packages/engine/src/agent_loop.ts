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
import type { AgentMessage, AgentReply, AgentToolDef } from '@monarch/schema';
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
  status: 'ok' | 'awaiting_confirmation';
  /** Messages appended this turn, in order. */
  messages: AgentMessage[];
  reply: string;
  pending?: GatedProposal;
}

const DEFAULT_MAX_STEPS = 8;
const DEFAULT_DEADLINE_MS = 45_000;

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
      return { status: 'ok', messages: appended, reply };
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
        return {
          status: 'awaiting_confirmation',
          messages: appended,
          reply,
          pending: {
            tool: call.name,
            args: call.args,
            summary,
            documentId: (call.args as { id?: string } | null)?.id,
          },
        };
      }

      const outcome = await deps.execute(call.name, call.args);
      log('tool_executed', { tool: call.name, ok: outcome.ok });
      appended.push({
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        content: JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error }),
      });
    }
  }

  log('max_steps');
  if (!reply) reply = '';
  return { status: 'ok', messages: appended, reply };
}
