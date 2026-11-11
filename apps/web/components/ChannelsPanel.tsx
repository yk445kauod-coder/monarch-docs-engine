import React, { useCallback, useEffect, useState } from 'react';
import {
  apiBaseUrl,
  createChannel,
  deleteChannel,
  listChannels,
  whatsappLink,
  ApiError,
  type ChannelRecord,

} from '../services/apiClient';
import {
  BoltIcon, ClipboardDocumentIcon, ClipboardDocumentCheckIcon, LinkIcon, PlusIcon,
  ServerStackIcon, TrashIcon, ChatBubbleLeftRightIcon, ArrowPathIcon, PaperAirplaneIcon,
} from '@heroicons/react/24/outline';

type ChannelType = ChannelRecord['type'];

interface Props {
  /** Feature flags for the org's plan; missing flags are treated as off. */
  plan: { webhooksEnabled?: boolean; whatsappEnabled?: boolean; mcpEnabled?: boolean; telegramEnabled?: boolean } | null;
  /** Sends the user to the pricing page when a channel is locked. */
  onUpgrade?: () => void;
}

/** Primary label in Arabic; the English term is kept as a small hint so a
 * technical user still recognises what the channel is. */
const TYPE_LABEL: Record<ChannelType, string> = {
  webhook: 'ربط الأنظمة',
  whatsapp: 'واتساب',
  telegram: 'تليجرام',
  mcp: 'أدوات ذكية',
};

/** The vendor/protocol name, shown small under the Arabic label. */
const TYPE_TECH: Record<ChannelType, string> = {
  webhook: 'Webhook',
  whatsapp: 'wa.me',
  telegram: 'Bot API',
  mcp: 'MCP',
};

const TYPE_HINT: Record<ChannelType, string> = {
  webhook: 'أنظمة خارجية تبعت طلب عرض سعر موقّع بـ HMAC فيتحول لمستند.',
  whatsapp: 'رابط واتساب يفتح برسالة جاهزة — للإرسال السريع للعميل.',
  telegram: 'بوت تليجرام: العميل يكلّم البوت، والمساعد يرد ويعمل المستند.',
  mcp: 'وصّل محرك Monarch بأي عميل MCP (Claude، وكيل IDE، وكيل تاني) عبر ست أدوات.',
};

const TYPE_ICON: Record<ChannelType, React.ComponentType<{ className?: string }>> = {
  webhook: BoltIcon,
  whatsapp: ChatBubbleLeftRightIcon,
  telegram: PaperAirplaneIcon,
  mcp: ServerStackIcon,
};

/** A copy-to-clipboard button that confirms for a moment. */
function CopyButton({ value, label = 'نسخ' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="shrink-0 flex items-center gap-1.5 text-[10px] font-black px-3 py-2 rounded-xl bg-ink text-white hover:bg-ink-soft transition-all active:scale-95"
    >
      {copied ? <ClipboardDocumentCheckIcon className="h-4 w-4 text-emerald-400" /> : <ClipboardDocumentIcon className="h-4 w-4" />}
      {copied ? 'تم النسخ' : label}
    </button>
  );
}

function CodeLine({ children }: { children: React.ReactNode }) {
  return (
    <pre className="text-[10px] font-mono bg-ink text-[#E5E0D6] p-3 rounded-xl overflow-x-auto whitespace-pre leading-relaxed" dir="ltr">
      {children}
    </pre>
  );
}

export default function ChannelsPanel({ plan, onUpgrade }: Props) {
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ChannelType | null>(null);
  /** The freshly created channel, shown once with its secret. */
  const [created, setCreated] = useState<ChannelRecord | null>(null);
  const [phone, setPhone] = useState('');
  const [waUrl, setWaUrl] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { channels } = await listChannels();
      setChannels(channels);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 402 ? 'plan_feature_unavailable' : 'failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const allowed: Record<ChannelType, boolean> = {
    webhook: plan?.webhooksEnabled ?? false,
    whatsapp: plan?.whatsappEnabled ?? false,
    telegram: plan?.telegramEnabled ?? false,
    mcp: plan?.mcpEnabled ?? false,
  };

  const hasAny = allowed.webhook || allowed.whatsapp || allowed.telegram || allowed.mcp;

  const add = async (type: ChannelType) => {
    setBusy(type);
    setError(null);
    try {
      const { channel } = await createChannel({ type, label: TYPE_LABEL[type] });
      setCreated(channel);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 402 ? 'plan_feature_unavailable' : 'failed');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    if (!confirm('حذف القناة؟ المفتاح هيتوقف فوراً.')) return;
    try {
      await deleteChannel(id);
      if (created?.id === id) setCreated(null);
      await refresh();
    } catch {
      setError('failed');
    }
  };

  const makeWaLink = async () => {
    if (!phone.trim()) return;
    try {
      const { url } = await whatsappLink(phone.trim(), 'عرض سعر من Monarch');
      setWaUrl(url);
    } catch {
      setError('failed');
    }
  };

  const mcpSnippet = created
    ? JSON.stringify(
        {
          mcpServers: {
            monarch: {
              type: 'http',
              url: `${apiBaseUrl}/mcp`,
              headers: { Authorization: `Bearer ${created.secret}` },
            },
          },
        },
        null,
        2,
      )
    : '';

  return (
    <div className="space-y-6 animate-in slide-in-from-right duration-300">
      <section className="bg-ink p-8 rounded-[2rem] text-white shadow-2xl relative overflow-hidden">
        <div className="absolute -top-16 -left-16 w-40 h-40 bg-clay/20 rounded-full blur-3xl" />
        <label className="flex items-center gap-2 text-sm font-black uppercase tracking-widest">
          <LinkIcon className="h-5 w-5" />قنوات الدخول
        </label>
        <p className="text-xs font-bold text-white/50 leading-relaxed mt-3">
          كل قناة ليها مفتاح خاص. المفتاح بيظهر مرة واحدة بس وقت الإنشاء — انسخه واحفظه في مكان آمن.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-6">
          {(Object.keys(TYPE_LABEL) as ChannelType[]).map((type) => {
            const Icon = TYPE_ICON[type];
            const enabled = allowed[type];
            return (
              <button
                key={type}
                onClick={() => (enabled ? void add(type) : onUpgrade?.())}
                disabled={busy !== null}
                title={enabled ? TYPE_HINT[type] : 'متاح في الباقة المدفوعة — اضغط للترقية'}
                className={`flex flex-col items-center gap-1.5 py-4 rounded-2xl text-[11px] font-black transition-all ${
                  enabled ? 'bg-white/10 hover:bg-white/20 active:scale-95' : 'bg-white/5 text-white/60 hover:bg-white/10'
                }`}
              >
                {busy === type ? <ArrowPathIcon className="h-6 w-6 animate-spin" /> : <Icon className="h-6 w-6" />}
                <span>{TYPE_LABEL[type]}</span>
                <span className="text-[8px] font-bold tracking-wider text-white/40" dir="ltr">{TYPE_TECH[type]}</span>
                {!enabled && <span className="text-[9px] text-clay/90">ترقية</span>}
              </button>
            );
          })}
        </div>
        {!hasAny && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/5 px-4 py-3">
            <p className="text-[11px] font-bold leading-relaxed text-white/60">
              القنوات دي بتربط Monarch بأنظمتك (واتساب، موقعك، أدواتك). مش متاحة في الباقة المجانية.
            </p>
            {onUpgrade && (
              <button
                onClick={onUpgrade}
                className="shrink-0 rounded-xl bg-clay px-4 py-2 text-[12px] font-black text-white transition-all hover:bg-clay-dark active:scale-95"
              >
                شوف الباقات
              </button>
            )}
          </div>
        )}
      </section>

      {error === 'plan_feature_unavailable' && (
        <div className="bg-clay/[0.07] border-4 border-clay/30 rounded-[1.5rem] p-5 text-xs font-black text-clay-dark">
          القناة دي مش متاحة في باقتك الحالية. رقّي الباقة من صفحة الأسعار.
        </div>
      )}
      {error === 'failed' && (
        <div className="bg-red-50 border-4 border-red-200 rounded-[1.5rem] p-5 text-xs font-black text-red-700">
          حصل خطأ. حاول تاني.
        </div>
      )}

      {created && (
        <section className="bg-emerald-50 border-4 border-emerald-200 rounded-[2rem] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-black text-emerald-900 text-sm">تم إنشاء قناة {TYPE_LABEL[created.type]}</h3>
            <button onClick={() => setCreated(null)} className="text-[10px] font-black text-emerald-700 hover:underline">إخفاء</button>
          </div>
          <p className="text-[11px] font-bold text-emerald-800/70 leading-relaxed">
            انسخ المفتاح الآن — مش هيظهر تاني. لو ضاع، احذف القناة واعمل واحدة جديدة.
          </p>

          {created.type === 'mcp' ? (
            <>
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">إعداد العميل (Claude Desktop / أي عميل MCP)</span>
                <CodeLine>{mcpSnippet}</CodeLine>
              </div>
              <div className="flex flex-wrap gap-2">
                <CopyButton value={created.secret ?? ''} label="نسخ المفتاح" />
                <CopyButton value={`${apiBaseUrl}/mcp`} label="نسخ الرابط" />
              </div>
              <div className="space-y-2 pt-2 border-t border-emerald-200">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">الأدوات المتاحة</span>
                <div className="flex flex-wrap gap-1.5">
                  {['brand.get', 'pricelist.search', 'doc.extract', 'doc.audit', 'doc.render', 'doc.list'].map((t) => (
                    <span key={t} className="text-[10px] font-mono bg-white px-2 py-1 rounded-lg text-emerald-800 border border-emerald-200">{t}</span>
                  ))}
                </div>
              </div>
            </>
          ) : created.type === 'telegram' ? (
            <>
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">عنوان الويب هوك (سجّله عند تليجرام)</span>
                <CodeLine>{`POST ${apiBaseUrl}/channels/telegram/${created.webhookSecret}`}</CodeLine>
              </div>
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">تسجيل الويب هوك</span>
                <CodeLine>{`curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \\
  -d "url=${apiBaseUrl}/channels/telegram/${created.webhookSecret}"`}</CodeLine>
              </div>
              <p className="text-[11px] font-bold text-emerald-800/70 leading-relaxed">
                العميل يكلّم البوت، والمساعد يرد ويعمل المستندات. الموافقة على الإرسال بترد بكلمة «نعم» في الشات.
              </p>
              <div className="flex flex-wrap gap-2">
                <CopyButton value={`${apiBaseUrl}/channels/telegram/${created.webhookSecret}`} label="نسخ رابط الويب هوك" />
              </div>
            </>
          ) : created.type === 'webhook' ? (
            <>
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">نقطة الاستقبال</span>
                <CodeLine>{`POST ${apiBaseUrl}/webhooks/${created.source}`}</CodeLine>
              </div>
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">توقيع الطلب (HMAC-SHA256 على الجسم الخام)</span>
                <CodeLine>{`sig=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac '${created.secret}' | awk '{print $2}')
curl -X POST ${apiBaseUrl}/webhooks/${created.source} \\
  -H "X-Monarch-Signature: $sig" \\
  -H 'Content-Type: application/json' \\
  -d "$BODY"`}</CodeLine>
              </div>
              <div className="flex flex-wrap gap-2">
                <CopyButton value={created.secret ?? ''} label="نسخ المفتاح" />
                <CopyButton value={`${apiBaseUrl}/webhooks/${created.source}`} label="نسخ الرابط" />
              </div>
            </>
          ) : (
            <>
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800/60">رابط واتساب</span>
                <div className="flex gap-2">
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="201234567890"
                    dir="ltr"
                    className="flex-1 p-3 bg-white rounded-xl border-2 border-emerald-200 text-sm font-bold outline-none focus:border-emerald-500"
                  />
                  <button onClick={() => void makeWaLink()} className="bg-emerald-600 text-white text-xs font-black px-4 rounded-xl hover:bg-emerald-700 transition-all">توليد</button>
                </div>
                {waUrl && (
                  <div className="space-y-2">
                    <CodeLine>{waUrl}</CodeLine>
                    <div className="flex gap-2">
                      <CopyButton value={waUrl} label="نسخ الرابط" />
                      <a href={waUrl} target="_blank" rel="noreferrer" className="text-[10px] font-black px-3 py-2 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition-all">فتح واتساب</a>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2 pt-2 border-t border-emerald-200">
                <CopyButton value={created.secret ?? ''} label="نسخ المفتاح" />
              </div>
            </>
          )}
        </section>
      )}

      <section className="space-y-4">
        <div className="flex justify-between items-center px-2">
          <h3 className="font-black text-ink text-sm uppercase tracking-widest">القنوات النشطة</h3>
          <button onClick={() => void refresh()} className="text-[10px] font-black text-clay hover:underline flex items-center gap-1">
            <ArrowPathIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> تحديث
          </button>
        </div>

        {loading && channels.length === 0 && (
          <div className="text-center py-16 text-[#cdc9be] text-sm font-black bg-paper-rail rounded-[2rem] border-4 border-dashed border-[#E5E0D6]">جارٍ التحميل…</div>
        )}
        {!loading && channels.length === 0 && (
          <div className="text-center py-16 text-[#cdc9be] text-sm font-black bg-paper-rail rounded-[2rem] border-4 border-dashed border-[#E5E0D6]">
            مفيش قنوات بعد — ابدأ من فوق
          </div>
        )}

        {channels.map((ch) => {
          const Icon = TYPE_ICON[ch.type];
          return (
            <div key={ch.id} className="p-5 rounded-[1.5rem] border-4 border-[#E5E0D6] bg-white flex flex-col gap-3">
              <div className="flex justify-between items-start">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-ink text-white flex items-center justify-center"><Icon className="h-6 w-6" /></div>
                  <div>
                    <p className="font-black text-ink text-sm">{ch.label || TYPE_LABEL[ch.type]}</p>
                    <p className="text-[10px] font-mono text-ink-faint mt-0.5" dir="ltr">{ch.source}</p>
                  </div>
                </div>
                <button onClick={() => void remove(ch.id)} className="text-red-300 hover:text-red-600 p-2 rounded-full hover:bg-red-50 transition-all">
                  <TrashIcon className="h-5 w-5" />
                </button>
              </div>
              <div className="flex justify-between items-center border-t border-[#E5E0D6] pt-3">
                <span className={`text-[10px] font-black px-3 py-1 rounded-full ${ch.enabled ? 'text-emerald-700 bg-emerald-100' : 'text-ink-faint bg-paper-bubble'}`}>
                  {ch.enabled ? 'نشطة' : 'متوقفة'}
                </span>
                <span className="text-[10px] font-black text-ink-faint">
                  {ch.lastUsedAt ? `آخر استخدام ${new Date(ch.lastUsedAt).toLocaleDateString()}` : 'لم تُستخدم بعد'}
                </span>
              </div>
            </div>
          );
        })}
      </section>

      <section className="bg-paper-rail rounded-[1.5rem] p-5 space-y-2">
        <h4 className="text-[10px] font-black uppercase tracking-widest text-ink-faint flex items-center gap-2">
          <PlusIcon className="h-4 w-4" />إزاي بتشتغل؟
        </h4>
        <p className="text-[11px] font-bold text-ink-faint leading-relaxed">
          أي طلب داخل من قناة بيمر بنفس المسار: استخراج ← حساب ← مراجعة ← مستند بهوية شركتك.
          مفيش مستند بيخرج من غير verdict، ومفيش رقم بيتحسب بالـ AI.
        </p>
      </section>
    </div>
  );
}
