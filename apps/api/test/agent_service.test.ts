import { describe, expect, it, vi } from 'vitest';
import { DocumentSpecSchema, type DocumentSpec } from '@monarch/schema';
import { runTurn, confirmAction, type AgentStore, type PendingActionRow } from '../src/agent/service.js';
import type { AgentServices } from '../src/agent/tools.js';

const spec: DocumentSpec = DocumentSpecSchema.parse({
  kind: 'quote',
  title: 'عرض سعر',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة الأمل' },
  items: [{ description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 1000, total: 2000 }],
  taxRate: 14,
});

/** In-memory store: the point under test is the turn logic, not Postgres. */
function memoryStore(): AgentStore & { pending: PendingActionRow[]; inserted: PendingActionRow[] } {
  const messages: any[] = [];
  let seq = 0;
  const state = {
    pending: [] as PendingActionRow[],
    inserted: [] as PendingActionRow[],
    messages,
    async getOrCreateConversation() {
      return { id: 'conv-1', org_id: 'org-1', created_by: 'u-1', channel: 'web' as const, channel_ref: null, title: null, status: 'active' };
    },
    async loadMessages() {
      return [...messages];
    },
    async appendMessage(_id: string, m: any) {
      messages.push(m);
    },
    async getOpenPending() {
      return state.pending.find((p) => p.status === 'pending') ?? null;
    },
    async getLastDecided() {
      const decided = state.pending.filter((p) => p.status === 'approved' || p.status === 'rejected');
      return decided[decided.length - 1] ?? null;
    },
    async insertPending(p: PendingActionRow) {
      const row = { ...p, id: `p${++seq}` };
      state.pending.push(row);
      state.inserted.push(row);
      return row;
    },
    async claimPending(id: string) {
      const row = state.pending.find((p) => p.id === id && p.status === 'pending');
      if (!row) return null;
      row.status = 'approved';
      return row;
    },
    async finishPending(id: string, status: 'approved' | 'rejected', result: unknown) {
      const row = state.pending.find((p) => p.id === id);
      if (row) {
        row.status = status;
        row.result = result;
      }
    },
    async acquireLock() {
      return true;
    },
    async releaseLock() {},
  };
  return state as any;
}

function fakeServices(overrides: Partial<AgentServices> = {}): AgentServices {
  return {
    getBrand: async () => ({ name: 'Monarch' } as any),
    searchPriceList: async () => [],
    findClient: async () => null,
    createClient: async () => ({ id: 'c-new' }),
    extract: async () => spec,
    audit: async () => ({ computed: {} as any, audit: { verdict: 'ok', findings: [] } as any }),
    createDocument: async () => ({ id: 'd1', serial: 'QT-1' }),
    getDocument: async () => ({ id: 'd1', spec, status: 'draft', serial: 'QT-1' }),
    updateDocument: async () => ({ id: 'd1' }),
    render: async () => new Uint8Array([1]),
    listDocuments: async () => [],
    send: async () => {
      return { ok: true };
    },
    deleteDocument: async () => true,
    ...overrides,
  };
}

const env = {} as any;

describe('agent turn service', () => {
  it('runs a safe tool and returns the agent reply', async () => {
    const provider = {
      name: 'p',
      chat: vi
        .fn()
        .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'doc.list', args: {} }] })
        .mockResolvedValueOnce({ text: 'لا توجد مستندات', toolCalls: [] }),
    };
    const store = memoryStore();
    const out = await runTurn(env, 'org-1', 'u-1', 'conv-1', 'اعرض المستندات', {
      provider: provider as any,
      store,
      services: fakeServices(),
    });
    expect(out.status).toBe('ok');
    expect(out.reply).toBe('لا توجد مستندات');
    expect(store.messages.some((m) => m.role === 'user')).toBe(true);
  });

  it('persists the turn and returns the pending action', async () => {
    const provider = {
      name: 'p',
      chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })),
    };
    const store = memoryStore();
    const out = await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت العرض', {
      provider: provider as any,
      store,
      services: fakeServices(),
    });
    expect(out.status).toBe('awaiting_confirmation');
    expect(store.inserted[0]).toMatchObject({ tool: 'doc.send' });
    expect(out.pendingAction?.summary).toContain('QT-1');
  });

  it('is idempotent: a second confirm returns the first outcome without re-sending', async () => {
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: 'تم الإرسال', toolCalls: [] })) };
    const store = memoryStore();
    let sends = 0;
    const services = fakeServices({
      send: async () => {
        sends += 1;
        return { ok: true };
      },
    });
    await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت', {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) } as any,
      store,
      services,
    });
    const first = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', { provider: provider as any, store, services });
    const second = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', { provider: provider as any, store, services });
    expect(second.reply).toBe(first.reply);
    expect(sends).toBe(1);
  });

  it('offers no approve path for a blocked document', async () => {
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: 'x', toolCalls: [] })) };
    const store = memoryStore();
    let sends = 0;
    const services = fakeServices({
      audit: async () => ({ computed: {} as any, audit: { verdict: 'blocked', findings: [{ code: 'TOTAL_MISMATCH', level: 'error', message: 'x' }] } as any }),
      send: async () => {
        sends += 1;
        return { ok: true };
      },
    });
    await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت', {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) } as any,
      store,
      services,
    });
    const out = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', { provider: provider as any, store, services });
    expect(out.status).toBe('error');
    expect(sends).toBe(0);
  });

  it('returns a managed error, not a throw, when every provider fails', async () => {
    const provider = { name: 'p', chat: vi.fn(async () => { throw new Error('groq 429'); }) };
    const store = memoryStore();
    const out = await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت', {
      provider: provider as any,
      store,
      services: fakeServices(),
    });
    expect(out.status).toBe('error');
    expect(out.reply).toBeTruthy();
  });

  it('refuses a turn while the conversation is locked, without calling the model', async () => {
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: 'x', toolCalls: [] })) };
    const store = memoryStore();
    store.acquireLock = async () => false;
    const out = await runTurn(env, 'org-1', 'u-1', 'conv-1', 'مرحبا', {
      provider: provider as any,
      store,
      services: fakeServices(),
    });
    expect(out.status).toBe('error');
    expect(provider.chat).not.toHaveBeenCalled();
  });

  it('refuses a confirm while the conversation is locked, without executing', async () => {
    const store = memoryStore();
    let sends = 0;
    const services = fakeServices({ send: async () => { sends += 1; return { ok: true }; } });
    await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت', {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) } as any,
      store,
      services,
    });
    store.acquireLock = async () => false;
    const out = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: 'x', toolCalls: [] })) } as any,
      store,
      services,
    });
    expect(out.status).toBe('error');
    expect(sends).toBe(0);
  });

  it('still reports the send as done when the closing reply fails', async () => {
    const store = memoryStore();
    let sends = 0;
    const services = fakeServices({ send: async () => { sends += 1; return { ok: true }; } });
    await runTurn(env, 'org-1', 'u-1', 'conv-1', 'ابعت', {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) } as any,
      store,
      services,
    });
    // The closing turn's provider is down; the action already ran, so the result
    // must still read as success — never as a failed send.
    const out = await confirmAction(env, 'org-1', 'u-1', 'conv-1', 'approve', {
      provider: { name: 'p', chat: vi.fn(async () => { throw new Error('groq 429'); }) } as any,
      store,
      services,
    });
    expect(sends).toBe(1);
    expect(out.status).toBe('ok');
    expect(out.reply).toBe('تم تنفيذ الإجراء.');
  });

  it('turns an unexpected store failure into a managed error, not a throw', async () => {
    const store = memoryStore();
    store.loadMessages = vi.fn(async () => { throw new Error('neon: connection reset'); });
    const out = await runTurn(env, 'org-1', 'u-1', 'conv-1', 'أهلا', {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: 'hi', toolCalls: [] })) } as any,
      store,
      services: fakeServices(),
    });
    expect(out.status).toBe('error');
    expect(out.reply).toBeTruthy();
  });
});
