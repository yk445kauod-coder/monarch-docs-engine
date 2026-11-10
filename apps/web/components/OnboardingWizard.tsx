import React, { useState } from 'react';
import { createBrand, fetchBrandFromWebsite, type BrandInput, type SessionUser } from '../services/apiClient';
import {
  BuildingOffice2Icon, SwatchIcon, SparklesIcon, CheckBadgeIcon,
  ArrowLeftIcon, ArrowRightIcon, XMarkIcon, CloudArrowDownIcon, GlobeAltIcon, ArrowPathIcon,
} from '@heroicons/react/24/outline';

interface OnboardingWizardProps {
  session: SessionUser;
  onComplete: (brand: BrandInput, starterPrompt?: string) => void;
  onSkip: () => void;
}

/**
 * First-run setup. A brand-new org used to land straight in an empty editor
 * with no identity and no example — the weakest point of the product. This
 * walks them through the three things that make the first document correct:
 * who they are, what they look like, and what they want to produce.
 */
const ACCENTS = ['#F59E0B', '#2563EB', '#059669', '#DC2626', '#7C3AED', '#0EA5E9', '#DB2777', '#0B1B3A'];

const STARTER_PROMPTS: { icon: string; label: string; prompt: string }[] = [
  { icon: '📄', label: 'عرض سعر صيانة', prompt: 'اعمل عرض سعر لشركة الأمل: 3 مكيفات سبليت بتركيب 1500 جنيه للوحدة، خصم 5%، ضريبة 14%' },
  { icon: '🧾', label: 'فاتورة مبيعات', prompt: 'فاتورة لشركة النور: 20 كرتونة ورق A4 بسعر 320 جنيه للكرتونة، ضريبة 14%' },
  { icon: '📊', label: 'عرض تقديمي', prompt: 'اعمل عرض تقديمي عن خدمات شركتنا في تطوير البرمجيات، 6 سلايدات' },
  { icon: '📋', label: 'شيت أسعار', prompt: 'اعمل شيت أسعار لخدمات الصيانة: تركيب، تنظيف، شحن فريون' },
];

export default function OnboardingWizard({ session, onComplete, onSkip }: OnboardingWizardProps) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(session.org_name ?? '');
  const [website, setWebsite] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [taxId, setTaxId] = useState('');
  const [accentColor, setAccentColor] = useState('#F59E0B');
  const [logoUrl, setLogoUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Website scraping: the scraper reads the site and *proposes* values. Nothing
  // it finds overwrites a field the user already typed, and the user sees what
  // was found before anything is saved.
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<{ colors: string[]; fonts: string[]; logo?: string } | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);

  const steps = ['هويتك', 'مظهرك', 'أول مستند'];
  const canNext = step === 0 ? name.trim().length > 1 : true;

  const scanWebsite = async () => {
    const site = website.trim();
    if (!site || scanning) return;
    setScanning(true);
    setScanNote(null);
    try {
      const result = await fetchBrandFromWebsite(site);
      const found = result.brand;
      const colors = result.signals?.colors ?? [];
      const fonts = found.fonts ?? result.signals?.fonts ?? [];

      // Fill gaps only — a value the user typed always wins.
      if (!name.trim() && found.name) setName(found.name);
      if (!logoUrl && found.logoUrl) setLogoUrl(found.logoUrl);
      if (found.accentColor) setAccentColor(found.accentColor);
      else if (found.primaryColor) setAccentColor(found.primaryColor);

      setScanned({ colors, fonts, logo: found.logoUrl ?? undefined });
      const bits = [
        found.name ? 'الاسم' : null,
        found.logoUrl ? 'الشعار' : null,
        colors.length ? `${colors.length} ألوان` : null,
        fonts.length ? 'خطوط' : null,
      ].filter(Boolean);
      setScanNote(bits.length ? `لقيت: ${bits.join(' · ')} — راجعها وعدّلها كما تحب.` : 'مقدرتش ألقى تفاصيل واضحة، كمّل يدوي.');
    } catch {
      setScanNote('تعذّر قراءة الموقع، كمّل يدوي.');
    } finally {
      setScanning(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      const brand: BrandInput = {
        name: name.trim(),
        website: website.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        taxId: taxId.trim() || undefined,
        logoUrl: logoUrl.trim() || undefined,
        accentColor,
        // The first font the scraper found on the site becomes the document font,
        // unless the user's own site font was not detectable.
        arabicFont: scanned?.fonts?.[0],
        isDefault: true,
      };
      await createBrand(brand);
      onComplete(brand, prompt.trim() || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ البيانات');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-ink flex items-center justify-center p-4 md:p-8 font-tajawal" dir="rtl">
      <div className="w-full max-w-3xl bg-white rounded-[2.5rem] shadow-2xl overflow-hidden">
        {/* Progress */}
        <div className="px-8 md:px-12 pt-9">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-2xl bg-gradient-to-br from-clay to-orange-500 grid place-items-center text-[#1a1205] font-black">M</span>
              <div>
                <p className="font-black text-ink leading-none">أهلاً بك في Monarch</p>
                <p className="text-[11px] text-ink-faint font-bold mt-1">إعداد سريع — دقيقتان</p>
              </div>
            </div>
            <button onClick={onSkip} className="text-ink-faint hover:text-ink-muted text-xs font-black flex items-center gap-1">
              <XMarkIcon className="h-4 w-4" /> تخطَّ
            </button>
          </div>
          <div className="flex gap-2">
            {steps.map((s, i) => (
              <div key={s} className="flex-1">
                <div className={`h-1.5 rounded-full transition-all ${i <= step ? 'bg-clay' : 'bg-paper-bubble'}`} />
                <p className={`text-[10px] font-black mt-2 ${i <= step ? 'text-clay-dark' : 'text-[#cdc9be]'}`}>{i + 1}. {s}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="px-8 md:px-12 py-9 min-h-[340px]">
          {step === 0 && (
            <div className="space-y-5 animate-in fade-in duration-300">
              <div className="flex items-center gap-3 mb-2">
                <BuildingOffice2Icon className="h-7 w-7 text-clay" />
                <h2 className="text-2xl font-black text-ink">بيانات شركتك</h2>
              </div>
              <p className="text-sm text-ink-faint font-bold -mt-3 mb-4">تظهر هذه البيانات في رأس كل مستند ترسله.</p>
              <div className="grid md:grid-cols-2 gap-4">
                <label className="block md:col-span-2">
                  <span className="text-xs font-black text-ink-faint mb-2 block">اسم الشركة *</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder="شركة النور للتجارة"
                    className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                </label>
                <label className="block">
                  <span className="text-xs font-black text-ink-faint mb-2 block">الموقع الإلكتروني</span>
                  <div className="flex items-center gap-2">
                    <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="alnoor.com" dir="ltr"
                      className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                    <button type="button" onClick={() => void scanWebsite()} disabled={!website.trim() || scanning}
                      className="shrink-0 flex items-center gap-2 bg-clay text-white px-4 py-4 rounded-2xl font-black text-xs hover:bg-clay-dark disabled:opacity-40 transition-all whitespace-nowrap">
                      {scanning ? <ArrowPathIcon className="h-4 w-4 animate-spin" /> : <GlobeAltIcon className="h-4 w-4" />}
                      {scanning ? 'بقرأ…' : 'اقرأ موقعي'}
                    </button>
                  </div>
                </label>
                <label className="block">
                  <span className="text-xs font-black text-ink-faint mb-2 block">رقم الهاتف</span>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01000000000" dir="ltr"
                    className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                </label>
                <label className="block">
                  <span className="text-xs font-black text-ink-faint mb-2 block">البريد الإلكتروني</span>
                  <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@alnoor.com" dir="ltr"
                    className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                </label>
                <label className="block">
                  <span className="text-xs font-black text-ink-faint mb-2 block">الرقم الضريبي</span>
                  <input value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="123-456-789" dir="ltr"
                    className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                </label>
                <label className="block md:col-span-2">
                  <span className="text-xs font-black text-ink-faint mb-2 block">العنوان</span>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="القاهرة، مصر"
                    className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                </label>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-6 animate-in fade-in duration-300">
              <div className="flex items-center gap-3 mb-2">
                <SwatchIcon className="h-7 w-7 text-clay" />
                <h2 className="text-2xl font-black text-ink">مظهرك</h2>
              </div>
              <p className="text-sm text-ink-faint font-bold -mt-3 mb-4">اختر لونك الأساسي — يُطبَّق على كل مستند تلقائياً.</p>
              {scanNote && (
                <div className="p-4 rounded-2xl bg-clay/[0.07] border-2 border-clay/25 flex items-start gap-3">
                  <SparklesIcon className="h-5 w-5 text-clay shrink-0 mt-0.5" />
                  <p className="text-xs font-black text-clay-dark">{scanNote}</p>
                </div>
              )}
              {scanned && scanned.colors.length > 0 && (
                <div>
                  <span className="text-xs font-black text-ink-faint mb-3 block">ألوان لقيتها في موقعك — اضغط لتختار</span>
                  <div className="flex flex-wrap gap-2">
                    {scanned.colors.map((c) => (
                      <button key={c} type="button" onClick={() => setAccentColor(c)}
                        className={`w-9 h-9 rounded-xl transition-all ${accentColor.toLowerCase() === c.toLowerCase() ? 'ring-4 ring-offset-2 ring-ink scale-110' : 'hover:scale-105'}`}
                        style={{ background: c }} aria-label={c} title={c} />
                    ))}
                  </div>
                </div>
              )}
              <div>
                <span className="text-xs font-black text-ink-faint mb-3 block">اللون الأساسي</span>
                <div className="flex flex-wrap gap-3">
                  {ACCENTS.map((c) => (
                    <button key={c} onClick={() => setAccentColor(c)} type="button"
                      className={`w-12 h-12 rounded-2xl transition-all ${accentColor === c ? 'ring-4 ring-offset-2 ring-ink scale-110' : 'hover:scale-105'}`}
                      style={{ background: c }} aria-label={c} />
                  ))}
                  <input type="color" value={accentColor} onChange={(e) => setAccentColor(e.target.value)}
                    className="w-12 h-12 rounded-2xl bg-paper-rail border-2 border-[#E5E0D6] cursor-pointer" />
                </div>
              </div>
              <label className="block">
                <span className="text-xs font-black text-ink-faint mb-2 block">رابط الشعار (اختياري)</span>
                <div className="flex items-center gap-3">
                  <CloudArrowDownIcon className="h-6 w-6 text-[#cdc9be] shrink-0" />
                  <input value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://…/logo.png" dir="ltr"
                    className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold transition-all" />
                </div>
              </label>
              <div className="p-5 rounded-2xl bg-paper-rail border-2 border-[#E5E0D6]">
                <p className="text-[11px] font-black text-ink-faint mb-3">معاينة</p>
                <div className="rounded-xl bg-white p-5 shadow-sm flex items-center justify-between" style={{ borderTop: `6px solid ${accentColor}` }}>
                  <div className="flex items-center gap-3">
                    {logoUrl ? <img src={logoUrl} alt="" className="h-10 w-10 object-contain rounded-lg" /> :
                      <span className="w-10 h-10 rounded-xl grid place-items-center font-black text-white" style={{ background: accentColor }}>{(name || 'ش').charAt(0)}</span>}
                    <div>
                      <p className="font-black text-ink leading-none">{name || 'اسم شركتك'}</p>
                      <p className="text-[10px] text-ink-faint font-bold mt-1">{phone || '01000000000'}</p>
                    </div>
                  </div>
                  <span className="text-xs font-black px-3 py-1.5 rounded-full text-white" style={{ background: accentColor }}>عرض سعر</span>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5 animate-in fade-in duration-300">
              <div className="flex items-center gap-3 mb-2">
                <SparklesIcon className="h-7 w-7 text-clay" />
                <h2 className="text-2xl font-black text-ink">أول مستند لك</h2>
              </div>
              <p className="text-sm text-ink-faint font-bold -mt-3 mb-4">اختر نقطة بداية — Monarch سيجهّزها فوراً. أو اكتب طلبك بنفسك.</p>
              <div className="grid grid-cols-2 gap-3">
                {STARTER_PROMPTS.map((s) => (
                  <button key={s.label} type="button" onClick={() => setPrompt(s.prompt)}
                    className={`p-4 rounded-2xl text-right border-2 transition-all ${prompt === s.prompt ? 'border-clay bg-clay/[0.07]' : 'border-[#E5E0D6] hover:border-clay/30 bg-white'}`}>
                    <span className="text-2xl">{s.icon}</span>
                    <p className="font-black text-ink text-sm mt-2">{s.label}</p>
                  </button>
                ))}
              </div>
              <label className="block">
                <span className="text-xs font-black text-ink-faint mb-2 block">أو اكتب ما تريد</span>
                <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3}
                  placeholder="مثال: عرض سعر لشركة الأمل، 3 مكيفات بتركيب، ضريبة 14%"
                  className="w-full p-4 bg-paper-rail rounded-2xl border-2 border-transparent focus:border-clay focus:bg-white outline-none font-bold resize-none transition-all" />
              </label>
            </div>
          )}

          {error && <p className="mt-5 text-sm font-black text-red-500 bg-red-50 p-4 rounded-2xl">{error}</p>}
        </div>

        {/* Nav */}
        <div className="px-8 md:px-12 py-7 bg-paper-rail border-t border-[#E5E0D6] flex items-center justify-between">
          <button type="button" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}
            className="flex items-center gap-2 text-ink-faint font-black text-sm disabled:opacity-0 transition-all hover:text-ink-muted">
            <ArrowRightIcon className="h-4 w-4" /> السابق
          </button>
          {step < steps.length - 1 ? (
            <button type="button" onClick={() => setStep((s) => s + 1)} disabled={!canNext}
              className="flex items-center gap-2 bg-ink text-white px-8 py-4 rounded-2xl font-black text-sm hover:bg-[#0f2547] disabled:opacity-40 transition-all shadow-lg">
              التالي <ArrowLeftIcon className="h-4 w-4" />
            </button>
          ) : (
            <button type="button" onClick={finish} disabled={busy || !name.trim()}
              className="flex items-center gap-2 bg-gradient-to-l from-clay to-orange-500 text-[#1a1205] px-8 py-4 rounded-2xl font-black text-sm hover:shadow-xl disabled:opacity-40 transition-all shadow-lg">
              {busy ? 'جارٍ الإعداد…' : <><CheckBadgeIcon className="h-5 w-5" /> ابدأ العمل</>}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
