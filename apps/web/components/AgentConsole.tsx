import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  SparklesIcon,
  ArrowDownTrayIcon,
  ArrowUpIcon,
  MicrophoneIcon,
  StopIcon,
  PlusIcon,
  Bars3Icon,
  XMarkIcon,
  TrashIcon,
  PencilSquareIcon,
  ChatBubbleLeftRightIcon,
  PaperClipIcon,
} from '@heroicons/react/24/outline';
import {
  agentNewConversation,
  agentConversations,
  agentConversation,
  agentRenameConversation,
  agentArchiveConversation,
  agentSend,
  agentConfirm,
  agentTranscribe,
  agentAttach,
  type AgentConversationRecord,
  type AgentMessageRecord,
  type AgentPendingAction,
  type AgentQuestion,
  ApiError,
} from '../services/apiClient';
import { PendingActionCard, type PendingActionView } from './PendingActionCard';
import { QuestionCard } from './QuestionCard';
import { Markdown } from './Markdown';

export interface AgentClient {
  newConversation: () => Promise<{ conversation: AgentConversationRecord }>;
  listConversations: () => Promise<{ conversations: AgentConversationRecord[] }>;
  conversation: (id: string) => Promise<{
    conversation: AgentConversationRecord;
    messages: AgentMessageRecord[];
    pendingAction: AgentPendingAction | null;
  }>;
  send: (id: string, message: string) => Promise<{ status: string; conversationId: string }>;
  confirm: (id: string, decision: 'approve' | 'reject') => Promise<{ status: string; conversationId: string }>;
  rename: (id: string, title: string) => Promise<{ conversation: AgentConversationRecord }>;
  archive: (id: string) => Promise<{ ok: boolean }>;
  transcribe?: (clip: Blob) => Promise<{ text: string }>;
  attach?: (id: string, file: File) => Promise<{ status: string; conversationId: string }>;
}

const defaultClient: AgentClient = {
  newConversation: () => agentNewConversation(),
  listConversations: () => agentConversations(),
  conversation: (id) => agentConversation(id),
  send: (id, message) => agentSend(id, message),
  confirm: (id, decision) => agentConfirm(id, decision),
  rename: (id, title) => agentRenameConversation(id, title),
  archive: (id) => agentArchiveConversation(id),
  transcribe: (clip) => agentTranscribe(clip),
  attach: (id, file) => agentAttach(id, file),
};

const toView = (action: AgentPendingAction): PendingActionView => ({
  id: action.id,
  tool: action.tool,
  summary: action.summary,
  findings: action.findings,
  status: action.status,
});

const STARTERS = [
  'اعمل عرض سعر لصيانة 3 مكيفات لشركة النور، المكيف 500 جنيه، ضريبة 14%',
  'اعمل فاتورة لمؤسسة الأمل: توريد 20 كرتونة ورق بسعر 350 للكرتونة',
  'اعمل عرض سعر لتركيب كاميرات مراقبة 8 كاميرات بسعر 1200 للكاميرا',
];

/** How often the console asks the server whether a background turn has landed. */
const POLL_MS = 1500;
/** Stop polling after this long so a stuck turn does not spin forever. */
const POLL_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * Turn a failed turn into something a non-technical user can act on. The raw
 * error code (`request_failed (409)`) means nothing to the person typing, so it
 * is mapped to a plain sentence; the code is kept for support.
 */
function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401 || e.status === 403) return 'انتهت الجلسة. سجّل الدخول تاني.';
    if (e.status === 402) return 'الميزة دي مش متاحة في باقتك الحالية.';
    if (e.status === 429) return 'في رسايل كتير بسرعة. استنى شوية وجرّب تاني.';
    if (e.status >= 500) return 'في مشكلة عندنا مش من عندك. جرّب تاني بعد شوية.';
    return `مش قادر أكمّل الطلب دلوقتي (${e.code}). جرّب تاني.`;
  }
  if (e instanceof Error && e.message) return e.message;
  return 'حصل خطأ غير متوقع. جرّب تاني.';
}

/** A short, human label for a thread row. */
function threadTitle(conv: AgentConversationRecord): string {
  const t = conv.title?.trim();
  return t && t.length > 0 ? t : 'محادثة جديدة';
}

/**
 * The main view: sessions with the AI employee.
 *
 * The console is a list of conversations you can switch between, plus the open
 * one. A turn runs on the server in the background, so the reply is fetched by
 * polling the open thread — closing the tab or moving to another screen does
 * not stop it, and coming back shows the finished answer.
 */
export function AgentConsole({
  onOpenDocument,
  client = defaultClient,
}: {
  onOpenDocument: (id: string) => void;
  client?: AgentClient;
}) {
  const [conversations, setConversations] = useState<AgentConversationRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessageRecord[]>([]);
  const [pending, setPending] = useState<AgentPendingAction | null>(null);
  const [question, setQuestion] = useState<AgentQuestion | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  /** Load the list of threads; the caller decides which one to open. */
  const refreshList = useCallback(async () => {
    const { conversations: list } = await client.listConversations();
    setConversations(list);
    return list;
  }, [client]);

  const openConversation = useCallback(
    async (id: string) => {
      stopPolling();
      setError(null);
      setQuestion(null);
      setActiveId(id);
      setSidebarOpen(false);
      try {
        const state = await client.conversation(id);
        setMessages(state.messages);
        setPending(state.pendingAction);
        // A turn may still be running from a previous visit (or another tab):
        // resume polling so its reply appears here when it lands.
        setBusy(state.conversation.turn_state === 'running');
      } catch (e) {
        setError(friendlyError(e));
      }
    },
    [client, stopPolling],
  );

  // First paint: list threads and open the most recent.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { conversations: list } = await client.listConversations();
        if (cancelled) return;
        setConversations(list);
        if (list[0]) await openConversation(list[0].id);
      } catch (e) {
        if (!cancelled) setError(friendlyError(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, openConversation]);

  // Poll while a background turn is in flight. The reply (and any pending
  // action) is written to the thread by the server, so polling the thread is
  // enough — the client never holds the request open.
  useEffect(() => {
    if (!busy || !activeId) return;
    const startedAt = Date.now();
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const state = await client.conversation(activeId);
        if (cancelled) return;
        setMessages(state.messages);
        setPending(state.pendingAction);
        if (state.conversation.turn_state === 'running') {
          if (Date.now() - startedAt > POLL_TIMEOUT_MS) {
            setBusy(false);
            setError('الرد اتأخر أكتر من المتوقع. جرّب تحدّث الصفحة.');
            return;
          }
          pollRef.current = setTimeout(tick, POLL_MS);
        } else {
          setBusy(false);
          if (state.conversation.turn_state === 'failed' && state.conversation.turn_error) {
            setError(state.conversation.turn_error);
          }
          void refreshList();
        }
      } catch {
        // A transient poll failure: try again shortly rather than give up.
        pollRef.current = setTimeout(tick, POLL_MS);
      }
    };
    pollRef.current = setTimeout(tick, POLL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [busy, activeId, client, refreshList, stopPolling]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending, busy]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 288)}px`;
  }, [draft]);

  const startNewChat = useCallback(async () => {
    stopPolling();
    setError(null);
    setQuestion(null);
    setMessages([]);
    setPending(null);
    setBusy(false);
    setSidebarOpen(false);
    try {
      const { conversation } = await client.newConversation();
      setActiveId(conversation.id);
      setConversations((prev) => [conversation, ...prev.filter((c) => c.id !== conversation.id)]);
    } catch (e) {
      setError(friendlyError(e));
    }
  }, [client, stopPolling]);

  const submit = async (text?: string) => {
    const value = (text ?? draft).trim();
    if (!value || busy) return;
    setDraft('');
    setError(null);
    setQuestion(null);

    // A brand-new thread is created lazily, on the first message.
    let conversationId = activeId;
    if (!conversationId) {
      try {
        const { conversation } = await client.newConversation();
        conversationId = conversation.id;
        setActiveId(conversation.id);
      } catch (e) {
        setError(friendlyError(e));
        return;
      }
    }

    const optimistic: AgentMessageRecord = { role: 'user', content: value };
    setMessages((prev) => [...prev, optimistic]);
    setBusy(true);
    try {
      await client.send(conversationId, value);
      // The turn is now running server-side; the poll effect picks up the reply.
      void refreshList();
    } catch (e) {
      setError(friendlyError(e));
      setBusy(false);
    }
  };

  const decide = async (decision: 'approve' | 'reject') => {
    if (!activeId || busy) return;
    setBusy(true);
    setError(null);
    setPending(null);
    try {
      await client.confirm(activeId, decision);
      // The closing turn also runs in the background; poll for its reply.
    } catch (e) {
      setError(friendlyError(e));
      setBusy(false);
    }
  };

  const commitRename = async (id: string) => {
    const title = renameDraft.trim();
    setRenamingId(null);
    if (!title) return;
    try {
      const { conversation } = await client.rename(id, title);
      setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title: conversation.title } : c)));
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const removeConversation = async (id: string) => {
    try {
      await client.archive(id);
      const rest = conversations.filter((c) => c.id !== id);
      setConversations(rest);
      if (activeId === id) {
        if (rest[0]) await openConversation(rest[0].id);
        else {
          setActiveId(null);
          setMessages([]);
          setPending(null);
        }
      }
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const startRecording = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const clip = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (clip.size === 0) return;
        setTranscribing(true);
        try {
          const { text } = await (client.transcribe ?? agentTranscribe)(clip);
          if (text.trim()) await submit(text.trim());
          else setError('مقدرتش أسمع حاجة في التسجيل.');
        } catch {
          setError('تعذر تفريغ الصوت، جرّب تاني.');
        } finally {
          setTranscribing(false);
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setError('مفيش إذن للميكروفون.');
    }
  };

  const stopRecording = () => {
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  };

  /**
   * Send a requirements file. The file's text becomes the next turn, so it takes
   * the same background path as a typed brief.
   */
  const onFilePicked = async (file: File | undefined) => {
    if (!file || busy) return;
    setError(null);
    let conversationId = activeId;
    if (!conversationId) {
      try {
        const { conversation } = await client.newConversation();
        conversationId = conversation.id;
        setActiveId(conversation.id);
      } catch (e) {
        setError(friendlyError(e));
        return;
      }
    }
    setMessages((prev) => [...prev, { role: 'user', content: `📎 ${file.name}` }]);
    setBusy(true);
    try {
      await (client.attach ?? agentAttach)(conversationId, file);
      void refreshList();
    } catch (e) {
      setError(friendlyError(e));
      setBusy(false);
    }
  };

  const visible = messages.filter((m) => m.role === 'user' || m.role === 'assistant');

  const sidebar = (
    <aside className="flex h-full w-72 shrink-0 flex-col border-e border-[#DCD4C2] bg-paper-rail/60">
      <div className="flex items-center justify-between gap-2 px-3 py-3">
        <button
          type="button"
          onClick={() => void startNewChat()}
          className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-clay px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-clay-dark"
        >
          <PlusIcon className="h-4 w-4" /> محادثة جديدة
        </button>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          aria-label="إغلاق"
          className="grid size-9 place-items-center rounded-lg text-ink-faint hover:bg-paper-bubble lg:hidden"
        >
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto custom-scroll px-2 pb-3">
        {conversations.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px] text-ink-faint">مفيش محادثات لسه. ابدأ واحدة جديدة.</p>
        )}
        {conversations.map((conv) => {
          const active = conv.id === activeId;
          return (
            <div
              key={conv.id}
              className={`group flex items-center gap-1 rounded-lg px-2 py-2 ${
                active ? 'bg-white shadow-[0_1px_2px_rgba(26,26,24,.06)]' : 'hover:bg-paper-bubble'
              }`}
            >
              {renamingId === conv.id ? (
                <input
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => void commitRename(conv.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitRename(conv.id);
                    if (e.key === 'Escape') setRenamingId(null);
                  }}
                  className="min-w-0 flex-1 rounded border border-clay/40 bg-white px-2 py-1 text-[13px] text-ink outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => void openConversation(conv.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-start"
                >
                  <ChatBubbleLeftRightIcon className={`h-4 w-4 shrink-0 ${active ? 'text-clay' : 'text-ink-faint'}`} />
                  <span className={`truncate text-[13px] ${active ? 'font-semibold text-ink' : 'text-ink-muted'}`}>
                    {threadTitle(conv)}
                  </span>
                </button>
              )}
              <button
                type="button"
                aria-label="إعادة تسمية"
                onClick={() => {
                  setRenamingId(conv.id);
                  setRenameDraft(threadTitle(conv));
                }}
                className="hidden size-7 place-items-center rounded text-ink-faint hover:bg-paper-bubble hover:text-ink group-hover:grid"
              >
                <PencilSquareIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="حذف"
                onClick={() => void removeConversation(conv.id)}
                className="hidden size-7 place-items-center rounded text-ink-faint hover:bg-[#fbf0ed] hover:text-[#a2402a] group-hover:grid"
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </nav>
    </aside>
  );

  return (
    <div className="flex h-full bg-paper font-sans text-ink" dir="rtl">
      {/* Desktop: a permanent session rail. Mobile: a slide-over drawer. */}
      <div className="hidden lg:flex">{sidebar}</div>
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink/30" onClick={() => setSidebarOpen(false)} />
          <div className="absolute inset-y-0 end-0 flex">{sidebar}</div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-[#DCD4C2] bg-paper-rail/70 backdrop-blur px-5 py-3.5 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="المحادثات"
            className="grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-paper-bubble lg:hidden"
          >
            <Bars3Icon className="h-5 w-5" />
          </button>
          <span className="grid size-8 place-items-center rounded-lg bg-clay text-white">
            <SparklesIcon className="h-4 w-4" />
          </span>
          <div className="min-w-0 leading-tight">
            <h1 className="truncate font-serif text-lg text-ink">
              {conversations.find((c) => c.id === activeId)?.title?.trim() || 'Monarch'}
            </h1>
            <p className="text-[11px] text-ink-faint">موظفك الذكي — قول اللي عايزه وهو يجهّز المستند</p>
          </div>
        </header>

        <div className="flex-grow overflow-y-auto custom-scroll px-4 pt-10 pb-4">
          <div className="mx-auto w-full max-w-thread space-y-5">
            {visible.map((m, i) => (
              <div
                key={m.id ?? i}
                className={m.role === 'user' ? 'flex flex-col items-end gap-1' : 'flex flex-col items-start gap-1'}
              >
                <div
                  className={
                    m.role === 'user'
                      ? 'max-w-[80%] rounded-2xl bg-paper-bubble px-4 py-2.5 text-[15px] whitespace-pre-wrap text-ink'
                      : 'max-w-full'
                  }
                >
                  {m.role === 'user' ? m.content : <Markdown text={m.content} />}
                </div>
              </div>
            ))}

            {visible.length === 0 && !busy && (
              <div className="pt-4">
                <p className="font-serif text-2xl leading-relaxed text-ink">أهلاً 👋 أنا Monarch، موظف المستندات بتاعك.</p>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">
                  اكتب طلبك بجملة واحدة أو ابعت فويس نوت، وأنا أجهّز عرض السعر بهوية شركتك وأراجعه قبل الإرسال. مش محتاج تفتح
                  برنامج تاني.
                </p>
                <p className="mt-6 text-[11px] font-bold uppercase tracking-widest text-ink-faint">جرّب واحدة من دول</p>
                <div className="mt-2 flex flex-col gap-2">
                  {STARTERS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void submit(s)}
                      className="rounded-xl border border-[#E5E0D6] bg-white px-4 py-3 text-right text-[14px] text-ink transition-colors hover:border-clay/50 hover:bg-paper-card"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {question && !busy && (
              <QuestionCard question={question} onAnswer={(answer) => void submit(answer)} busy={busy} />
            )}

            {busy && (
              <div className="flex flex-col items-start gap-2" role="status" aria-live="polite">
                <div className="flex items-center gap-2.5 rounded-2xl bg-paper-card border border-[#E5E0D6] px-4 py-3">
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                </div>
                <p className="flex items-center gap-1.5 text-[11px] text-ink-faint">
                  <SparklesIcon className="h-3.5 w-3.5 animate-pulse text-clay" />
                  Monarch شغال في الخلفية… تقدر تسيب الصفحة وترجع، الرد هيوصلك.
                </p>
              </div>
            )}

            {pending && <PendingActionCard action={toView(pending)} onDecide={decide} busy={busy} />}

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
              <p className="rounded-lg border border-[#e7c9c2] bg-[#fbf0ed] px-3 py-2 text-xs text-[#a2402a]">{error}</p>
            )}
            <div ref={endRef} />
          </div>
        </div>

        <div className="shrink-0 px-4 pb-3 pt-4">
          <div className="mx-auto w-full max-w-thread">
            <div className="flex items-end gap-2 rounded-2xl border border-[#E5E0D6] bg-white px-3.5 py-3 shadow-[0_1px_2px_rgba(26,26,24,.04)]">
              <button
                type="button"
                onClick={() => (recording ? stopRecording() : void startRecording())}
                disabled={transcribing || busy}
                aria-label={recording ? 'إيقاف التسجيل' : 'تسجيل فويس نوت'}
                className={`flex size-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${
                  recording ? 'bg-red-500 text-white animate-pulse' : 'text-ink-faint hover:bg-paper-bubble'
                }`}
              >
                {recording ? <StopIcon className="h-4 w-4" /> : <MicrophoneIcon className="h-5 w-5" />}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy || recording || transcribing}
                aria-label="إرفاق ملف متطلبات"
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-paper-bubble disabled:opacity-40"
              >
                <PaperClipIcon className="h-5 w-5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md,.markdown,.csv,.tsv,.json,.html,.xml"
                className="hidden"
                onChange={(e) => {
                  void onFilePicked(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <textarea
                ref={composerRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                rows={1}
                placeholder={
                  recording
                    ? 'بسجّل… دوس الميكروفون تاني لما تخلص'
                    : transcribing
                      ? 'بفرّغ التسجيل…'
                      : 'اكتب هدفك… مثلاً: اعمل عرض سعر لصيانة مكيفات لشركة النور'
                }
                className="block max-h-72 min-h-6 w-full flex-grow resize-none overflow-y-auto bg-transparent text-[15px] leading-6 text-ink outline-none placeholder:text-[#9a9893]"
              />
              <button
                type="button"
                onClick={() => void submit()}
                disabled={busy || !draft.trim()}
                className="flex size-8 shrink-0 items-center justify-center rounded-md bg-clay text-white transition-colors hover:bg-clay-dark disabled:opacity-40"
                aria-label="إرسال"
              >
                {busy ? <span className="size-2.5 rounded-[2px] bg-current" /> : <ArrowUpIcon className="h-4 w-4" />}
              </button>
            </div>
            <p className="pt-2 text-center text-[11px] text-ink-faint">
              Monarch بيساعدك، بس راجع المستند قبل ما تبعته.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default AgentConsole;
