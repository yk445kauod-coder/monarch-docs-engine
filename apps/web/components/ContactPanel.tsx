import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  contactChannels,
  createSupportThread,
  getSupportThread,
  listSupportThreads,
  replySupportThread,
  ApiError,
  type ContactChannels,
  type ContactLink,
  type SupportMessage,
  type SupportThread,
} from '../services/apiClient';
import {
  ChatBubbleLeftRightIcon, EnvelopeIcon, PhoneIcon, InboxIcon, PaperAirplaneIcon,
  ArrowRightIcon, PlusIcon, ClockIcon,
} from '@heroicons/react/24/outline';

const KIND_ICON: Record<ContactLink['kind'], React.ComponentType<{ className?: string }>> = {
  inapp: InboxIcon,
  whatsapp: ChatBubbleLeftRightIcon,
  email: EnvelopeIcon,
  phone: PhoneIcon,
};

const TOPIC_LABEL: Record<string, string> = {
  general: 'استفسار عام',
  billing: 'الدفع والفواتير',
  plan: 'الباقة والتفعيل',
  technical: 'مشكلة تقنية',
  other: 'أخرى',
};

/**
 * "Talk to the team" — every contact method the product offers, plus an inbox
 * that lives inside Monarch. The WhatsApp and email links leave the product;
 * the thread list does not, so a reply always comes back to the same place.
 */
export default function ContactPanel({ defaultTopic = 'plan' }: { defaultTopic?: string }) {
  const [channels, setChannels] = useState<ContactChannels | null>(null);
  const [threads, setThreads] = useState<SupportThread[]>([]);
  const [openThread, setOpenThread] = useState<{ thread: SupportThread; messages: SupportMessage[] } | null>(null);
  const [composing, setComposing] = useState(false);
  const [subject, setSubject] = useState('');
  const [topic, setTopic] = useState(defaultTopic);
  const [body, setBody] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const endRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [c, t] = await Promise.all([contactChannels(), listSupportThreads()]);
      setChannels(c);
      setThreads(t.threads);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل بيانات التواصل');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [openThread?.messages.length]);

  const open = async (id: string) => {
    try {
      setOpenThread(await getSupportThread(id));
      setComposing(false);
    } catch {
      setError('تعذر فتح المحادثة');
    }
  };

  const submitThread = async () => {
    if (!subject.trim() || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createSupportThread({ subject: subject.trim(), topic, body: body.trim() });
      setSubject('');
      setBody('');
      setComposing(false);
      await refresh();
      await open(created.thread.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إرسال الرسالة');
    } finally {
      setBusy(false);
    }
  };

  const sendReply = async () => {
    if (!openThread || !reply.trim()) return;
    setBusy(true);
    try {
      await replySupportThread(openThread.thread.id, reply.trim());
      setReply('');
      await open(openThread.thread.id);
      await refresh();
    } catch {
      setError('تعذر إرسال الرد');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5" dir="rtl">
      <div className="flex items-center gap-3">
        <ChatBubbleLeftRightIcon className="h-6 w-6 text-indigo-600" />
        <h2 className="text-lg font-black text-slate-900">تواصل مع الفريق</h2>
      </div>

      {error && (
        <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-3">{error}</div>
      )}

      {/* The contact methods, straight from platform settings. */}
      {loading ? (
        <div className="text-sm text-slate-500">جارٍ التحميل…</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(channels?.links ?? []).map((link) => {
            const Icon = KIND_ICON[link.kind];
            const inapp = link.kind === 'inapp';
            return (
              <button
                key={link.kind}
                type="button"
                onClick={() => {
                  if (inapp) setComposing(true);
                  else window.open(link.href, link.kind === 'whatsapp' ? '_blank' : '_self');
                }}
                className="text-right bg-white border border-slate-200 rounded-2xl p-4 hover:border-indigo-300 hover:shadow-lg transition-all"
              >
                <Icon className="h-6 w-6 text-indigo-600" />
                <div className="font-black text-slate-900 text-sm mt-2">{link.label}</div>
                <div className="text-[11px] text-slate-500 mt-1">{link.hint}</div>
              </button>
            );
          })}
        </div>
      )}

      {channels?.hours && (
        <div className="flex items-center gap-2 text-[11px] font-bold text-slate-500">
          <ClockIcon className="h-4 w-4" /> ساعات الرد: {channels.hours}
        </div>
      )}

      {/* In-platform inbox. */}
      <section className="bg-white border border-slate-200 rounded-3xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <InboxIcon className="h-5 w-5 text-indigo-600" />
            <span className="text-sm font-black text-slate-900">محادثاتي مع الفريق</span>
          </div>
          <button
            onClick={() => {
              setComposing(true);
              setOpenThread(null);
            }}
            className="flex items-center gap-1 text-[10px] font-black px-3 py-2 rounded-xl bg-slate-900 text-white hover:bg-slate-700"
          >
            <PlusIcon className="h-3.5 w-3.5" /> محادثة جديدة
          </button>
        </div>

        {composing && (
          <div className="p-5 space-y-3 border-b border-slate-100 bg-slate-50">
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="الموضوع (مثال: عايز أفعّل خطة Plus)"
              className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
            />
            <select
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
            >
              {Object.entries(TOPIC_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="اكتب رسالتك…"
              rows={3}
              className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
            />
            <div className="flex gap-2">
              <button
                onClick={() => void submitThread()}
                disabled={busy || !subject.trim() || !body.trim()}
                className="bg-indigo-600 text-white text-xs font-black px-5 py-2.5 rounded-xl hover:bg-indigo-700 disabled:opacity-40"
              >
                إرسال
              </button>
              <button onClick={() => setComposing(false)} className="text-xs font-black px-4 py-2.5 rounded-xl bg-slate-100 text-slate-600">
                إلغاء
              </button>
            </div>
          </div>
        )}

        {openThread ? (
          <div className="flex flex-col" style={{ maxHeight: '26rem' }}>
            <button
              onClick={() => setOpenThread(null)}
              className="flex items-center gap-1.5 text-[11px] font-black text-slate-500 px-5 py-3 hover:text-slate-900"
            >
              <ArrowRightIcon className="h-4 w-4" /> كل المحادثات
            </button>
            <div className="px-5 pb-2">
              <div className="font-black text-slate-900 text-sm">{openThread.thread.subject}</div>
              <div className="text-[10px] text-slate-500">
                {TOPIC_LABEL[openThread.thread.topic] ?? openThread.thread.topic} ·{' '}
                {openThread.thread.status === 'open' ? 'مفتوحة' : 'مغلقة'}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-5 space-y-3">
              {openThread.messages.map((m) => (
                <div key={m.id} className={`flex ${m.authorKind === 'team' ? 'justify-start' : 'justify-end'}`}>
                  <div
                    className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
                      m.authorKind === 'team' ? 'bg-slate-100 text-slate-800' : 'bg-indigo-600 text-white'
                    }`}
                  >
                    {m.body}
                    <div className={`text-[9px] mt-1 ${m.authorKind === 'team' ? 'text-slate-400' : 'text-indigo-200'}`}>
                      {new Date(m.createdAt).toLocaleString('ar-EG')}
                    </div>
                  </div>
                </div>
              ))}
              <div ref={endRef} />
            </div>
            <div className="flex gap-2 p-4 border-t border-slate-100">
              <input
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void sendReply()}
                placeholder="اكتب ردك…"
                className="flex-1 border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
              />
              <button
                onClick={() => void sendReply()}
                disabled={busy || !reply.trim()}
                className="bg-indigo-600 text-white px-4 rounded-xl hover:bg-indigo-700 disabled:opacity-40"
              >
                <PaperAirplaneIcon className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <div>
            {threads.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">لا توجد محادثات بعد — ابدأ واحدة وفريقنا هيرد عليك.</div>
            ) : (
              threads.map((t) => (
                <button
                  key={t.id}
                  onClick={() => void open(t.id)}
                  className="w-full text-right px-5 py-3 border-b border-slate-100 last:border-0 hover:bg-slate-50 transition-all"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-black text-slate-900 text-sm">{t.subject}</span>
                    <span
                      className={`text-[9px] font-black px-2 py-0.5 rounded-full ${
                        t.status === 'open' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {t.status === 'open' ? 'مفتوحة' : 'مغلقة'}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {TOPIC_LABEL[t.topic] ?? t.topic} · {t.messageCount ?? 0} رسالة ·{' '}
                    {new Date(t.lastMessageAt).toLocaleDateString('ar-EG')}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
