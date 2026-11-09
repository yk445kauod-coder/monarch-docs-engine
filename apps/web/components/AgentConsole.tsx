import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SparklesIcon, ArrowDownTrayIcon, ArrowUpIcon } from '@heroicons/react/24/outline';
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
    <div className="flex flex-col h-full bg-paper font-sans text-ink" dir="rtl">
      <header className="shrink-0 border-b border-[#DCD4C2] bg-paper-rail/70 backdrop-blur px-5 py-3.5 flex items-center gap-3">
        <span className="grid size-8 place-items-center rounded-lg bg-clay text-white">
          <SparklesIcon className="h-4 w-4" />
        </span>
        <div className="leading-tight">
          <h1 className="font-serif text-lg text-ink">Monarch</h1>
          <p className="text-[11px] text-ink-faint">موظفك الذكي — قول اللي عايزه وهو يجهّز المستند</p>
        </div>
      </header>

      <div className="flex-grow overflow-y-auto custom-scroll px-4 pt-10 pb-4">
        <div className="mx-auto w-full max-w-thread space-y-5">
          {messages
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map((m, i) => (
              <div
                key={m.id ?? i}
                className={
                  m.role === 'user'
                    ? 'flex flex-col items-end gap-1'
                    : 'flex flex-col items-start gap-1'
                }
              >
                <div
                  className={
                    m.role === 'user'
                      ? 'max-w-[80%] rounded-2xl bg-paper-bubble px-4 py-2.5 text-[15px] whitespace-pre-wrap text-ink'
                      : 'max-w-full font-serif text-[17px] leading-[1.9] whitespace-pre-wrap text-ink'
                  }
                >
                  {m.content}
                </div>
              </div>
            ))}

          {busy && !pending && (
            <div className="flex flex-col items-start gap-2" role="status" aria-live="polite">
              <div className="flex items-center gap-2 rounded-2xl bg-paper-card border border-[#E5E0D6] px-4 py-3">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </div>
              <p className="text-[11px] text-ink-faint">Monarch بيجهّز…</p>
            </div>
          )}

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
              className="flex items-center gap-2 text-xs font-semibold text-clay hover:text-clay-dark"
            >
              <ArrowDownTrayIcon className="h-4 w-4" /> افتح المستند
            </button>
          )}

          {error && (
            <p className="rounded-lg border border-[#e7c9c2] bg-[#fbf0ed] px-3 py-2 text-xs text-[#a2402a]">
              {error}
            </p>
          )}
          <div ref={endRef} />
        </div>
      </div>

      <div className="shrink-0 px-4 pb-3 pt-4">
        <div className="mx-auto w-full max-w-thread">
          <div className="flex items-end gap-2 rounded-2xl border border-[#E5E0D6] bg-white px-3.5 py-3 shadow-[0_1px_2px_rgba(26,26,24,.04)]">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submit();
                }
              }}
              rows={1}
              placeholder="اكتب هدفك… مثلاً: اعمل عرض سعر لصيانة مكيفات لشركة النور"
              className="block max-h-72 min-h-6 w-full flex-grow resize-none bg-transparent text-[15px] text-ink outline-none placeholder:text-[#9a9893]"
            />
            <button
              type="button"
              onClick={() => void submit()}
              disabled={busy || !draft.trim()}
              className="flex size-8 shrink-0 items-center justify-center rounded-md bg-clay text-white transition-colors hover:bg-clay-dark disabled:opacity-40"
              aria-label="إرسال"
            >
              {busy ? (
                <span className="size-2.5 rounded-[2px] bg-current" />
              ) : (
                <ArrowUpIcon className="h-4 w-4" />
              )}
            </button>
          </div>
          <p className="pt-2 text-center text-[11px] text-ink-faint">
            Monarch بيساعدك، بس راجع المستند قبل ما تبعته.
          </p>
        </div>
      </div>
    </div>
  );
}

export default AgentConsole;
