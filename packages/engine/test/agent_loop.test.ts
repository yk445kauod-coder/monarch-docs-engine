import { describe, expect, it, vi } from 'vitest';
import { runAgentTurn } from '../src/agent_loop.js';

const defs = [
  { name: 'doc.list', description: '', parameters: {} },
  { name: 'doc.send', description: '', parameters: {} },
];
const base = {
  system: 's',
  tools: defs,
  history: [],
  isGated: (t: string) => t === 'doc.send',
  summarize: (t: string) => `summary:${t}`,
  execute: vi.fn(async () => ({ ok: true, result: 1 })),
};

describe('runAgentTurn', () => {
  it('executes a safe tool and loops back to the model', async () => {
    const provider = {
      name: 'p',
      chat: vi
        .fn()
        .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] })
        .mockResolvedValueOnce({ text: 'وجدت 3 مستندات', toolCalls: [] }),
    };
    const out = await runAgentTurn({ ...base, provider } as any);
    expect(out.status).toBe('ok');
    expect(out.reply).toBe('وجدت 3 مستندات');
    expect(base.execute).toHaveBeenCalledWith('doc.list', {});
    expect(out.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
  });

  it('reveals the held-back tools after the reveal tool runs', async () => {
    const seen: string[][] = [];
    let calls = 0;
    const provider = {
      name: 'p',
      chat: vi.fn(async (_m: unknown, tools: { name: string }[]) => {
        seen.push(tools.map((t) => t.name));
        calls += 1;
        // Step 1: ask for the list. Step 2: answer (having been offered the rest).
        return calls === 1
          ? { text: '', toolCalls: [{ id: 'c1', name: 'list_tools', args: {} }] }
          : { text: 'تم', toolCalls: [] };
      }),
    };
    await runAgentTurn({
      ...base,
      provider,
      tools: [{ name: 'list_tools', description: '', parameters: {} }],
      extraTools: [{ name: 'doc.render', description: '', parameters: {} }],
      revealToolName: 'list_tools',
    } as any);
    expect(seen[0]).toEqual(['list_tools']);
    // After the reveal, the next request carries both the core set and the extras.
    expect(seen[1]).toContain('doc.render');
    expect(seen[1]).toContain('list_tools');
  });

  it('turns a gated tool into a pending action and stops', async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })),
    };
    const out = await runAgentTurn({ ...base, provider, execute } as any);
    expect(out.status).toBe('awaiting_confirmation');
    expect(out.pending).toMatchObject({ tool: 'doc.send', summary: 'summary:doc.send' });
    expect(execute).not.toHaveBeenCalledWith('doc.send', expect.anything());
  });

  it('carries the provider call id into the proposal', async () => {
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'call_abc', name: 'doc.send', args: { id: 'd1' } }] })),
    };
    const out = await runAgentTurn({ ...base, provider } as any);
    expect(out.pending?.toolCallId).toBe('call_abc');
  });

  it('answers every tool call in a message that also proposes a gated action', async () => {
    // A provider that pairs calls to results by id rejects an unanswered call.
    const execute = vi.fn(async () => ({ ok: true, result: { done: true } }));
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({
        text: '',
        toolCalls: [
          { id: 'safe_1', name: 'doc.list', args: {} },
          { id: 'gate_1', name: 'doc.send', args: { id: 'd1' } },
        ],
      })),
    };
    const out = await runAgentTurn({ ...base, provider, execute } as any);
    expect(out.status).toBe('awaiting_confirmation');
    const toolIds = out.messages.filter((m) => m.role === 'tool').map((m) => m.toolCallId);
    expect(toolIds).toContain('safe_1');
    expect(toolIds).toContain('gate_1');
  });

  it('answers every tool call when the model asks a question mid-message', async () => {
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({
        text: '',
        toolCalls: [
          { id: 'safe_1', name: 'doc.list', args: {} },
          { id: 'q_1', name: 'ask_user', args: { question: 'العميل مين؟' } },
        ],
      })),
    };
    const out = await runAgentTurn({ ...base, provider } as any);
    expect(out.status).toBe('awaiting_answer');
    const toolIds = out.messages.filter((m) => m.role === 'tool').map((m) => m.toolCallId);
    expect(toolIds).toContain('safe_1');
    expect(toolIds).toContain('q_1');
  });

  it('truncates an oversized tool result before it re-enters the transcript', async () => {
    const execute = vi.fn(async () => ({ ok: true, result: { blob: 'x'.repeat(50_000) } }));
    const provider = {
      name: 'p',
      chat: vi
        .fn()
        .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] })
        .mockResolvedValueOnce({ text: 'تم', toolCalls: [] }),
    };
    const out = await runAgentTurn({ ...base, provider, execute } as any);
    const toolMessage = out.messages.find((m) => m.role === 'tool');
    expect(toolMessage!.content.length).toBeLessThan(4_000);
    expect(toolMessage!.content).toContain('truncated');
  });

  it('truncates an oversized list as valid JSON with whole items', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `d${i}`, serial: `QT-2026-${i}` }));
    const execute = vi.fn(async () => ({ ok: true, result: rows }));
    const provider = {
      name: 'p',
      chat: vi
        .fn()
        .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] })
        .mockResolvedValueOnce({ text: 'تم', toolCalls: [] }),
    };
    const out = await runAgentTurn({ ...base, provider, execute } as any);
    const content = out.messages.find((m) => m.role === 'tool')!.content;
    expect(content.length).toBeLessThan(4_000);
    const parsed = JSON.parse(content) as { items: unknown[]; truncated: boolean; omitted: number };
    // Valid JSON, whole items only, and the model can tell how many it missed.
    expect(parsed.truncated).toBe(true);
    expect(parsed.items.length + parsed.omitted).toBe(rows.length);
    expect(parsed.items.length).toBeGreaterThan(0);
  });

  it('honours a custom request budget', async () => {
    const sizes: number[] = [];
    let calls = 0;
    const provider = {
      name: 'p',
      chat: vi.fn(async (messages: { role: string; content: string; toolCalls?: unknown }[]) => {
        // The budget bounds the transcript; the system line is accounted for
        // separately as fixed overhead.
        sizes.push(messages.filter((m) => m.role !== 'system').reduce((n, m) => n + m.content.length, 0));
        calls += 1;
        return calls < 6
          ? { text: 'x'.repeat(800), toolCalls: [{ id: `c${calls}`, name: 'doc.list', args: {} }] }
          : { text: 'تم', toolCalls: [] };
      }),
    };
    await runAgentTurn({ ...base, provider, maxSteps: 8, requestCharBudget: 6_000 } as any);
    expect(sizes.length).toBeGreaterThan(1);
    for (const s of sizes) expect(s).toBeLessThan(6_000);
  });

  it('keeps every request within the character budget across steps', async () => {
    // Each tool result is large; the whole transcript is replayed every step.
    const execute = vi.fn(async () => ({ ok: true, result: { blob: 'x'.repeat(11_000) } }));
    const sizes: number[] = [];
    let calls = 0;
    const provider = {
      name: 'p',
      chat: vi.fn(async (messages: { content: string; toolCalls?: unknown }[]) => {
        sizes.push(messages.reduce((n, m) => n + m.content.length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0), 0));
        calls += 1;
        return calls < 6
          ? { text: '', toolCalls: [{ id: `c${calls}`, name: 'doc.list', args: {} }] }
          : { text: 'تم', toolCalls: [] };
      }),
    };
    await runAgentTurn({ ...base, provider, execute, maxSteps: 8 } as any);
    expect(sizes.length).toBeGreaterThan(2);
    // The tools catalogue and system line are counted separately; allow a small
    // margin over the transcript budget for them.
    for (const s of sizes) expect(s).toBeLessThan(20_000);
  });

  it('never starts a request on an orphan tool result', async () => {
    const execute = vi.fn(async () => ({ ok: true, result: { blob: 'x'.repeat(11_000) } }));
    const firstRoles: string[] = [];
    let calls = 0;
    const provider = {
      name: 'p',
      chat: vi.fn(async (messages: { role: string }[]) => {
        firstRoles.push(messages.find((m) => m.role !== 'system')?.role ?? 'none');
        calls += 1;
        return calls < 6
          ? { text: '', toolCalls: [{ id: `c${calls}`, name: 'doc.list', args: {} }] }
          : { text: 'تم', toolCalls: [] };
      }),
    };
    await runAgentTurn({ ...base, history: [{ role: 'user', content: 'اعرض آخر المستندات' }], provider, execute, maxSteps: 8 } as any);
    // Gemini also rejects a transcript that starts on a function-call turn, so
    // the first non-system message must always be a user turn (never a tool
    // result or a bare function call).
    expect(firstRoles.every((r) => r === 'user')).toBe(true);
  });

  it('refuses a second gated proposal while one is open', async () => {
    const provider = {
      name: 'p',
      chat: vi
        .fn()
        .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: {} }] })
        .mockResolvedValueOnce({ text: 'لديك إجراء معلّق', toolCalls: [] }),
    };
    const out = await runAgentTurn({
      ...base,
      provider,
      existingPending: { tool: 'doc.send', args: {}, summary: 's' },
    } as any);
    expect(out.status).toBe('ok');
    expect(out.pending).toBeUndefined();
  });

  it('pauses the turn and surfaces a question when the model calls ask_user', async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({
        text: 'محتاج أعرف حاجة',
        toolCalls: [
          {
            id: 'c1',
            name: 'ask_user',
            args: { question: 'العميل مين؟', options: [{ label: 'شركة النور' }, { label: 'عميل جديد' }] },
          },
        ],
      })),
    };
    const out = await runAgentTurn({ ...base, provider, execute } as any);
    expect(out.status).toBe('awaiting_answer');
    expect(out.question).toMatchObject({ question: 'العميل مين؟' });
    expect(out.question?.options).toHaveLength(2);
    // ask_user is not a tool the app runs; it is a control signal.
    expect(execute).not.toHaveBeenCalledWith('ask_user', expect.anything());
  });

  it('rejects a malformed ask_user call and lets the model continue', async () => {
    const provider = {
      name: 'p',
      chat: vi
        .fn()
        .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'ask_user', args: {} }] })
        .mockResolvedValueOnce({ text: 'تمام', toolCalls: [] }),
    };
    const out = await runAgentTurn({ ...base, provider } as any);
    expect(out.status).toBe('ok');
    expect(out.messages.some((m) => m.role === 'tool' && /Invalid question/.test(m.content))).toBe(true);
  });

  it('stops at maxSteps and still returns the last reply', async () => {
    let i = 0;
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({ text: `t${i}`, toolCalls: [{ id: `c${++i}`, name: 'doc.list', args: {} }] })),
    };
    const out = await runAgentTurn({ ...base, provider, maxSteps: 2 } as any);
    expect(out.status).toBe('ok');
    expect(provider.chat).toHaveBeenCalledTimes(2);
    // The turn never truncates silently: the reply and the transcript both carry
    // a note that it stopped early.
    expect(out.reply).toContain('t1');
    expect(out.reply).toMatch(/توقفت|وقفت|الحد/);
    expect(out.messages.at(-1)).toMatchObject({ role: 'assistant' });
    expect(out.messages.at(-1)?.content).toMatch(/توقفت|وقفت|الحد/);
  });

  it('notes the early stop when the wall-clock deadline is hit', async () => {
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({ text: 'x', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] })),
    };
    // A clock that jumps past the deadline on the second read.
    let ticks = 0;
    const now = () => (ticks++ === 0 ? 0 : 100_000);
    const out = await runAgentTurn({ ...base, provider, now } as any);
    expect(out.status).toBe('ok');
    expect(out.reply).toBeTruthy();
    expect(out.reply).toMatch(/توقفت|وقفت|الحد/);
  });
});

/**
 * The real seam: a live model answering a listing request must call `doc.list`,
 * the loop must run it, and the model must then produce a final reply. This is
 * what proves the transcript the loop builds is one the provider accepts.
 */
describe.skipIf(!process.env.GROQ_API_KEY)('runAgentTurn (live Groq)', () => {
  it('calls doc.list, executes it, and replies', async () => {
    const { groqAgentProvider } = await import('../src/agent_provider.js');
    const provider = groqAgentProvider({ apiKey: process.env.GROQ_API_KEY as string });
    const execute = vi.fn(async () => ({
      ok: true,
      result: [{ id: 'd1', kind: 'quote', serial: 'QT-1', status: 'draft' }],
    }));
    const out = await runAgentTurn({
      provider,
      system: 'You are Monarch. When asked to list documents, call doc.list.',
      tools: [
        {
          name: 'doc.list',
          description: 'List recent documents.',
          parameters: { type: 'object', properties: { limit: { type: 'number' } } },
        },
      ],
      history: [{ role: 'user', content: 'اعرض آخر المستندات' }],
      isGated: () => false,
      summarize: () => '',
      execute,
    });
    expect(out.status).toBe('ok');
    expect(execute).toHaveBeenCalledWith('doc.list', expect.anything());
    expect(out.messages.some((m) => m.role === 'tool')).toBe(true);
  }, 30_000);
});
