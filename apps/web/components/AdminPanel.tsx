import React, { useCallback, useEffect, useState } from 'react';
import {
  adminApprovePayment,
  adminBroadcast,
  adminCodes,
  adminCreateCode,
  adminDisableCode,
  adminOrgs,
  adminPayments,
  adminRejectPayment,
  adminReplySupport,
  adminSaveSettings,
  adminSetOrgPlan,
  adminSetUserAdmin,
  adminSettings,
  adminStats,
  adminSupportStatus,
  adminSupportThread,
  adminSupportThreads,
  adminUsers,
  ApiError,
  type AdminOrg,
  type AdminStats,
  type AdminUser,
  type PaymentRequest,
  type RedeemCodeRecord,
  type SupportMessage,
  type SupportThread,
} from '../services/apiClient';
import {
  BanknotesIcon, BuildingOffice2Icon, ClipboardDocumentIcon, ClipboardDocumentCheckIcon,
  MegaphoneIcon, TicketIcon, UserGroupIcon, WrenchScrewdriverIcon, CheckIcon, XMarkIcon,
  ArrowPathIcon, ChatBubbleLeftRightIcon,
} from '@heroicons/react/24/outline';

type Tab = 'overview' | 'orgs' | 'users' | 'payments' | 'codes' | 'support' | 'settings';

const TABS: { id: Tab; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'overview', label: 'نظرة عامة', Icon: BanknotesIcon },
  { id: 'orgs', label: 'الشركات', Icon: BuildingOffice2Icon },
  { id: 'users', label: 'المستخدمون', Icon: UserGroupIcon },
  { id: 'payments', label: 'المدفوعات', Icon: BanknotesIcon },
  { id: 'codes', label: 'أكواد التفعيل', Icon: TicketIcon },
  { id: 'support', label: 'الدعم', Icon: ChatBubbleLeftRightIcon },
  { id: 'settings', label: 'الإعدادات', Icon: WrenchScrewdriverIcon },
];

function CopyButton({ value }: { value: string }) {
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
      className="flex items-center gap-1 text-[10px] font-black px-2.5 py-1.5 rounded-lg bg-slate-900 text-white hover:bg-slate-700"
    >
      {copied ? <ClipboardDocumentCheckIcon className="h-3.5 w-3.5 text-emerald-400" /> : <ClipboardDocumentIcon className="h-3.5 w-3.5" />}
      {copied ? 'تم' : 'نسخ'}
    </button>
  );
}

/**
 * The platform owner's console: every org, user, payment, code, and setting in
 * the system. Rendered only when `/me` reports `isPlatformAdmin`, but the API
 * enforces the same check, so hiding the tab is convenience, not security.
 */
export default function AdminPanel() {
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-5" dir="rtl">
      <div className="flex items-center gap-3">
        <span className="text-lg font-black text-slate-900">لوحة مالك المنصة</span>
        <span className="text-[10px] font-black px-3 py-1 rounded-full bg-rose-100 text-rose-700">SUPER ADMIN</span>
      </div>

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setTab(t.id);
              setError(null);
            }}
            className={`flex items-center gap-1.5 text-xs font-black px-4 py-2 rounded-xl transition-all ${
              tab === t.id ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <t.Icon className="h-4 w-4" />
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-4 py-3">{error}</div>
      )}

      {tab === 'overview' && <Overview onError={setError} />}
      {tab === 'orgs' && <Orgs onError={setError} />}
      {tab === 'users' && <Users onError={setError} />}
      {tab === 'payments' && <Payments onError={setError} />}
      {tab === 'codes' && <Codes onError={setError} />}
      {tab === 'support' && <Support onError={setError} />}
      {tab === 'settings' && <Settings onError={setError} />}
    </div>
  );
}

function Overview({ onError }: { onError: (e: string | null) => void }) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  useEffect(() => {
    adminStats().then(setStats).catch((e) => onError(e instanceof Error ? e.message : 'فشل التحميل'));
  }, [onError]);
  if (!stats) return <div className="text-sm text-slate-500">جارٍ التحميل…</div>;

  const cards = [
    { label: 'الشركات', value: stats.orgs },
    { label: 'المستخدمون', value: stats.users },
    { label: 'المستندات', value: stats.documents },
    { label: 'مدفوعات معلّقة', value: stats.pendingPayments },
    { label: 'أكواد فعّالة', value: stats.activeCodes },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {cards.map((c) => (
          <div key={c.label} className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="text-2xl font-black text-slate-900">{c.value}</div>
            <div className="text-[10px] font-bold text-slate-500 mt-1">{c.label}</div>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-black text-slate-900 mb-2">التوزيع حسب الباقة</div>
          {stats.byPlan.map((p) => (
            <div key={p.plan} className="flex justify-between text-xs py-1">
              <span className="font-bold text-slate-600">{p.plan}</span>
              <span className="font-black text-slate-900">{p.count}</span>
            </div>
          ))}
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="text-xs font-black text-slate-900 mb-2">الإيرادات المعلّقة/المؤكدة</div>
          {stats.revenue.length === 0 ? (
            <div className="text-xs text-slate-400">لا توجد مدفوعات مؤكدة بعد</div>
          ) : (
            stats.revenue.map((r) => (
              <div key={r.currency} className="flex justify-between text-xs py-1">
                <span className="font-bold text-slate-600">{r.currency}</span>
                <span className="font-black text-slate-900">{r.total.toLocaleString('ar-EG')}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function Orgs({ onError }: { onError: (e: string | null) => void }) {
  const [orgs, setOrgs] = useState<AdminOrg[]>([]);
  const [q, setQ] = useState('');

  const load = useCallback(
    (query?: string) =>
      adminOrgs(query)
        .then((r) => setOrgs(r.orgs))
        .catch((e) => onError(e instanceof Error ? e.message : 'فشل التحميل')),
    [onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const changePlan = async (org: AdminOrg, planId: 'free' | 'pro' | 'agency') => {
    const days = planId === 'free' ? null : 30;
    await adminSetOrgPlan(org.id, planId, days);
    await load(q);
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void load(q)}
          placeholder="ابحث باسم الشركة…"
          className="flex-1 border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
        />
        <button onClick={() => void load(q)} className="px-4 bg-slate-900 text-white text-xs font-black rounded-xl">
          بحث
        </button>
      </div>
      {orgs.map((o) => (
        <div key={o.id} className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center gap-3 justify-between">
          <div>
            <div className="font-black text-slate-900 text-sm">{o.name}</div>
            <div className="text-[10px] text-slate-500">
              {o.users} مستخدم · {o.documents} مستند ·{' '}
              {o.plan_expires_at ? `حتى ${o.plan_expires_at.slice(0, 10)}` : 'بلا انتهاء'}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-black px-3 py-1 rounded-full bg-indigo-50 text-indigo-700">{o.plan}</span>
            <select
              value={o.plan}
              onChange={(e) => void changePlan(o, e.target.value as 'free' | 'pro' | 'agency')}
              className="text-xs font-bold border border-slate-200 rounded-lg px-2 py-1.5"
            >
              <option value="free">free</option>
              <option value="pro">pro</option>
              <option value="agency">agency</option>
            </select>
          </div>
        </div>
      ))}
      {orgs.length === 0 && <div className="text-sm text-slate-400">لا نتائج</div>}
    </div>
  );
}

function Users({ onError }: { onError: (e: string | null) => void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [q, setQ] = useState('');

  const load = useCallback(
    (query?: string) =>
      adminUsers(query)
        .then((r) => setUsers(r.users))
        .catch((e) => onError(e instanceof Error ? e.message : 'فشل التحميل')),
    [onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (u: AdminUser) => {
    try {
      await adminSetUserAdmin(u.id, !u.is_platform_admin);
      await load(q);
    } catch (e) {
      onError(e instanceof ApiError && e.message === 'last_owner' ? 'لا يمكن إزالة آخر مالك للمنصة' : 'فشل التحديث');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void load(q)}
          placeholder="ابحث بالبريد…"
          dir="ltr"
          className="flex-1 border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
        />
        <button onClick={() => void load(q)} className="px-4 bg-slate-900 text-white text-xs font-black rounded-xl">
          بحث
        </button>
      </div>
      {users.map((u) => (
        <div key={u.id} className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center gap-3 justify-between">
          <div>
            <div className="font-black text-slate-900 text-sm" dir="ltr">{u.email}</div>
            <div className="text-[10px] text-slate-500">{u.org_name} · {u.role}</div>
          </div>
          <button
            onClick={() => void toggle(u)}
            className={`text-[10px] font-black px-3 py-1.5 rounded-xl transition-all ${
              u.is_platform_admin ? 'bg-rose-100 text-rose-700 hover:bg-rose-200' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {u.is_platform_admin ? 'إزالة صلاحية المالك' : 'ترقية لمالك المنصة'}
          </button>
        </div>
      ))}
    </div>
  );
}

function Payments({ onError }: { onError: (e: string | null) => void }) {
  const [payments, setPayments] = useState<(PaymentRequest & { org_name?: string; orgName?: string })[]>([]);
  const [status, setStatus] = useState('pending');

  const load = useCallback(
    (s: string) =>
      adminPayments(s)
        .then((r) => setPayments(r.payments))
        .catch((e) => onError(e instanceof Error ? e.message : 'فشل التحميل')),
    [onError],
  );
  useEffect(() => {
    void load(status);
  }, [load, status]);

  const act = async (id: string, approve: boolean) => {
    if (approve) await adminApprovePayment(id);
    else await adminRejectPayment(id);
    await load(status);
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {['pending', 'approved', 'rejected'].map((s) => (
          <button
            key={s}
            onClick={() => setStatus(s)}
            className={`text-[10px] font-black px-3 py-1.5 rounded-xl ${status === s ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
          >
            {s}
          </button>
        ))}
      </div>
      {payments.map((p) => (
        <div key={p.id} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-black text-slate-900 text-sm" dir="ltr">{p.reference}</div>
              <div className="text-[10px] text-slate-500">
                {p.org_name ?? p.orgName} · {p.amount} {p.currency} · باقة {p.planId}
              </div>
            </div>
            {p.status === 'pending' && (
              <div className="flex gap-2">
                <button onClick={() => void act(p.id, true)} className="flex items-center gap-1 text-[10px] font-black px-3 py-1.5 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700">
                  <CheckIcon className="h-3.5 w-3.5" /> تأكيد وتفعيل
                </button>
                <button onClick={() => void act(p.id, false)} className="flex items-center gap-1 text-[10px] font-black px-3 py-1.5 rounded-xl bg-rose-600 text-white hover:bg-rose-700">
                  <XMarkIcon className="h-3.5 w-3.5" /> رفض
                </button>
              </div>
            )}
          </div>
          {(p.payerName || p.payerIpa || p.proofNote) && (
            <div className="text-[10px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2">
              {p.payerName && <span>المُحوِّل: {p.payerName} </span>}
              {p.payerIpa && <span dir="ltr">({p.payerIpa}) </span>}
              {p.proofNote && <div>{p.proofNote}</div>}
            </div>
          )}
        </div>
      ))}
      {payments.length === 0 && <div className="text-sm text-slate-400">لا توجد مدفوعات في هذه الحالة</div>}
    </div>
  );
}

function Codes({ onError }: { onError: (e: string | null) => void }) {
  const [codes, setCodes] = useState<RedeemCodeRecord[]>([]);
  const [planId, setPlanId] = useState<'pro' | 'agency'>('pro');
  const [durationDays, setDurationDays] = useState(30);
  const [maxUses, setMaxUses] = useState(1);
  const [note, setNote] = useState('');
  /** The plaintext of the most recently minted code — shown once. */
  const [minted, setMinted] = useState<string | null>(null);

  const load = useCallback(
    () => adminCodes().then((r) => setCodes(r.codes)).catch((e) => onError(e instanceof Error ? e.message : 'فشل التحميل')),
    [onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    try {
      const res = await adminCreateCode({ planId, durationDays, maxUses, note });
      setMinted(res.code);
      setNote('');
      await load();
    } catch {
      onError('تعذر إنشاء الكود');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
        <div className="text-sm font-black text-slate-900">إنشاء كود تفعيل</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <select value={planId} onChange={(e) => setPlanId(e.target.value as 'pro' | 'agency')} className="border border-slate-200 rounded-xl px-3 py-2 text-sm">
            <option value="pro">pro</option>
            <option value="agency">agency</option>
          </select>
          <input type="number" value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))} className="border border-slate-200 rounded-xl px-3 py-2 text-sm" placeholder="أيام" />
          <input type="number" value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} className="border border-slate-200 rounded-xl px-3 py-2 text-sm" placeholder="عدد الاستخدامات" />
          <input value={note} onChange={(e) => setNote(e.target.value)} className="border border-slate-200 rounded-xl px-3 py-2 text-sm" placeholder="ملاحظة" />
        </div>
        <button onClick={() => void create()} className="bg-slate-900 text-white text-xs font-black px-5 py-2.5 rounded-xl hover:bg-slate-700">
          إنشاء
        </button>
        {minted && (
          <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
            <div>
              <div className="text-[10px] font-bold text-emerald-700">الكود (يظهر مرة واحدة)</div>
              <div className="font-black text-emerald-900 tracking-widest" dir="ltr">{minted}</div>
            </div>
            <CopyButton value={minted} />
          </div>
        )}
      </div>

      {codes.map((c) => (
        <div key={c.id} className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center gap-3 justify-between">
          <div>
            <div className="font-black text-slate-900 text-sm" dir="ltr">••••{c.codeHint}</div>
            <div className="text-[10px] text-slate-500">
              {c.planId} · {c.durationDays} يوم · استُخدم {c.usedCount}/{c.maxUses}
              {c.note ? ` · ${c.note}` : ''}
            </div>
          </div>
          <button
            onClick={() => void adminDisableCode(c.id, !c.disabled).then(load)}
            className={`text-[10px] font-black px-3 py-1.5 rounded-xl ${c.disabled ? 'bg-slate-100 text-slate-500' : 'bg-rose-100 text-rose-700'}`}
          >
            {c.disabled ? 'معطّل' : 'تعطيل'}
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * The support inbox from the team's side: every org's threads in one list, with
 * a reply box. A team reply notifies the org, so the customer hears back inside
 * the product instead of having to poll.
 */
function Support({ onError }: { onError: (e: string | null) => void }) {
  const [threads, setThreads] = useState<SupportThread[]>([]);
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const [open, setOpen] = useState<{ thread: SupportThread; messages: SupportMessage[] } | null>(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    (s: string) =>
      adminSupportThreads(s)
        .then((r) => setThreads(r.threads))
        .catch((e) => onError(e instanceof Error ? e.message : 'فشل تحميل المحادثات')),
    [onError],
  );
  useEffect(() => {
    void load(status);
  }, [load, status]);

  const openThread = async (id: string) => {
    try {
      setOpen(await adminSupportThread(id));
    } catch {
      onError('تعذر فتح المحادثة');
    }
  };

  const send = async () => {
    if (!open || !reply.trim()) return;
    setBusy(true);
    try {
      await adminReplySupport(open.thread.id, reply.trim());
      setReply('');
      await openThread(open.thread.id);
      await load(status);
    } catch {
      onError('تعذر إرسال الرد');
    } finally {
      setBusy(false);
    }
  };

  const close = async (id: string, next: 'open' | 'closed') => {
    await adminSupportStatus(id, next);
    setOpen(null);
    await load(status);
  };

  if (open) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
          <div>
            <div className="font-black text-slate-900 text-sm">{open.thread.subject}</div>
            <div className="text-[10px] text-slate-500">
              {open.thread.orgName ?? open.thread.orgId} · {open.thread.topic}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => void close(open.thread.id, open.thread.status === 'open' ? 'closed' : 'open')}
              className="text-[10px] font-black px-3 py-1.5 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200"
            >
              {open.thread.status === 'open' ? 'إغلاق' : 'إعادة فتح'}
            </button>
            <button onClick={() => setOpen(null)} className="text-[10px] font-black px-3 py-1.5 rounded-xl bg-slate-900 text-white">
              رجوع
            </button>
          </div>
        </div>
        <div className="p-4 space-y-3 max-h-80 overflow-y-auto">
          {open.messages.map((m) => (
            <div key={m.id} className={`flex ${m.authorKind === 'team' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
                  m.authorKind === 'team' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-800'
                }`}
              >
                {m.body}
                <div className={`text-[9px] mt-1 ${m.authorKind === 'team' ? 'text-indigo-200' : 'text-slate-400'}`}>
                  {m.authorName ?? (m.authorKind === 'team' ? 'الفريق' : 'العميل')} ·{' '}
                  {new Date(m.createdAt).toLocaleString('ar-EG')}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="flex gap-2 p-4 border-t border-slate-100">
          <input
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void send()}
            placeholder="اكتب رد الفريق…"
            className="flex-1 border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
          />
          <button
            onClick={() => void send()}
            disabled={busy || !reply.trim()}
            className="bg-indigo-600 text-white text-xs font-black px-5 rounded-xl hover:bg-indigo-700 disabled:opacity-40"
          >
            إرسال
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {(['open', 'closed'] as const).map((s) => (
          <button
            key={s}
            onClick={() => setStatus(s)}
            className={`text-[10px] font-black px-3 py-1.5 rounded-xl ${
              status === s ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'
            }`}
          >
            {s === 'open' ? 'مفتوحة' : 'مغلقة'}
          </button>
        ))}
      </div>
      {threads.map((t) => (
        <button
          key={t.id}
          onClick={() => void openThread(t.id)}
          className="w-full text-right bg-white border border-slate-200 rounded-2xl px-4 py-3 hover:border-indigo-300 transition-all"
        >
          <div className="flex items-center justify-between">
            <span className="font-black text-slate-900 text-sm">{t.subject}</span>
            <span className="text-[10px] text-slate-500">{t.messageCount ?? 0} رسالة</span>
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            {t.orgName ?? t.orgId} · {t.topic} · {new Date(t.lastMessageAt).toLocaleDateString('ar-EG')}
          </div>
        </button>
      ))}
      {threads.length === 0 && <div className="text-sm text-slate-400">لا توجد محادثات</div>}
    </div>
  );
}

function Settings({ onError }: { onError: (e: string | null) => void }) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    adminSettings().then((r) => setValues(r.settings)).catch((e) => onError(e instanceof Error ? e.message : 'فشل التحميل'));
  }, [onError]);

  const set = (k: string, v: unknown) => setValues((prev) => ({ ...prev, [k]: v }));

  const save = async () => {
    try {
      await adminSaveSettings(values);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch {
      onError('تعذر الحفظ');
    }
  };

  const fields: { key: string; label: string; dir?: 'ltr' }[] = [
    { key: 'instapay_ipa', label: 'عنوان InstaPay (IPA)', dir: 'ltr' },
    { key: 'support_email', label: 'بريد الدعم', dir: 'ltr' },
    { key: 'contact_whatsapp', label: 'واتساب التواصل', dir: 'ltr' },
    { key: 'contact_phone', label: 'هاتف التواصل', dir: 'ltr' },
    { key: 'support_hours', label: 'ساعات الرد' },
    { key: 'foreign_note', label: 'ملاحظة العملاء خارج مصر' },
  ];

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
      <div className="text-sm font-black text-slate-900">إعدادات المنصة</div>
      {fields.map((f) => (
        <label key={f.key} className="block">
          <span className="text-[10px] font-bold text-slate-500">{f.label}</span>
          <input
            value={String(values[f.key] ?? '')}
            onChange={(e) => set(f.key, e.target.value)}
            dir={f.dir}
            className="mt-1 w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm"
          />
        </label>
      ))}
      <div className="flex items-center gap-3">
        <button onClick={() => void save()} className="bg-slate-900 text-white text-xs font-black px-5 py-2.5 rounded-xl hover:bg-slate-700">
          حفظ
        </button>
        {saved && <span className="text-[11px] font-black text-emerald-600">تم الحفظ</span>}
      </div>

      <Broadcast onError={onError} />

      <button
        onClick={() => void fetch('/admin/maintenance/expire', { method: 'POST' })}
        className="flex items-center gap-1.5 text-[10px] font-black px-3 py-2 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200"
      >
        <ArrowPathIcon className="h-4 w-4" /> تشغيل تنقية الاشتراكات المنتهية
      </button>
    </div>
  );
}

function Broadcast({ onError }: { onError: (e: string | null) => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sent, setSent] = useState<number | null>(null);

  const send = async () => {
    try {
      const res = await adminBroadcast(title, body);
      setSent(res.sent);
      setTitle('');
      setBody('');
    } catch {
      onError('تعذر إرسال الإشعار');
    }
  };

  return (
    <div className="border-t border-slate-100 pt-3 space-y-2">
      <div className="flex items-center gap-2 text-xs font-black text-slate-900">
        <MegaphoneIcon className="h-4 w-4" /> إشعار جماعي لكل الشركات
      </div>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="العنوان" className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
      <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="النص" rows={2} className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
      <div className="flex items-center gap-3">
        <button onClick={() => void send()} disabled={!title.trim()} className="bg-indigo-600 text-white text-xs font-black px-5 py-2.5 rounded-xl hover:bg-indigo-700 disabled:opacity-40">
          إرسال
        </button>
        {sent !== null && <span className="text-[11px] font-black text-emerald-600">أُرسل إلى {sent} شركة</span>}
      </div>
    </div>
  );
}
