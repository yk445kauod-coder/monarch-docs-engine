import { describe, expect, it, vi } from 'vitest';
import {
  chainAgentProvider,
  parseTextProtocol,
  groqAgentProvider,
  workersAiAgentProvider,
  toWorkersAiMessages,
} from '../src/agent_provider.js';
import { ProviderError, retryDelayFrom } from '../src/providers.js';

describe('toWorkersAiMessages', () => {
  it('sends a tool result on its own, keyed by name, and drops the call turn', () => {
    const out = toWorkersAiMessages([
      { role: 'user', content: 'اعرض' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'client.find', args: { q: 'x' } }] },
      { role: 'tool', toolCallId: 'c1', toolName: 'client.find', content: '{"items":[]}' },
    ]);
    expect(out).toEqual([
      { role: 'user', content: 'اعرض' },
      { role: 'tool', name: 'client.find', content: '{"items":[]}' },
    ]);
  });

  it('keeps an assistant turn that has prose alongside its calls', () => {
    const out = toWorkersAiMessages([
      { role: 'assistant', content: 'محتاج اسم العميل', toolCalls: [{ id: 'c1', name: 'ask_user', args: {} }] },
    ]);
    expect(out).toEqual([{ role: 'assistant', content: 'محتاج اسم العميل' }]);
  });
});

describe('workersAiAgentProvider', () => {
  const tools = [{ name: 'client.find', description: 'find', parameters: { type: 'object' } }];

  it('reads legacy {name, arguments} tool calls', async () => {
    const ai = { run: vi.fn(async () => ({ tool_calls: [{ name: 'client.find', arguments: { q: 'دلتا' } }] })) };
    const reply = await workersAiAgentProvider({ ai }).chat([{ role: 'user', content: 'ابحث' }], tools);
    expect(reply.toolCalls).toHaveLength(1);
    expect(reply.toolCalls[0]).toMatchObject({ name: 'client.find', args: { q: 'دلتا' } });
    expect(reply.toolCalls[0]!.id).toBeTruthy();
  });

  it('reads OpenAI-style choices[].message.tool_calls with JSON-string arguments', async () => {
    const ai = {
      run: vi.fn(async () => ({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ id: 'call_1', function: { name: 'client.find', arguments: '{"q":"x"}' } }],
            },
          },
        ],
      })),
    };
    const reply = await workersAiAgentProvider({ ai }).chat([{ role: 'user', content: 'ابحث' }], tools);
    expect(reply.toolCalls[0]).toMatchObject({ id: 'call_1', name: 'client.find', args: { q: 'x' } });
  });

  it('returns plain text when the model answers without a call', async () => {
    const ai = { run: vi.fn(async () => ({ response: 'أهلاً بك' })) };
    const reply = await workersAiAgentProvider({ ai }).chat([{ role: 'user', content: 'hi' }], []);
    expect(reply).toEqual({ text: 'أهلاً بك', toolCalls: [] });
  });

  it('passes the tool catalogue and mapped messages to the binding', async () => {
    const run = vi.fn(async () => ({ response: 'ok' }));
    await workersAiAgentProvider({ ai: { run }, model: '@cf/test/model' }).chat(
      [{ role: 'user', content: 'hi' }],
      tools,
    );
    expect(run).toHaveBeenCalledWith(
      '@cf/test/model',
      expect.objectContaining({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [expect.objectContaining({ name: 'client.find' })],
      }),
    );
  });
});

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

  it('retries the same provider after a transient error instead of giving up', async () => {
    const flaky = {
      name: 'flaky',
      chat: vi
        .fn()
        .mockRejectedValueOnce(new ProviderError('flaky', 429, 'rate limited', 0))
        .mockResolvedValueOnce({ text: 'after retry', toolCalls: [] }),
    };
    const sleep = vi.fn(async () => {});
    const out = await chainAgentProvider([flaky], undefined, { sleep }).chat([], []);
    expect(out.text).toBe('after retry');
    expect(flaky.chat).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalled();
  });

  it('waits the delay the vendor suggested', async () => {
    const flaky = {
      name: 'flaky',
      chat: vi
        .fn()
        .mockRejectedValueOnce(new ProviderError('flaky', 429, 'try again in 3s', 3000))
        .mockResolvedValueOnce({ text: 'ok', toolCalls: [] }),
    };
    const sleep = vi.fn(async () => {});
    await chainAgentProvider([flaky], undefined, { sleep, maxWaitMs: 5000 }).chat([], []);
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it('does not retry a permanent error', async () => {
    const bad = { name: 'bad', chat: vi.fn(async () => { throw new ProviderError('bad', 400, 'bad request'); }) };
    const sleep = vi.fn(async () => {});
    await expect(chainAgentProvider([bad], undefined, { sleep }).chat([], [])).rejects.toThrow();
    expect(bad.chat).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('stops retrying once the retry budget is spent', async () => {
    const always = { name: 'always', chat: vi.fn(async () => { throw new ProviderError('always', 429, 'busy', 6000); }) };
    const sleep = vi.fn(async () => {});
    let clock = 0;
    const now = () => clock;
    // Each sleep advances the clock past the budget, so a second retry is refused.
    sleep.mockImplementation(async () => { clock += 10_000; });
    await expect(
      chainAgentProvider([always], undefined, { sleep, now, retryBudgetMs: 15_000 }).chat([], []),
    ).rejects.toThrow();
    expect(always.chat).toHaveBeenCalledTimes(2);
  });

  it('reads a retry delay out of a vendor message when no header is present', () => {
    const res = new Response('', { status: 429 });
    expect(retryDelayFrom(res, 'Please try again in 26.0925s.')).toBeCloseTo(26_092.5, 0);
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

  it('drops an orphan tool result left by a mid-exchange history window', async () => {
    const { geminiAgentProvider } = await import('../src/agent_provider.js');
    const bodies: any[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200 });
    });
    const provider = geminiAgentProvider({ apiKey: 'k', fetchImpl: fetchImpl as any });
    // The window opened on a tool result whose call is outside it, then a fresh
    // user turn. The orphan must not be sent as a function response.
    await provider.chat(
      [
        { role: 'tool', toolCallId: 'gone', toolName: 'client.create', content: '{"id":"x"}' },
        { role: 'user', content: 'كمّل' },
      ] as any,
      tools as any,
    );
    const body = JSON.stringify(bodies[0]);
    expect(body).not.toContain('functionResponse');
    expect(body).toContain('كمّل');
  });

  it('drops an unsigned function call so Gemini does not reject the request', async () => {
    const { geminiAgentProvider } = await import('../src/agent_provider.js');
    const bodies: any[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200 });
    });
    const provider = geminiAgentProvider({ apiKey: 'k', fetchImpl: fetchImpl as any });
    // History produced before signatures were stored (or by the Groq fallback):
    // an unsigned call and its response. Gemini 400s on the replay, so both must
    // be dropped rather than sent.
    await provider.chat(
      [
        { role: 'user', content: 'اعرض' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] },
        { role: 'tool', toolCallId: 'c1', toolName: 'doc.list', content: '[]' },
        { role: 'user', content: 'وكمّل' },
      ] as any,
      tools as any,
    );
    const body = bodies[0];
    expect(JSON.stringify(body)).not.toContain('thoughtSignature');
    expect(JSON.stringify(body)).not.toContain('functionCall');
    expect(JSON.stringify(body)).not.toContain('functionResponse');
    // The user turns around it survive, so the model still has context.
    const texts = JSON.stringify(body);
    expect(texts).toContain('اعرض');
    expect(texts).toContain('وكمّل');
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
