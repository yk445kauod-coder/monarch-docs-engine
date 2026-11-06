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

/**
 * Gemini requires the opaque `thoughtSignature` it returned on a `functionCall`
 * to be echoed back on the next request. We capture it on the reply and replay
 * it, and this checks the two halves meet — a captured signature is sent, and an
 * absent one adds nothing.
 */
describe('geminiAgentProvider signature round trip', () => {
  it('captures the thoughtSignature and replays it on the next request', async () => {
    const { geminiAgentProvider } = await import('../src/agent_provider.js');
    const bodies: any[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ functionCall: { name: 'doc.list', args: {} }, thoughtSignature: 'sig-1' }] } },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'تم' }] } }] }), { status: 200 });
    });
    const provider = geminiAgentProvider({ apiKey: 'k', fetchImpl: fetchImpl as any });

    const first = await provider.chat([{ role: 'user', content: 'اعرض' }], tools as any);
    expect(first.toolCalls[0].signature).toBe('sig-1');

    await provider.chat(
      [
        { role: 'user', content: 'اعرض' },
        { role: 'assistant', content: '', toolCalls: first.toolCalls },
        { role: 'tool', toolCallId: first.toolCalls[0].id, toolName: 'doc.list', content: '[]' },
      ] as any,
      tools as any,
    );
    const replay = JSON.stringify(bodies[1]);
    expect(replay).toContain('thoughtSignature');
    expect(replay).toContain('sig-1');
  });

  it('omits thoughtSignature when the model did not send one', async () => {
    const { geminiAgentProvider } = await import('../src/agent_provider.js');
    const bodies: any[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200 });
    });
    const provider = geminiAgentProvider({ apiKey: 'k', fetchImpl: fetchImpl as any });
    await provider.chat(
      [{ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] }] as any,
      tools as any,
    );
    expect(JSON.stringify(bodies[0])).not.toContain('thoughtSignature');
  });
});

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
