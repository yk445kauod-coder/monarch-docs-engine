import { z } from 'zod';

/**
 * Agent conversation types.
 *
 * The agent loop is provider-agnostic: these shapes are what any provider
 * (Gemini, Groq, a text-protocol fallback) must produce and consume. Money and
 * audit verdicts never travel through here — the tools compute those in code.
 */

export const AgentToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  args: z.unknown(),
  /**
   * Opaque provider state that must be echoed back on the next request (Gemini
   * rejects a `functionCall` whose `thoughtSignature` is missing). We never read
   * it; we only carry it across the round trip.
   */
  signature: z.string().optional(),
});
export type AgentToolCall = z.infer<typeof AgentToolCallSchema>;

export const AgentMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().default(''),
  /** Present on an assistant message that requested tools. */
  toolCalls: z.array(AgentToolCallSchema).optional(),
  /** Present on a tool message: which call it answers. */
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
});
export type AgentMessage = z.infer<typeof AgentMessageSchema>;

export const AgentToolDefSchema = z.object({
  name: z.string(),
  description: z.string(),
  parameters: z.record(z.unknown()),
});
export type AgentToolDef = z.infer<typeof AgentToolDefSchema>;

export const AgentReplySchema = z.object({
  text: z.string().optional(),
  toolCalls: z.array(AgentToolCallSchema).default([]),
});
export type AgentReply = z.infer<typeof AgentReplySchema>;

export const PendingActionStatusSchema = z.enum(['pending', 'approved', 'rejected', 'expired']);
export type PendingActionStatus = z.infer<typeof PendingActionStatusSchema>;
