import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SparklesIcon, ArrowDownTrayIcon, ArrowUpIcon, MicrophoneIcon, StopIcon } from '@heroicons/react/24/outline';
import {
  agentOpenConversation,
  agentConversation,
  agentSend,
  agentConfirm,
  agentTranscribe,
  type AgentMessageRecord,
  type AgentPendingAction,
  type AgentQuestion,
  ApiError,
} from '../services/apiClient';
import { PendingActionCard, type PendingActionView } from './PendingActionCard';
import { QuestionCard } from './QuestionCard';
import { Markdown } from './Markdown';

export interface AgentClient {
  openConversation: () => Promise<{ conversation: { id: string } }>;
  conversation: (id: string) => Promise<{ messages: AgentMessageRecord[]; pendingAction: AgentPendingAction | null }>;
  send: (
    id: string,
    message: string,
  ) => Promise<{ status: string; reply: string; pendingAction?: AgentPendingAction; question?: AgentQuestion }>;
  confirm: (id: string, decision: 'approve' | 'reject') => Promise<{ status: string; reply: string; pendingAction?: AgentPendingAction }>;
  transcribe?: (clip: Blob) => Promise<{ text: string }>;
}

const defaultClient: AgentClient = {
  openConversation: () => agentOpenConversation(),
  conversation: (id) => agentConversation(id),
  send: (id, message) => agentSend(id, message),
  confirm: (id, decision) => agentConfirm(id, decision),
  transcribe: (clip) => agentTranscribe(clip),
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
  const [question, setQuestion] = useState<AgentQuestion | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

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
        if (!cancelled) setError(friendlyError(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending]);

  // Grow the composer with its content so a pasted multi-line brief is visible
  // instead of scrolling out of a one-line box.
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 288)}px`;
  }, [draft]);

  const submit = async (text?: string) => {
    const value = (text ?? draft).trim();
    if (!value || !conversationId || busy) return;
    setDraft('');
    setError(null);
    setQuestion(null);
    setBusy(true);
    appendLocal({ role: 'user', content: value });
    try {
      const out = await client.send(conversationId, value);
      if (out.reply) appendLocal({ role: 'assistant', content: out.reply });
      setPending(out.pendingAction ?? null);
      setQuestion(out.question ?? null);
    } catch (e) {
      setError(friendlyError(e));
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
      setError(friendlyError(e));
    } finally {
      setBusy(false);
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
                      : 'max-w-full'
                  }
                >
                  {m.role === 'user' ? m.content : <Markdown text={m.content} />}
                </div>
              </div>
            ))}

          {messages.filter((m) => m.role === 'user' || m.role === 'assistant').length === 0 && !busy && (
            <div className="pt-4">
              <p className="font-serif text-2xl leading-relaxed text-ink">
                أهلاً 👋 أنا Monarch، موظف المستندات بتاعك.
              </p>
              <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">
                اكتب طلبك بجملة واحدة أو ابعت فويس نوت، وأنا أجهّز عرض السعر بهوية شركتك وأراجعه قبل الإرسال.
                مش محتاج تفتح برنامج تاني.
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
                Monarch بيفكّر…
              </p>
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
              placeholder={recording ? 'بسجّل… دوس الميكروفون تاني لما تخلص' : transcribing ? 'بفرّغ التسجيل…' : 'اكتب هدفك… مثلاً: اعمل عرض سعر لصيانة مكيفات لشركة النور'}
              className="block max-h-72 min-h-6 w-full flex-grow resize-none overflow-y-auto bg-transparent text-[15px] leading-6 text-ink outline-none placeholder:text-[#9a9893]"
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
