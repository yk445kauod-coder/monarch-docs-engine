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
import { postJson } from './providers.js';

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
export const DEFAULT_GEMINI_AGENT_MODEL = 'gemini-flash-latest';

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
  for (const m of messages) {
    if (m.role === 'system') continue;
    const parts: Record<string, unknown>[] = [];
    if (m.content) parts.push({ text: m.content });
    if (m.toolCalls) {
      for (const call of m.toolCalls) {
        parts.push({
          functionCall: { name: call.name, args: call.args ?? {} },
          ...(call.signature ? { thoughtSignature: call.signature } : {}),
        });
      }
    }
    if (m.role === 'tool') {
      parts.push({ functionResponse: { name: m.toolName ?? '', response: { result: m.content } } });
    }
    if (parts.length === 0) continue;
    contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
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
      if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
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
      if (!res.ok) throw new Error(`groq ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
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
export function chainAgentProvider(
  providers: AgentProvider[],
  onFallback?: (name: string, error: unknown) => void,
): AgentProvider {
  if (providers.length === 0) throw new Error('chainAgentProvider needs at least one provider');
  return {
    name: providers.map((p) => p.name).join('->'),
    async chat(messages, tools) {
      let lastError: unknown;
      for (const provider of providers) {
        try {
          return await provider.chat(messages, tools);
        } catch (error) {
          lastError = error;
          console.warn(`agent: ${provider.name} failed`, String(error));
          onFallback?.(provider.name, error);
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
}): AgentProvider[] {
  const providers: AgentProvider[] = [];
  if (env.GEMINI_API_KEY) providers.push(geminiAgentProvider({ apiKey: env.GEMINI_API_KEY }));
  if (env.GROQ_API_KEY) providers.push(groqAgentProvider({ apiKey: env.GROQ_API_KEY }));
  return providers;
}
