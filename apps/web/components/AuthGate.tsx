import React, { useState } from 'react';
import { SparklesIcon, ArrowPathIcon, EnvelopeIcon, LockClosedIcon, BuildingOffice2Icon, EyeIcon, EyeSlashIcon } from '@heroicons/react/24/outline';
import { login, register, setToken, ApiError } from '../services/apiClient';

type Mode = 'login' | 'register';

interface Props {
  onAuthenticated: () => void;
}

const MESSAGES: Record<string, string> = {
  invalid_credentials: 'البريد أو كلمة المرور غير صحيحة',
  email_taken: 'البريد الإلكتروني مستخدم بالفعل',
  invalid_input: 'تحقق من البيانات المُدخلة',
};

const FEATURES = [
  'مستندات بهوية شركتك، مش قالب عام',
  'الأرقام والضريبة بتتحسب بالكود، مش بالنموذج',
  'مراجعة قبل الإرسال: أسعار، متطلبات، وسجل العملاء',
];

/**
 * Entry gate, in the same paper-and-clay material as the app.
 *
 * A session is required before any document work — Monarch keeps documents on
 * the server, so there is no offline mode.
 */
export default function AuthGate({ onAuthenticated }: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [orgName, setOrgName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result =
        mode === 'register' ? await register(orgName, email, password) : await login(email, password);
      setToken(result.token);
      onAuthenticated();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'network';
      setError(MESSAGES[code] ?? (err instanceof Error ? err.message : 'تعذر الاتصال بالخادم'));
    } finally {
      setBusy(false);
    }
  };

  const field =
    'w-full rounded-2xl border border-[#E5E0D6] bg-white py-3.5 pr-11 pl-4 text-[15px] font-semibold text-ink outline-none transition-colors placeholder:font-normal placeholder:text-ink-faint focus:border-clay/60';

  return (
    <div className="min-h-[100dvh] bg-paper font-sans text-ink" dir="rtl">
      <div className="mx-auto grid min-h-[100dvh] w-full max-w-5xl items-center gap-10 px-5 py-10 lg:grid-cols-2 lg:gap-16">
        {/* Brand column */}
        <div className="hidden flex-col lg:flex">
          <div className="mb-8 flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-2xl bg-clay text-white">
              <SparklesIcon className="h-6 w-6" />
            </span>
            <span className="font-serif text-3xl tracking-tight text-ink">Monarch</span>
          </div>
          <h1 className="font-serif text-4xl leading-[1.3] text-ink">
            موظفك الذكي للمستندات.
            <br />
            <span className="text-clay">هويتك… أرقامك… مضمونة قبل الإرسال.</span>
          </h1>
          <ul className="mt-8 space-y-3">
            {FEATURES.map((f) => (
              <li key={f} className="flex items-start gap-3 text-[15px] text-ink-muted">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-clay" />
                {f}
              </li>
            ))}
          </ul>
        </div>

        {/* Form card */}
        <div className="mx-auto w-full max-w-md rounded-3xl border border-[#E5E0D6] bg-paper-card p-6 shadow-[0_24px_60px_-40px_rgba(26,26,24,.5)] lg:p-8">
          <div className="mb-6 flex items-center gap-2.5 lg:hidden">
            <span className="grid size-9 place-items-center rounded-xl bg-clay text-white">
              <SparklesIcon className="h-5 w-5" />
            </span>
            <span className="font-serif text-2xl text-ink">Monarch</span>
          </div>

          <h2 className="font-serif text-2xl text-ink">
            {mode === 'login' ? 'أهلاً بيك تاني' : 'ابدأ مع Monarch'}
          </h2>
          <p className="mt-1 text-[13px] text-ink-faint">
            {mode === 'login' ? 'سجّل دخولك تكمل شغلك.' : 'اعمل حساب شركتك في دقيقة.'}
          </p>

          <div className="mt-5 flex rounded-2xl bg-paper-bubble p-1">
            {(['login', 'register'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  setError(null);
                }}
                className={`flex-1 rounded-xl py-2.5 text-[13px] font-bold transition-all ${
                  mode === m ? 'bg-white text-clay-dark shadow' : 'text-ink-faint'
                }`}
              >
                {m === 'login' ? 'تسجيل الدخول' : 'حساب جديد'}
              </button>
            ))}
          </div>

          <form onSubmit={submit} className="mt-5 space-y-3.5">
            {mode === 'register' && (
              <div className="relative">
                <BuildingOffice2Icon className="pointer-events-none absolute right-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint" />
                <input required placeholder="اسم الشركة" className={field} value={orgName} onChange={(e) => setOrgName(e.target.value)} />
              </div>
            )}
            <div className="relative">
              <EnvelopeIcon className="pointer-events-none absolute right-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint" />
              <input
                required
                type="email"
                dir="ltr"
                placeholder="name@company.com"
                className={`${field} text-left`}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="relative">
              <LockClosedIcon className="pointer-events-none absolute right-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint" />
              <input
                required
                type={showPassword ? 'text' : 'password'}
                placeholder={mode === 'register' ? 'كلمة المرور (8 أحرف على الأقل)' : 'كلمة المرور'}
                minLength={mode === 'register' ? 8 : undefined}
                className={`${field} pl-11`}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute left-3 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ink-faint hover:bg-paper-bubble"
              >
                {showPassword ? <EyeSlashIcon className="h-5 w-5" /> : <EyeIcon className="h-5 w-5" />}
              </button>
            </div>

            {error && (
              <p role="alert" className="rounded-xl border border-[#e7c9c2] bg-[#fbf0ed] px-3.5 py-2.5 text-[13px] font-semibold text-[#a2402a]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-clay py-3.5 text-[15px] font-bold text-white transition-colors hover:bg-clay-dark disabled:opacity-60"
            >
              {busy ? (
                <>
                  <ArrowPathIcon className="h-5 w-5 animate-spin" />
                  {mode === 'login' ? 'بندخّلك…' : 'بنعمل الحساب…'}
                </>
              ) : mode === 'login' ? (
                'دخول'
              ) : (
                'إنشاء الحساب'
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
