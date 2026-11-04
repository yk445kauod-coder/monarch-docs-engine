import React, { useState } from 'react';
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

/**
 * Entry gate. Monarch keeps documents on the server, so a session is required
 * before any document work — there is no offline/local-only mode.
 */
export default function AuthGate({ onAuthenticated }: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [orgName, setOrgName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result =
        mode === 'register'
          ? await register(orgName, email, password)
          : await login(email, password);
      setToken(result.token);
      onAuthenticated();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'network';
      setError(MESSAGES[code] ?? (err instanceof Error ? err.message : 'تعذر الاتصال بالخادم'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center p-6 font-tajawal" dir="rtl">
      <div className="bg-white rounded-[3rem] p-12 max-w-lg w-full shadow-2xl border-[16px] border-indigo-50">
        <div className="text-center mb-10">
          <h1 className="text-5xl font-black text-slate-900 mb-3 tracking-tighter">Monarch</h1>
          <p className="text-slate-400 text-sm font-bold">هويتك… أرقامك… مضمونة قبل الإرسال</p>
        </div>

        <div className="flex bg-slate-100 rounded-2xl p-2 mb-8">
          {(['login', 'register'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => { setMode(m); setError(null); }}
              className={`flex-1 py-3 text-sm font-black rounded-xl transition-all ${mode === m ? 'bg-white text-indigo-700 shadow' : 'text-slate-400'}`}
            >
              {m === 'login' ? 'تسجيل الدخول' : 'حساب جديد'}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-5">
          {mode === 'register' && (
            <input
              required
              placeholder="اسم الشركة"
              className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-black"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
            />
          )}
          <input
            required
            type="email"
            placeholder="البريد الإلكتروني"
            className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            required
            type="password"
            placeholder={mode === 'register' ? 'كلمة المرور (8 أحرف على الأقل)' : 'كلمة المرور'}
            minLength={mode === 'register' ? 8 : undefined}
            className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />

          {error && <p className="text-sm font-black text-red-600 text-center">{error}</p>}

          <button
            type="submit"
            disabled={busy}
            className="w-full bg-indigo-600 text-white font-black py-6 rounded-[2rem] shadow-2xl shadow-indigo-200 hover:bg-indigo-700 transition-all disabled:opacity-50 text-lg"
          >
            {busy ? 'جارٍ…' : mode === 'login' ? 'دخول' : 'إنشاء الحساب'}
          </button>
        </form>
      </div>
    </div>
  );
}
