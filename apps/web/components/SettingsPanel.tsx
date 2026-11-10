import React, { useEffect, useState } from 'react';
import {
  ShieldCheckIcon,
  ChatBubbleLeftRightIcon,
  SwatchIcon,
  UserCircleIcon,
  ArrowPathIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import type { SessionUser } from '../services/apiClient';
import type { AppSection } from './AppShell';

const PREFS_KEY = 'monarch.prefs';

export interface Prefs {
  language: 'ar' | 'en';
  currency: string;
  taxRate: number;
  replyStyle: 'concise' | 'detailed';
  rememberClients: boolean;
  rememberPrices: boolean;
}

const DEFAULT_PREFS: Prefs = {
  language: 'ar',
  currency: 'EGP',
  taxRate: 14,
  replyStyle: 'concise',
  rememberClients: true,
  rememberPrices: true,
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

function Card({ title, icon: Icon, children }: { title: string; icon: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-[#E5E0D6] bg-paper-card p-5">
      <h3 className="mb-3 flex items-center gap-2 text-[13px] font-bold uppercase tracking-widest text-ink-muted">
        <Icon className="h-4 w-4 text-clay" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2.5">
      <span className="leading-tight">
        <span className="block text-[14px] font-semibold text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-[12px] text-ink-faint">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? 'bg-clay' : 'bg-[#cdc6b6]'}`}
      >
        <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${checked ? 'right-0.5' : 'right-[22px]'}`} />
      </button>
    </label>
  );
}

/**
 * Settings surface. Preferences that only affect this browser live in
 * localStorage; anything that must hold across devices is noted as server-side
 * rather than silently faked.
 */
export function SettingsPanel({
  section,
  session,
  onLogout,
  onReopenBrand,
}: {
  section: AppSection;
  session: SessionUser;
  onLogout: () => void;
  onReopenBrand: () => void;
}) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setPrefs(loadPrefs());
  }, []);

  const update = (patch: Partial<Prefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1500);
  };

  if (section === 'account') {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-4 lg:p-8">
        <h2 className="flex items-center gap-2 font-serif text-2xl text-ink"><UserCircleIcon className="h-6 w-6 text-clay" /> الحساب</h2>
        <Card title="بيانات الحساب" icon={UserCircleIcon}>
          <dl className="space-y-2 text-[14px]">
            <div className="flex justify-between gap-4"><dt className="text-ink-faint">البريد</dt><dd className="font-semibold text-ink" dir="ltr">{session.email}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-faint">الشركة</dt><dd className="font-semibold text-ink">{session.org_name}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-faint">الدور</dt><dd className="font-semibold text-ink">{session.role === 'owner' ? 'مالك' : 'عضو'}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-faint">الباقة</dt><dd className="font-semibold text-ink">{session.planDetail?.name ?? session.plan}</dd></div>
          </dl>
        </Card>
        <Card title="هوية الشركة" icon={SwatchIcon}>
          <p className="mb-3 text-[13px] text-ink-faint">اللوجو والألوان والخطوط اللي بتظهر على كل مستند.</p>
          <button type="button" onClick={onReopenBrand} className="rounded-xl bg-clay px-4 py-2.5 text-[13px] font-bold text-white hover:bg-clay-dark">
            تعديل الهوية
          </button>
        </Card>
        <Card title="الجلسة" icon={ShieldCheckIcon}>
          <button type="button" onClick={onLogout} className="rounded-xl border border-[#E5E0D6] px-4 py-2.5 text-[13px] font-bold text-ink-muted hover:bg-paper-bubble">
            تسجيل الخروج
          </button>
        </Card>
      </div>
    );
  }

  if (section === 'memory') {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-4 lg:p-8">
        <h2 className="flex items-center gap-2 font-serif text-2xl text-ink"><ChatBubbleLeftRightIcon className="h-6 w-6 text-clay" /> الذاكرة</h2>
        <Card title="اللي Monarch بيفتكره" icon={ChatBubbleLeftRightIcon}>
          <p className="mb-2 text-[13px] leading-relaxed text-ink-faint">
            الذاكرة هي بيانات شغلك نفسها: العملاء، بنود قائمة الأسعار، والمستندات السابقة. مفيش ذاكرة خفية عن المحادثة.
          </p>
          <Toggle checked={prefs.rememberClients} onChange={(v) => update({ rememberClients: v })} label="افتكر العملاء" hint="Monarch يقترح العميل المحفوظ لما تطلب مستند جديد." />
          <Toggle checked={prefs.rememberPrices} onChange={(v) => update({ rememberPrices: v })} label="راجع الأسعار من قائمة الأسعار" hint="ينبّهك لو السعر اختلف عن قائمة الأسعار أو عرض سابق." />
        </Card>
        <Card title="المحادثات" icon={ChatBubbleLeftRightIcon}>
          <p className="text-[13px] text-ink-faint">المحادثات محفوظة في حساب شركتك. حذف مساحة العمل بيحذفها مع باقي البيانات.</p>
        </Card>
      </div>
    );
  }

  if (section === 'privacy') {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-4 lg:p-8">
        <h2 className="flex items-center gap-2 font-serif text-2xl text-ink"><ShieldCheckIcon className="h-6 w-6 text-clay" /> الخصوصية</h2>
        <Card title="عزل البيانات" icon={ShieldCheckIcon}>
          <p className="text-[13px] leading-relaxed text-ink-faint">
            كل استعلام بيتم باسم شركتك، وقاعدة البيانات نفسها بترفض أي صف خارج شركتك (Row-Level Security). المستندات واللوجو والمحادثات مش بتتشارك بين الشركات.
          </p>
        </Card>
        <Card title="النماذج والاستخراج" icon={ShieldCheckIcon}>
          <p className="text-[13px] leading-relaxed text-ink-faint">
            النص اللي بتكتبه بيتحوّل لهيكل JSON، والأرقام بتتحسب بالكود مش بالنموذج. محتوى المستند مش بيُستخدم لتدريب نماذج.
          </p>
        </Card>
        <Card title="حذف البيانات" icon={TrashIcon}>
          <p className="text-[13px] text-ink-faint">لطلب حذف مساحة العمل وكل مستنداتها، كلّمنا من صفحة «تواصل معنا».</p>
        </Card>
      </div>
    );
  }

  // personalization
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 lg:p-8">
      <h2 className="flex items-center gap-2 font-serif text-2xl text-ink"><SwatchIcon className="h-6 w-6 text-clay" /> التخصيص</h2>
      {saved && <p className="flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700"><ArrowPathIcon className="h-3.5 w-3.5" /> تم الحفظ</p>}
      <Card title="الافتراضيات" icon={SwatchIcon}>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1.5">
            <span className="text-[12px] font-bold text-ink-faint">اللغة</span>
            <select value={prefs.language} onChange={(e) => update({ language: e.target.value as Prefs['language'] })} className="w-full rounded-xl border border-[#E5E0D6] bg-white px-3 py-2.5 text-[14px] font-semibold text-ink outline-none">
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          </label>
          <label className="space-y-1.5">
            <span className="text-[12px] font-bold text-ink-faint">العملة</span>
            <select value={prefs.currency} onChange={(e) => update({ currency: e.target.value })} className="w-full rounded-xl border border-[#E5E0D6] bg-white px-3 py-2.5 text-[14px] font-semibold text-ink outline-none">
              <option value="EGP">جنيه مصري</option>
              <option value="SAR">ريال سعودي</option>
              <option value="AED">درهم إماراتي</option>
              <option value="USD">دولار</option>
            </select>
          </label>
          <label className="space-y-1.5">
            <span className="text-[12px] font-bold text-ink-faint">نسبة الضريبة %</span>
            <input type="number" value={prefs.taxRate} onChange={(e) => update({ taxRate: Number(e.target.value) })} className="w-full rounded-xl border border-[#E5E0D6] bg-white px-3 py-2.5 text-[14px] font-semibold text-ink outline-none" />
          </label>
          <label className="space-y-1.5">
            <span className="text-[12px] font-bold text-ink-faint">أسلوب الرد</span>
            <select value={prefs.replyStyle} onChange={(e) => update({ replyStyle: e.target.value as Prefs['replyStyle'] })} className="w-full rounded-xl border border-[#E5E0D6] bg-white px-3 py-2.5 text-[14px] font-semibold text-ink outline-none">
              <option value="concise">مختصر</option>
              <option value="detailed">مفصّل</option>
            </select>
          </label>
        </div>
      </Card>
    </div>
  );
}

export default SettingsPanel;
