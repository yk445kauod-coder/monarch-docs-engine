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
