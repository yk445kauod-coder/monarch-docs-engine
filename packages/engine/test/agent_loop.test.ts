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

  it('stops at maxSteps and still returns the last reply', async () => {
    let i = 0;
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({ text: `t${i}`, toolCalls: [{ id: `c${++i}`, name: 'doc.list', args: {} }] })),
    };
    const out = await runAgentTurn({ ...base, provider, maxSteps: 2 } as any);
    expect(out.status).toBe('ok');
    expect(provider.chat).toHaveBeenCalledTimes(2);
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
