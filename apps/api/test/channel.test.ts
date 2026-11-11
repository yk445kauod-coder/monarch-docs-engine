import { describe, expect, it, vi } from 'vitest';
import { DocumentSpecSchema, type DocumentSpec } from '@monarch/schema';
import { handleChannelTurn, parseDecision, formatReply } from '../src/agent/channel.js';
import type { AgentStore, PendingActionRow } from '../src/agent/service.js';
import type { AgentServices } from '../src/agent/tools.js';
import { parseTelegramUpdate, sendTelegramMessage } from '../src/telegram.js';

const spec: DocumentSpec = DocumentSpecSchema.parse({
  kind: 'quote',
  title: 'عرض سعر',
  currency: 'EGP',
  language: 'ar',
  client: { name: 'شركة الأمل' },
  items: [{ description: 'صيانة', qty: 2, uom: 'وحدة', unitPrice: 1000, total: 2000 }],
  taxRate: 14,
});

/** In-memory store, mirroring agent_service.test.ts: the turn logic is under test. */
function memoryStore(): AgentStore & { pending: PendingActionRow[]; inserted: PendingActionRow[] } {
  const messages: any[] = [];
  let seq = 0;
  const state: any = {
    pending: [] as PendingActionRow[],
    inserted: [] as PendingActionRow[],
    messages,
    channelRef: null as string | null,
    async getOrCreateConversation(_org: string, _user: string | null, channel: string, channelRef: string | null) {
      state.channelRef = channelRef;
      return { id: 'conv-1', org_id: 'org-1', created_by: null, channel, channel_ref: channelRef, title: null, status: 'active' };
    },
    async loadMessages() {
      return [...messages];
    },
    async appendMessage(_id: string, m: any) {
      messages.push(m);
    },
    async getOpenPending() {
      return state.pending.find((p: PendingActionRow) => p.status === 'pending') ?? null;
    },
    async getLastDecided() {
      const decided = state.pending.filter((p: PendingActionRow) => p.status !== 'pending');
      return decided[decided.length - 1] ?? null;
    },
    async insertPending(p: PendingActionRow) {
      const row = { ...p, id: `p${++seq}` };
      state.pending.push(row);
      state.inserted.push(row);
      return row;
    },
    async claimPending(id: string) {
      const row = state.pending.find((p: PendingActionRow) => p.id === id && p.status === 'pending');
      if (!row) return null;
      row.status = 'approved';
      return row;
    },
    async finishPending(id: string, status: 'approved' | 'rejected', result: unknown) {
      const row = state.pending.find((p: PendingActionRow) => p.id === id);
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
  return state as AgentStore & { pending: PendingActionRow[]; inserted: PendingActionRow[] };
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
    send: async () => ({ ok: true }),
    deleteDocument: async () => true,
    ...overrides,
  };
}

const env = {} as any;

describe('parseDecision', () => {
  it('reads an approval, in Arabic and English', () => {
    for (const word of ['نعم', 'تمام', 'تمام.', 'موافق', 'ok', 'OK', 'yes', '1']) {
      expect(parseDecision(word), word).toBe('approve');
    }
  });

  it('reads a rejection, in Arabic and English', () => {
    for (const word of ['لا', 'إلغاء', 'cancel', 'no', 'مرفوض']) {
      expect(parseDecision(word), word).toBe('reject');
    }
  });

  it('treats a sentence as new input, not a decision', () => {
    expect(parseDecision('نعم بس غيّر السعر')).toBeNull();
    expect(parseDecision('اعمل عرض سعر لشركة النيل')).toBeNull();
    expect(parseDecision('')).toBeNull();
  });
});

describe('formatReply', () => {
  it('appends the confirmation prompt for a pending action', () => {
    const text = formatReply({
      status: 'awaiting_confirmation',
      reply: 'جاهز للإرسال',
      messages: [],
      pendingAction: { summary: 'إرسال عرض QT-1' } as any,
    });
    expect(text).toContain('جاهز للإرسال');
    expect(text).toContain('نعم');
    expect(text).toContain('إرسال عرض QT-1');
  });

  it('lists the numbered options for a pending question', () => {
    const text = formatReply({
      status: 'awaiting_answer',
      reply: '',
      messages: [],
      question: { question: 'أي عميل؟', options: [{ label: 'الأمل' }, { label: 'النيل' }] } as any,
    });
    expect(text).toContain('أي عميل؟');
    expect(text).toContain('1. الأمل');
    expect(text).toContain('2. النيل');
  });
});

describe('channel turn', () => {
  it('creates a channel conversation keyed by the external thread', async () => {
    const store = memoryStore();
    const provider = { name: 'p', chat: vi.fn(async () => ({ text: 'أهلاً', toolCalls: [] })) };
    await handleChannelTurn(env, store, { orgId: 'org-1', channel: 'telegram', channelRef: '555', message: 'مرحبا' }, {
      provider: provider as any,
      store,
      services: fakeServices(),
    });
    expect(store.channelRef).toBe('555');
  });

  it('approves a pending action when the chat replies "نعم"', async () => {
    const store = memoryStore();
    let sends = 0;
    const services = fakeServices({
      send: async () => {
        sends += 1;
        return { ok: true };
      },
    });
    // Turn 1: propose a gated send → a pending action.
    await handleChannelTurn(env, store, { orgId: 'org-1', channel: 'telegram', channelRef: '555', message: 'ابعت العرض' }, {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: '', toolCalls: [{ id: 'c1', name: 'doc.send', args: { id: 'd1' } }] })) } as any,
      store,
      services,
    });
    expect(store.inserted[0]).toMatchObject({ tool: 'doc.send' });

    // Turn 2: a bare "نعم" confirms it instead of being treated as new input.
    const reply = await handleChannelTurn(env, store, { orgId: 'org-1', channel: 'telegram', channelRef: '555', message: 'نعم' }, {
      provider: { name: 'p', chat: vi.fn(async () => ({ text: 'تم', toolCalls: [] })) } as any,
      store,
      services,
    });
    expect(sends).toBe(1);
    expect(store.pending[0].status).toBe('approved');
    expect(reply).toContain('تم');
  });

  it('does not confirm when there is no pending action', async () => {
    const store = memoryStore();
    const chat = vi.fn(async () => ({ text: 'أي عميل تقصد؟', toolCalls: [] }));
    const reply = await handleChannelTurn(env, store, { orgId: 'org-1', channel: 'whatsapp', channelRef: '2010', message: 'نعم' }, {
      provider: { name: 'p', chat } as any,
      store,
      services: fakeServices(),
    });
    // "نعم" with nothing pending is an ordinary turn, so the model was asked.
    expect(chat).toHaveBeenCalled();
    expect(reply).toContain('أي عميل');
  });
});

describe('parseTelegramUpdate', () => {
  it('extracts a text message', () => {
    expect(parseTelegramUpdate({ update_id: 7, message: { chat: { id: 555 }, text: ' مرحبا ' } })).toEqual({
      updateId: 7,
      chatId: '555',
      text: 'مرحبا',
    });
  });

  it('ignores non-text and malformed updates', () => {
    expect(parseTelegramUpdate({ update_id: 7, message: { chat: { id: 555 }, sticker: {} } })).toBeNull();
    expect(parseTelegramUpdate({ update_id: 7 })).toBeNull();
    expect(parseTelegramUpdate(null)).toBeNull();
  });
});

describe('sendTelegramMessage', () => {
  it('posts to the Bot API with the token and chat', async () => {
    const calls: { url: string; body: any }[] = [];
    const fetchImpl = (async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200 } as any;
    }) as unknown as typeof fetch;
    await sendTelegramMessage('BOT', '555', 'أهلاً', fetchImpl);
    expect(calls[0].url).toBe('https://api.telegram.org/botBOT/sendMessage');
    expect(calls[0].body).toMatchObject({ chat_id: '555', text: 'أهلاً' });
  });

  it('throws on a non-ok response', async () => {
    const fetchImpl = (async () => ({ ok: false, status: 403 }) as any) as unknown as typeof fetch;
    await expect(sendTelegramMessage('BOT', '555', 'x', fetchImpl)).rejects.toThrow('403');
  });
});
