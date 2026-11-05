import React, { useCallback, useEffect, useState } from 'react';
import {
  billingInfo,
  createPaymentRequest,
  listPaymentRequests,
  redeemCode,
  submitPaymentProof,
  ApiError,
  type BillingInfo,
  type PaymentRequest,
} from '../services/apiClient';
import {
  BanknotesIcon, ClipboardDocumentIcon, ClipboardDocumentCheckIcon, EnvelopeIcon,
  TicketIcon, CheckCircleIcon, ClockIcon, XCircleIcon,
} from '@heroicons/react/24/outline';

interface Props {
  /** Current plan id, so the panel can show what is active. */
  currentPlan: string;
  /** Called after a plan is activated, so the shell can refresh `/me`. */
  onPlanChanged?: () => void;
}

const STATUS_STYLE: Record<PaymentRequest['status'], { label: string; className: string; Icon: React.ComponentType<{ className?: string }> }> = {
  pending: { label: 'بانتظار المراجعة', className: 'bg-amber-100 text-amber-800', Icon: ClockIcon },
  approved: { label: 'تم التفعيل', className: 'bg-emerald-100 text-emerald-800', Icon: CheckCircleIcon },
  rejected: { label: 'مرفوض', className: 'bg-rose-100 text-rose-800', Icon: XCircleIcon },
  cancelled: { label: 'ملغي', className: 'bg-slate-100 text-slate-600', Icon: XCircleIcon },
};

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
      className="shrink-0 flex items-center gap-1.5 text-[10px] font-black px-3 py-2 rounded-xl bg-slate-900 text-white hover:bg-slate-700 transition-all active:scale-95"
    >
      {copied ? <ClipboardDocumentCheckIcon className="h-4 w-4 text-emerald-400" /> : <ClipboardDocumentIcon className="h-4 w-4" />}
      {copied ? 'تم النسخ' : label}
    </button>
  );
}

export default function BillingPanel({ currentPlan, onPlanChanged }: Props) {
  const [info, setInfo] = useState<BillingInfo | null>(null);
  const [requests, setRequests] = useState<PaymentRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The freshly created claim, shown with the IPA and reference to pay against. */
  const [claim, setClaim] = useState<PaymentRequest | null>(null);
  const [payerName, setPayerName] = useState('');
  const [payerIpa, setPayerIpa] = useState('');
  const [proofNote, setProofNote] = useState('');
  const [code, setCode] = useState('');
  const [flash, setFlash] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [billing, list] = await Promise.all([billingInfo(), listPaymentRequests()]);
      setInfo(billing);
      setRequests(list.requests);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل تحميل بيانات الدفع');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const startPayment = async (planId: 'pro' | 'agency') => {
    setBusy(true);
    setError(null);
    try {
      const res = await createPaymentRequest(planId);
      setClaim(res.request);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'تعذر إنشاء طلب الدفع');
    } finally {
      setBusy(false);
    }
  };

  const sendProof = async () => {
    if (!claim) return;
    setBusy(true);
    setError(null);
    try {
      await submitPaymentProof(claim.id, { payerName, payerIpa, proofNote });
      setFlash('تم إرسال إثبات الدفع. هنراجعه ونفعّل الباقة.');
      setClaim(null);
      setPayerName('');
      setPayerIpa('');
      setProofNote('');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إرسال الإثبات');
    } finally {
      setBusy(false);
    }
  };

  const applyCode = async () => {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await redeemCode(code.trim());
      setFlash(`تم تفعيل باقة ${res.planId}${res.expiresAt ? ` حتى ${res.expiresAt.slice(0, 10)}` : ''}.`);
      setCode('');
      await refresh();
      onPlanChanged?.();
    } catch (e) {
      const message =
        e instanceof ApiError && e.message === 'code_not_found'
          ? 'الكود غير صحيح'
          : e instanceof ApiError && e.message === 'code_exhausted'
            ? 'الكود مستخدم بالكامل'
            : e instanceof ApiError && e.message === 'code_expired'
              ? 'انتهت صلاحية الكود'
              : 'تعذر تفعيل الكود';
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-6 text-sm text-slate-500">جارٍ التحميل…</div>;

  return (
    <div className="space-y-6" dir="rtl">
      <div className="flex items-center gap-3">
        <BanknotesIcon className="h-6 w-6 text-indigo-600" />
        <h2 className="text-lg font-black text-slate-900">الباقة والدفع</h2>
        <span className="text-[10px] font-black px-3 py-1 rounded-full bg-indigo-50 text-indigo-700">
          الحالية: {currentPlan}
        </span>
      </div>

      {error && (
        <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-3">{error}</div>
      )}
      {flash && (
        <div className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-3">{flash}</div>
      )}

      {/* InstaPay: local customers pay by push transfer to the platform IPA. */}
      <section className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <span className="text-sm font-black text-slate-900">الدفع بـ InstaPay</span>
          <span className="text-[10px] font-bold text-slate-500">للعملاء داخل مصر</span>
        </div>

        {!claim ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(info?.plans ?? [])
              .filter((p) => p.id !== 'free')
              .map((p) => (
                <div key={p.id} className="border border-slate-200 rounded-2xl p-4 flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="font-black text-slate-900">{p.name}</span>
                    <span className="text-sm font-black text-indigo-700">{p.priceMonthlyEgp} ج.م</span>
                  </div>
                  {p.tagline && <p className="text-[11px] text-slate-500">{p.tagline}</p>}
                  <button
                    onClick={() => void startPayment(p.id as 'pro' | 'agency')}
                    disabled={busy}
                    className="mt-auto bg-slate-900 text-white text-xs font-black py-2.5 rounded-xl hover:bg-slate-700 disabled:opacity-40 transition-all"
                  >
                    ادفع لتفعيل {p.name}
                  </button>
                </div>
              ))}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="bg-slate-50 rounded-2xl p-4 space-y-2">
              <p className="text-[11px] text-slate-500">
                حوّل المبلغ من تطبيق بنكك إلى العنوان التالي، واكتب المرجع في خانة الملاحظات.
              </p>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[10px] font-bold text-slate-500">عنوان الدفع (IPA)</div>
                  <div className="font-black text-slate-900" dir="ltr">{info?.instapayIpa || '—'}</div>
                </div>
                {info?.instapayIpa && <CopyButton value={info.instapayIpa} />}
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[10px] font-bold text-slate-500">المرجع (في الملاحظات)</div>
                  <div className="font-black text-slate-900" dir="ltr">{claim.reference}</div>
                </div>
                <CopyButton value={claim.reference} />
              </div>
              <div className="text-[11px] font-bold text-slate-700">
                المبلغ: {claim.amount} {claim.currency} — باقة {claim.planId}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                value={payerName}
                onChange={(e) => setPayerName(e.target.value)}
                placeholder="اسم المُحوِّل"
                className="border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
              />
              <input
                value={payerIpa}
                onChange={(e) => setPayerIpa(e.target.value)}
                placeholder="عنوان المُحوِّل (IPA)"
                dir="ltr"
                className="border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
              />
            </div>
            <textarea
              value={proofNote}
              onChange={(e) => setProofNote(e.target.value)}
              placeholder="ملاحظة (رقم العملية، وقت التحويل…)"
              rows={2}
              className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
            />
            <div className="flex gap-2">
              <button
                onClick={() => void sendProof()}
                disabled={busy}
                className="flex-1 bg-emerald-600 text-white text-sm font-black py-3 rounded-xl hover:bg-emerald-700 disabled:opacity-40 transition-all"
              >
                أرسلت التحويل — إرسال الإثبات
              </button>
              <button
                onClick={() => setClaim(null)}
                className="px-4 bg-slate-100 text-slate-700 text-sm font-black rounded-xl hover:bg-slate-200 transition-all"
              >
                إلغاء
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Redeem a code the team issued after receiving payment. */}
      <section className="bg-white rounded-3xl border border-slate-200 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <TicketIcon className="h-5 w-5 text-indigo-600" />
          <span className="text-sm font-black text-slate-900">كود تفعيل</span>
        </div>
        <p className="text-[11px] text-slate-500">لو استلمت كود من الفريق، اكتبه هنا لتفعيل الباقة فوراً.</p>
        <div className="flex gap-2">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="XXXX-XXXX-XXXX"
            dir="ltr"
            className="flex-1 border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-black tracking-widest"
          />
          <button
            onClick={() => void applyCode()}
            disabled={busy || !code.trim()}
            className="bg-indigo-600 text-white text-sm font-black px-5 rounded-xl hover:bg-indigo-700 disabled:opacity-40 transition-all"
          >
            تفعيل
          </button>
        </div>
      </section>

      {/* Everyone else: not self-serve. They ask the team for the Plus plan. */}
      <section className="bg-slate-900 text-white rounded-3xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <EnvelopeIcon className="h-5 w-5 text-amber-400" />
          <span className="text-sm font-black">
            خارج مصر؟ تواصل مع الفريق لتفعيل خطة {info?.foreignPlanName ?? 'Plus'}
          </span>
        </div>
        <p className="text-[11px] text-slate-300">
          {info?.foreignNote ?? 'InstaPay متاح داخل مصر فقط. للدفع الدولي كلّمنا وهنفعّل خطتك يدوياً.'}
        </p>
        <div className="flex flex-wrap gap-2">
          {(info?.contact?.links ?? [])
            .filter((l) => l.kind !== 'inapp')
            .map((l) => (
              <a
                key={l.kind}
                href={l.href}
                target={l.kind === 'whatsapp' ? '_blank' : undefined}
                rel="noreferrer"
                className="text-[11px] font-black px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 transition-all"
                dir="ltr"
              >
                {l.label}
              </a>
            ))}
        </div>
        {info?.contact?.hours && (
          <div className="text-[10px] text-slate-400">ساعات الرد: {info.contact.hours}</div>
        )}
        <p className="text-[10px] text-slate-400">
          أو راسلنا من داخل المنصة من تبويب «تواصل معنا» — الرسالة بتوصل للفريق وليها متابعة.
        </p>
      </section>

      {/* Payment history, so the customer can see what is pending. */}
      {requests.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-black text-slate-900">سجل المدفوعات</h3>
          <div className="space-y-2">
            {requests.map((r) => {
              const s = STATUS_STYLE[r.status];
              return (
                <div key={r.id} className="flex items-center justify-between bg-white border border-slate-200 rounded-2xl px-4 py-3">
                  <div className="flex items-center gap-3">
                    <s.Icon className="h-5 w-5 text-slate-400" />
                    <div>
                      <div className="text-xs font-black text-slate-900" dir="ltr">{r.reference}</div>
                      <div className="text-[10px] text-slate-500">
                        {r.amount} {r.currency} — {new Date(r.createdAt).toLocaleDateString('ar-EG')}
                      </div>
                    </div>
                  </div>
                  <span className={`text-[10px] font-black px-3 py-1 rounded-full ${s.className}`}>{s.label}</span>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
