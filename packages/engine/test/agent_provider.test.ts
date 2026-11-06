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

const tools = [
  { name: 'doc.list', description: 'List documents', parameters: { type: 'object', properties: {} } },
];

// Real call against Groq. Needs a key; skipped when absent.
describe.skipIf(!process.env.GROQ_API_KEY)('groqAgentProvider (live)', () => {
  it('returns a doc.list tool call for a listing request', async () => {
    const out = await groqAgentProvider({ apiKey: process.env.GROQ_API_KEY! }).chat(
      [{ role: 'user', content: 'اعرض آخر 3 مستندات' }],
      tools,
    );
    expect(out.toolCalls.some((c) => c.name === 'doc.list')).toBe(true);
  });

  it('rejects on a bad key rather than returning a half-parsed reply', async () => {
    await expect(
      groqAgentProvider({ apiKey: 'invalid' }).chat([{ role: 'user', content: 'hi' }], tools),
    ).rejects.toThrow();
  });
});
