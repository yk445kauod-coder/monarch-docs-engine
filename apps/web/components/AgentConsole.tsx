import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PaperAirplaneIcon, SparklesIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import {
  agentOpenConversation,
  agentConversation,
  agentSend,
  agentConfirm,
  type AgentMessageRecord,
  type AgentPendingAction,
} from '../services/apiClient';
import { PendingActionCard, type PendingActionView } from './PendingActionCard';

export interface AgentClient {
  openConversation: () => Promise<{ conversation: { id: string } }>;
  conversation: (id: string) => Promise<{ messages: AgentMessageRecord[]; pendingAction: AgentPendingAction | null }>;
  send: (id: string, message: string) => Promise<{ status: string; reply: string; pendingAction?: AgentPendingAction }>;
  confirm: (id: string, decision: 'approve' | 'reject') => Promise<{ status: string; reply: string; pendingAction?: AgentPendingAction }>;
}

const defaultClient: AgentClient = {
  openConversation: () => agentOpenConversation(),
  conversation: (id) => agentConversation(id),
  send: (id, message) => agentSend(id, message),
  confirm: (id, decision) => agentConfirm(id, decision),
};

const toView = (action: AgentPendingAction): PendingActionView => ({
  id: action.id,
  tool: action.tool,
  summary: action.summary,
  findings: action.findings,
  status: action.status,
});

/**
 * The main view: a conversation with the AI employee.
 *
 * The console owns nothing about the document — it renders the transcript, the
 * composer, and, when the turn ended awaiting confirmation, the approval card.
 * The card's summary comes from the server, rendered in code.
 */
export function AgentConsole({
  onOpenDocument,
  client = defaultClient,
}: {
  onOpenDocument: (id: string) => void;
  client?: AgentClient;
}) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessageRecord[]>([]);
  const [pending, setPending] = useState<AgentPendingAction | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const appendLocal = useCallback((message: AgentMessageRecord) => {
    setMessages((prev) => [...prev, message]);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { conversation } = await client.openConversation();
        if (cancelled) return;
        setConversationId(conversation.id);
        const state = await client.conversation(conversation.id);
        if (cancelled) return;
        setMessages(state.messages);
        setPending(state.pendingAction);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'تعذر فتح المحادثة');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending]);

  const submit = async () => {
    const text = draft.trim();
    if (!text || !conversationId || busy) return;
    setDraft('');
    setError(null);
    setBusy(true);
    appendLocal({ role: 'user', content: text });
    try {
      const out = await client.send(conversationId, text);
      if (out.reply) appendLocal({ role: 'assistant', content: out.reply });
      setPending(out.pendingAction ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر الإرسال');
    } finally {
      setBusy(false);
    }
  };

  const decide = async (decision: 'approve' | 'reject') => {
    if (!conversationId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await client.confirm(conversationId, decision);
      if (out.reply) appendLocal({ role: 'assistant', content: out.reply });
      setPending(out.pendingAction ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر التنفيذ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#f8fafc]" dir="rtl">
      <header className="shrink-0 bg-slate-900 text-white px-6 py-5 flex items-center gap-3">
        <SparklesIcon className="h-8 w-8 text-indigo-400" />
        <div>
          <h1 className="text-2xl font-black tracking-tight">Monarch</h1>
          <p className="text-[11px] text-slate-300 font-bold">موظفك الذكي — قول اللي عايزه وهو يجهّز المستند</p>
        </div>
      </header>

      <div className="flex-grow overflow-y-auto custom-scroll p-6 space-y-4">
        {messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m, i) => (
            <div
              key={m.id ?? i}
              className={`max-w-[80%] rounded-3xl px-5 py-3 font-bold text-sm whitespace-pre-wrap ${
                m.role === 'user'
                  ? 'bg-indigo-600 text-white ms-auto'
                  : 'bg-white border border-slate-200 text-slate-800'
              }`}
            >
              {m.content}
            </div>
          ))}

        {pending && (
          <PendingActionCard
            action={toView(pending)}
            onDecide={decide}
            busy={busy}
          />
        )}

        {pending && pending.tool === 'doc.send' && pending.document_id && (
          <button
            type="button"
            onClick={() => onOpenDocument(pending.document_id as string)}
            className="flex items-center gap-2 text-xs font-black text-indigo-600 hover:text-indigo-800"
          >
            <ArrowDownTrayIcon className="h-4 w-4" /> افتح المستند
          </button>
        )}

        {error && <p className="text-xs font-black text-red-600">{error}</p>}
        <div ref={endRef} />
      </div>

      <div className="shrink-0 border-t border-slate-200 bg-white p-4 flex items-end gap-3">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          rows={2}
          placeholder="اكتب هدفك… مثلاً: اعمل عرض سعر لصيانة مكيفات لشركة النور"
          className="flex-grow resize-none rounded-2xl border border-slate-300 p-3 text-sm font-bold focus:border-indigo-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy || !draft.trim()}
          className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-2xl p-3 transition-all"
          aria-label="إرسال"
        >
          <PaperAirplaneIcon className="h-6 w-6" />
        </button>
      </div>
    </div>
  );
}

export default AgentConsole;
