/**
 * Agent providers.
 *
 * The agent loop only knows `AgentProvider`: given a transcript and a tool
 * catalogue, return text and/or tool calls. Each implementation here speaks one
 * vendor's tool-calling API; the text-protocol adapter keeps the promise that a
 * model without native tool calling still works. A provider that throws or
 * returns something unparseable is skipped by the chain, never half-used.
 */
import type { AgentMessage, AgentReply, AgentToolCall, AgentToolDef } from '@monarch/schema';
import { postJson, ProviderError, retryDelayFrom, type WorkersAiBinding } from './providers.js';

export interface AgentProvider {
  readonly name: string;
  chat(messages: AgentMessage[], tools: AgentToolDef[]): Promise<AgentReply>;
}

export interface AgentProviderOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_GROQ_AGENT_MODEL = 'openai/gpt-oss-120b';
export const DEFAULT_GEMINI_AGENT_MODEL = 'gemini-flash-lite-latest';
/** Cheapest tool-capable Workers AI text model, used when the binding is present. */
export const DEFAULT_WORKERS_AI_AGENT_MODEL = '@cf/qwen/qwen3-30b-a3b-fp8';

let callSeq = 0;
const nextCallId = (): string => `call_${Date.now().toString(36)}_${++callSeq}`;

/**
 * Fallback adapter for a model with no native tool calling: it is told to emit
 * a `{"tool": "...", "args": {...}}` block, which we parse out of its prose.
 */
export function parseTextProtocol(text: string): AgentReply {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const obj = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof obj.tool === 'string') {
        return {
          text: text.slice(0, start).trim() || undefined,
          toolCalls: [{ id: nextCallId(), name: obj.tool, args: obj.args ?? {} }],
        };
      }
    } catch {
      // Not a tool block — fall through and treat the whole thing as text.
    }
  }
  return { text, toolCalls: [] };
}

function toGeminiContents(messages: AgentMessage[]) {
  const contents: Record<string, unknown>[] = [];
  // Gemini requires a `thoughtSignature` on every replayed functionCall, and a
  // call turn must follow a user turn or a function response. History can carry
  // calls without a signature — messages written before signatures were stored,
  // or produced by the Groq fallback (which returns none). Replaying one makes
  // Gemini reject the whole request with 400, which would send every later turn
  // to the rate-limited fallback. So an unsigned call is dropped, together with
  // its response, keeping the transcript valid at the cost of that one exchange.
  let callQueue: boolean[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;

    // A tool result is only ever a function response — never a text part too.
    // It must follow its call, so it is kept only when the preceding assistant
    // turn queued a matching *signed* call. An orphan result (the transcript was
    // windowed mid-exchange) or one whose call was dropped is skipped, or Gemini
    // rejects the whole request.
    if (m.role === 'tool') {
      if (callQueue.shift() !== true) continue;
      const turn = { role: 'user', parts: [{ functionResponse: { name: m.toolName ?? '', response: { result: m.content } } }] };
      const last = contents[contents.length - 1];
      if (last && last.role === 'user') (last.parts as unknown[]).push(...turn.parts);
      else contents.push(turn);
      continue;
    }

    const parts: Record<string, unknown>[] = [];
    if (m.content) parts.push({ text: m.content });
    if (m.role === 'assistant') {
      callQueue = [];
      for (const call of m.toolCalls ?? []) {
        const signed = typeof call.signature === 'string' && call.signature.length > 0;
        callQueue.push(signed);
        if (signed) {
          parts.push({ functionCall: { name: call.name, args: call.args ?? {} }, thoughtSignature: call.signature });
        }
      }
    }
    if (parts.length === 0) continue;
    const role = m.role === 'assistant' ? 'model' : 'user';
    // Merge into the previous turn when the role repeats. Dropping an unsigned
    // call can leave two model turns back to back (its text, then the next
    // call), and Gemini rejects a functionCall that does not follow a user turn
    // or a function response. Merging keeps the call inside one model turn that
    // does follow a user turn.
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      (last.parts as unknown[]).push(...parts);
    } else {
      contents.push({ role, parts });
    }
  }
  return contents;
}

/** Google Gemini, using native function calling. */
export function geminiAgentProvider(options: AgentProviderOptions): AgentProvider {
  const model = options.model ?? DEFAULT_GEMINI_AGENT_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'gemini',
    async chat(messages, tools) {
      const system = messages.find((m) => m.role === 'system')?.content;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${options.apiKey}`;
      const res = await postJson(
        doFetch,
        url,
        {
          contents: toGeminiContents(messages),
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          ...(tools.length
            ? {
                tools: [
                  {
                    functionDeclarations: tools.map((t) => ({
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters,
                    })),
                  },
                ],
              }
            : {}),
        },
        {},
        options.timeoutMs ?? 30_000,
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new ProviderError('gemini', res.status, body, retryDelayFrom(res, body));
      }
      const json = (await res.json()) as {
        candidates?: { content?: { parts?: Record<string, any>[] } }[];
      };
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      const text = parts.map((p) => p.text).filter((t): t is string => typeof t === 'string').join('').trim();
      const toolCalls: AgentToolCall[] = parts
        .filter((p) => p.functionCall?.name)
        .map((p) => ({
          id: nextCallId(),
          name: p.functionCall.name as string,
          args: p.functionCall.args ?? {},
          ...(typeof p.thoughtSignature === 'string' ? { signature: p.thoughtSignature } : {}),
        }));
      return { text: text || undefined, toolCalls };
    },
  };
}

/**
 * Map the agent transcript to the Workers AI message shape.
 *
 * Workers AI pairs a tool result to its call by `name`, not by an id, and its
 * models ignore a replayed assistant `tool_calls` message (a malformed one is
 * rejected outright). So a tool result is sent on its own as
 * `{role:'tool', name, content}`, and the assistant's call turn is dropped —
 * the same shape Cloudflare's own tool-calling demo uses.
 */
export function toWorkersAiMessages(
  messages: AgentMessage[],
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', name: m.toolName ?? '', content: m.content });
    } else if (m.role === 'assistant' && m.toolCalls?.length && !m.content) {
      continue; // call turn with no prose: the result alone carries the exchange
    } else if (m.role === 'system' || m.role === 'user' || m.role === 'assistant') {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

/** Normalize a Workers AI tool call, whether legacy `{name,args}` or OpenAI-style. */
function workersAiToolCall(raw: Record<string, any>): AgentToolCall | null {
  const fn = raw.function ?? raw;
  const name = typeof fn.name === 'string' ? fn.name : undefined;
  if (!name) return null;
  let args: unknown = fn.arguments ?? raw.arguments ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  return { id: typeof raw.id === 'string' ? raw.id : nextCallId(), name, args };
}

/**
 * Cloudflare Workers AI, using the `AI` binding's native function calling.
 *
 * The binding needs no API key and bills the account's free daily neuron
 * allowance, which is what makes a zero-cost deployment possible.
 */
export function workersAiAgentProvider(options: {
  ai: WorkersAiBinding;
  model?: string;
  timeoutMs?: number;
}): AgentProvider {
  const model = options.model ?? DEFAULT_WORKERS_AI_AGENT_MODEL;
  return {
    name: 'workers-ai',
    async chat(messages, tools) {
      const timeoutMs = options.timeoutMs ?? 30_000;
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new ProviderError('workers-ai', 504, 'timed out')), timeoutMs),
      );
      const out = (await Promise.race([
        options.ai.run(model, {
          messages: toWorkersAiMessages(messages),
          ...(tools.length
            ? { tools: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }
            : {}),
        }),
        timeout,
      ])) as {
        response?: unknown;
        tool_calls?: Record<string, any>[];
        choices?: { message?: { content?: unknown; tool_calls?: Record<string, any>[] } }[];
      };
      const choiceMessage = out.choices?.[0]?.message;
      const text =
        (typeof out.response === 'string' && out.response) ||
        (typeof choiceMessage?.content === 'string' && choiceMessage.content) ||
        '';
      const rawCalls = out.tool_calls ?? choiceMessage?.tool_calls ?? [];
      const toolCalls = rawCalls
        .map(workersAiToolCall)
        .filter((c): c is AgentToolCall => c !== null);
      return { text: text.trim() || undefined, toolCalls };
    },
  };
}

/** Groq, using the OpenAI-compatible tools API. */
export function groqAgentProvider(options: AgentProviderOptions): AgentProvider {
  const model = options.model ?? DEFAULT_GROQ_AGENT_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'groq',
    async chat(messages, tools) {
      const res = await postJson(
        doFetch,
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model,
          temperature: 0,
          messages: messages.map((m) =>
            m.role === 'tool'
              ? { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
              : m.role === 'assistant' && m.toolCalls
                ? {
                    role: 'assistant',
                    content: m.content || null,
                    tool_calls: m.toolCalls.map((c) => ({
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
                    })),
                  }
                : { role: m.role, content: m.content },
          ),
          ...(tools.length
            ? {
                tools: tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
              }
            : {}),
        },
        { Authorization: `Bearer ${options.apiKey}` },
        options.timeoutMs ?? 20_000,
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new ProviderError('groq', res.status, body, retryDelayFrom(res, body));
      }
      const json = (await res.json()) as {
        choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
      };
      const message = json.choices?.[0]?.message;
      const toolCalls: AgentToolCall[] = (message?.tool_calls ?? []).map((c) => {
        let args: unknown = {};
        try {
          args = c.function.arguments ? JSON.parse(c.function.arguments) : {};
        } catch (cause) {
          throw new Error(`groq returned unparseable tool arguments for ${c.function.name}`, { cause });
        }
        return { id: c.id, name: c.function.name, args };
      });
      return { text: message?.content?.trim() || undefined, toolCalls };
    },
  };
}

/**
 * Text-protocol adapter: instructs the model to emit a tool block in prose and
 * parses it. Slower and more fragile than native calling, but portable to any
 * model, which is the point of the interface.
 */
export function textProtocolAgentProvider(options: AgentProviderOptions): AgentProvider {
  const model = options.model ?? DEFAULT_GROQ_AGENT_MODEL;
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: 'text-protocol',
    async chat(messages, tools) {
      const toolList = tools
        .map((t) => `- ${t.name}: ${t.description} (args: ${JSON.stringify(t.parameters)})`)
        .join('\n');
      const instruction =
        `To call a tool, reply with a single JSON object: {"tool":"<name>","args":{...}}. ` +
        `Otherwise reply in plain text.\nAvailable tools:\n${toolList}`;
      const res = await postJson(
        doFetch,
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model,
          temperature: 0,
          messages: [
            { role: 'system', content: instruction },
            ...messages.map((m) => ({ role: m.role === 'tool' ? 'user' : m.role, content: m.content })),
          ],
        },
        { Authorization: `Bearer ${options.apiKey}` },
        options.timeoutMs ?? 20_000,
      );
      if (!res.ok) throw new Error(`text-protocol ${res.status}`);
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return parseTextProtocol(json.choices?.[0]?.message?.content ?? '');
    },
  };
}

/**
 * Try each provider in order and return the first reply. A provider that throws
 * or returns an unparseable reply is skipped, so one vendor's bad day degrades
 * to the next provider instead of failing the turn.
 */
export interface ChainOptions {
  /** Total wall-clock budget for waiting out transient provider errors. */
  retryBudgetMs?: number;
  /** Upper bound on a single wait, so one long `Retry-After` cannot eat it all. */
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const DEFAULT_RETRY_BUDGET_MS = 30_000;
const DEFAULT_MAX_WAIT_MS = 30_000;
/** Used when a transient error gives no delay; grows linearly per attempt. */
const DEFAULT_BACKOFF_MS = 1_500;

/**
 * Try each provider in order. A provider that fails permanently is skipped at
 * once. A provider that fails *transiently* (429/503) is retried after the
 * delay the vendor asked for — the whole point is that the same provider will
 * usually succeed a few seconds later, and a free-tier key spends its life near
 * the rate limit. The shared budget bounds how long a turn may wait, so a
 * stubbornly rate-limited provider cannot hang the request.
 */
export function chainAgentProvider(
  providers: AgentProvider[],
  onFallback?: (name: string, error: unknown) => void,
  options: ChainOptions = {},
): AgentProvider {
  if (providers.length === 0) throw new Error('chainAgentProvider needs at least one provider');
  const budgetMs = options.retryBudgetMs ?? DEFAULT_RETRY_BUDGET_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  return {
    name: providers.map((p) => p.name).join('->'),
    async chat(messages, tools) {
      const deadline = now() + budgetMs;
      let lastError: unknown;
      let attempt = 0;
      for (const provider of providers) {
        for (;;) {
          attempt += 1;
          try {
            return await provider.chat(messages, tools);
          } catch (error) {
            lastError = error;
            const retryable = error instanceof ProviderError && error.retryable;
            const suggested = error instanceof ProviderError ? error.retryAfterMs : undefined;
            const wait = Math.min(suggested ?? DEFAULT_BACKOFF_MS * attempt, maxWaitMs);
            if (!retryable || now() + wait > deadline) {
              console.warn(`agent: ${provider.name} failed`, String(error));
              onFallback?.(provider.name, error);
              break;
            }
            console.warn(`agent: ${provider.name} transient, retrying in ${wait}ms`, String(error));
            await sleep(wait);
          }
        }
      }
      throw lastError ?? new Error('all agent providers failed');
    },
  };
}

/** The providers this deployment can use, in preference order. */
export function defaultAgentProviders(env: {
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  GEMINI_MODEL?: string;
  GROQ_MODEL?: string;
  WORKERS_AI_MODEL?: string;
  AI?: WorkersAiBinding;
}): AgentProvider[] {
  const providers: AgentProvider[] = [];
  // Workers AI first when bound: no key, and it bills the free neuron allowance,
  // so it is the zero-cost primary. A configured key is then the fallback.
  if (env.AI) {
    providers.push(
      workersAiAgentProvider({ ai: env.AI, model: env.WORKERS_AI_MODEL ?? DEFAULT_WORKERS_AI_AGENT_MODEL }),
    );
  }
  if (env.GEMINI_API_KEY) {
    providers.push(
      geminiAgentProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL ?? DEFAULT_GEMINI_AGENT_MODEL }),
    );
  }
  if (env.GROQ_API_KEY) {
    providers.push(groqAgentProvider({ apiKey: env.GROQ_API_KEY, model: env.GROQ_MODEL }));
  }
  return providers;
}
