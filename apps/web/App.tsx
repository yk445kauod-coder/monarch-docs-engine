
import React, { useState, useEffect, useCallback } from 'react';
import { Quotation, QuoteItem, ClientInfo, CompanyInfo, ExportFormat, TemplateType, FontType, DocumentLanguage } from './types';
import { generateQuotationData } from './services/geminiService';
import { extractQuotation, planDesign, type AuditReport, type DesignPlanResponse } from './services/apiClient';
import { exportToPdf, exportToHtml, exportToDoc, exportToImage } from './services/exportService';
import QuotationPreview from './components/QuotationPreview';
import { 
  PlusIcon, SparklesIcon, TrashIcon, DocumentTextIcon, CodeBracketIcon, DocumentIcon, PrinterIcon, UserIcon, 
  BuildingOfficeIcon, SwatchIcon, ArrowPathIcon, ArrowRightIcon, CurrencyDollarIcon, LanguageIcon, 
  CheckBadgeIcon, PhotoIcon, ClockIcon, ClipboardDocumentCheckIcon, PencilSquareIcon, BanknotesIcon, ArrowDownTrayIcon,
  HashtagIcon, ArrowPathRoundedSquareIcon
} from '@heroicons/react/24/outline';

const generateNewSerial = () => `QT-${new Date().getFullYear()}-${Math.floor(Math.random() * 9000 + 1000)}`;

const INITIAL_QUOTE = (): Quotation => ({
  id: Math.random().toString(36).substr(2, 9),
  serialNumber: generateNewSerial(),
  date: new Date().toLocaleDateString('en-GB'),
  expiryDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toLocaleDateString('en-GB'),
  currency: 'جنيه مصري',
  items: [],
  subtotal: 0,
  taxRate: 14,
  taxAmount: 0,
  totalAmount: 0,
  notes: '',
  paymentTerms: '',
  company: { name: '', address: '', email: '', phone: '', taxNumber: '', logo: '', defaultCurrency: 'جنيه مصري' },
  client: { name: '', address: '', email: '', phone: '' },
  title: 'عرض سعر جديد',
  templateId: 'professional',
  fontFamily: 'reem', // Document default remains Reem Kufi
  documentLanguage: 'ar',
  showSignature: true,
  signatureLabel: '',
  lastUpdated: Date.now(),
  labels: {},
  brand: {
    name: '',
    primaryColor: '#0B1B3A',
    accentColor: '#F59E0B',
    inkColor: '#111827',
    surfaceColor: '#F8FAFC',
    arabicFont: 'cairo',
    latinFont: 'inter',
    source: 'manual',
  },
});

const CURRENCIES = ['جنيه مصري', 'SAR', 'AED', 'USD', 'EUR', 'KWD', 'QAR', 'BHD', 'OMR', 'JOD', 'LBP', 'EGP', 'TRY', 'GBP', 'CAD', 'AUD', 'JPY', 'CNY'];
const FONTS: { id: FontType, name: string }[] = [
  { id: 'reem', name: 'Reem Kufi (Default)' }, { id: 'tajawal', name: 'Tajawal (Modern)' }, { id: 'cairo', name: 'Cairo (Standard)' }, 
  { id: 'amiri', name: 'Amiri (Classic)' }, { id: 'almarai', name: 'Almarai' }, { id: 'lalezar', name: 'Lalezar (Bold Display)' }, 
  { id: 'changa', name: 'Changa' }, { id: 'lateef', name: 'Lateef (Elegant)' }, { id: 'lemonada', name: 'Lemonada (Hand)' },
  { id: 'katibeh', name: 'Katibeh (Calligraphy)' }, { id: 'aref', name: 'Aref Ruqaa' }, { id: 'vibes', name: 'Great Vibes (Fancy)' }, 
  { id: 'noto', name: 'Noto Sans' }, { id: 'scheherazade', name: 'Scheherazade' }, { id: 'ibm', name: 'IBM Plex' }, 
  { id: 'messiri', name: 'El Messiri' }, { id: 'kufam', name: 'Kufam' }, { id: 'harmattan', name: 'Harmattan' }, 
  { id: 'jomhuria', name: 'Jomhuria' }, { id: 'miriam', name: 'Miriam Libre' }
];

const TEMPLATES: { id: TemplateType, name: string, description: string }[] = [
  { id: 'professional', name: 'Global Corporate', description: 'Authoritative indigo theme with strong headers and solid structure.' },
  { id: 'office2010', name: 'Classic Office 2010', description: 'Traditional Microsoft Office look with blue headers and striped grid tables.' },
  { id: 'formal', name: 'Strict Executive', description: 'Direct black-and-white layout with sharp lines for high-formality sectors.' },
  { id: 'silk_gradient', name: 'Silk Soft Gradient', description: 'Indigo-purple elegance with rounded soft aesthetics and modern shadow depth.' },
  { id: 'aura_gradient', name: 'Aura Rose Gradient', description: 'Warm orange-peach-rose gradients with refined luxury curves.' }
];

export default function App() {
  const [isSetup, setIsSetup] = useState(false);
  const [quote, setQuote] = useState<Quotation>(INITIAL_QUOTE());
  const [prompt, setPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [activeTab, setActiveTab] = useState<'details' | 'items' | 'design' | 'saved'>('details');
  const [savedQuotes, setSavedQuotes] = useState<Quotation[]>([]);
  const [audit, setAudit] = useState<AuditReport | null>(null);
  const [design, setDesign] = useState<DesignPlanResponse | null>(null);
  const [isDesigning, setIsDesigning] = useState(false);

  useEffect(() => {
    const savedCompany = localStorage.getItem('ai_quote_company');
    if (savedCompany) {
      const company = JSON.parse(savedCompany);
      setQuote(q => ({ ...q, company, currency: company.defaultCurrency || q.currency }));
      setIsSetup(true);
    }
    const savedList = localStorage.getItem('ai_saved_quotations');
    if (savedList) setSavedQuotes(JSON.parse(savedList));
  }, []);

  const persistQuote = useCallback((q: Quotation) => {
    setSavedQuotes(prev => {
      const filtered = prev.filter(item => item.id !== q.id);
      const newList = [{ ...q, lastUpdated: Date.now() }, ...filtered];
      localStorage.setItem('ai_saved_quotations', JSON.stringify(newList));
      return newList;
    });
  }, []);

  const saveCompanySetup = (e: React.FormEvent) => {
    e.preventDefault();
    localStorage.setItem('ai_quote_company', JSON.stringify(quote.company));
    setIsSetup(true);
    persistQuote(quote);
  };

  const calculateTotals = useCallback((items: QuoteItem[]) => {
    const subtotal = items.reduce((acc, item) => acc + item.total, 0);
    const taxAmount = (subtotal * quote.taxRate) / 100;
    const totalAmount = subtotal + taxAmount;
    setQuote(prev => ({ ...prev, items, subtotal, taxAmount, totalAmount }));
  }, [quote.taxRate]);

  useEffect(() => { calculateTotals(quote.items); }, [quote.items, quote.taxRate, calculateTotals]);

  const handleAiGenerate = async () => {
    if (!prompt) return;
    setIsGenerating(true);
    try {
      let generated: Partial<Quotation>;
      try {
        // Preferred path: server-side extraction + audit gate.
        const result = await extractQuotation(prompt, quote);
        generated = result.patch;
        setAudit(result.audit);
      } catch {
        // Fallback: local model call when the API is unreachable.
        generated = await generateQuotationData(prompt, quote);
        setAudit(null);
      }
      setQuote(prev => {
        const newItems = generated.items || prev.items;
        const subtotal = newItems.reduce((acc, item) => acc + item.total, 0);
        const updated = { ...prev, title: generated.title || prev.title, items: newItems, notes: generated.notes || prev.notes, paymentTerms: generated.paymentTerms || prev.paymentTerms, currency: generated.currency || prev.currency, subtotal, taxAmount: (subtotal * prev.taxRate) / 100, totalAmount: subtotal + (subtotal * prev.taxRate) / 100 };
        persistQuote(updated); return updated;
      });
      setActiveTab('items');
    } catch (error) { alert(error instanceof Error ? error.message : "Error"); } finally { setIsGenerating(false); }
  };

  /** Map the working quotation onto the engine's DocumentSpec. */
  const toSpec = (q: Quotation) => ({
    kind: 'slides',
    title: q.title || 'عرض سعر',
    currency: q.currency,
    language: q.documentLanguage,
    client: { name: q.client.name || '—', address: q.client.address || undefined },
    items: q.items.map((item) => ({
      description: item.description,
      qty: item.quantity,
      uom: item.uom,
      unitPrice: item.unitPrice,
      total: item.total,
    })),
    taxRate: q.taxRate,
    paymentTerms: q.paymentTerms || undefined,
    notes: q.notes || undefined,
    date: q.date,
    serial: q.serialNumber,
  });

  /** Ask the AI design director to plan the deck and preview it inline. */
  const handlePlanDesign = async () => {
    setIsDesigning(true);
    try {
      const result = await planDesign(toSpec(quote), quote.brand);
      setDesign(result);
      persistQuote({ ...quote, templateId: (result.direction as TemplateType) || quote.templateId });
    } catch (error) {
      alert(error instanceof Error ? error.message : 'تعذر توليد التصميم');
    } finally {
      setIsDesigning(false);
    }
  };

  const updateItem = (id: string, updates: Partial<QuoteItem>) => {
    const newItems = quote.items.map(item => { if (item.id === id) { const updated = { ...item, ...updates }; updated.total = (updated.quantity || 0) * (updated.unitPrice || 0); return updated; } return item; });
    const updated = { ...quote, items: newItems }; setQuote(updated); persistQuote(updated);
  };

  const deleteSaved = (id: string) => { const newList = savedQuotes.filter(q => q.id !== id); setSavedQuotes(newList); localStorage.setItem('ai_saved_quotations', JSON.stringify(newList)); };

  const handleRegenerateSerial = () => {
    const newSerial = generateNewSerial();
    const updated = { ...quote, serialNumber: newSerial };
    setQuote(updated);
    persistQuote(updated);
  };

  if (!isSetup) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center p-6 text-right font-tajawal" dir="rtl">
        <div className="bg-white rounded-[3rem] p-12 max-w-2xl w-full shadow-2xl animate-in zoom-in duration-500 overflow-y-auto max-h-[95vh] border-[16px] border-indigo-50">
          <div className="text-center mb-12">
            <h1 className="text-5xl font-black text-slate-900 mb-4 tracking-tighter">هوية شركتك</h1>
            <p className="text-slate-400 text-base font-bold">أدخل بيانات العمل لتخصيص عروض الأسعار تلقائياً</p>
          </div>
          <form onSubmit={saveCompanySetup} className="space-y-8">
            <div className="flex flex-col items-center mb-10">
              <label className="cursor-pointer group relative w-40 h-40 rounded-[2.5rem] bg-slate-100 border-4 border-dashed border-slate-300 flex items-center justify-center overflow-hidden hover:border-indigo-500 hover:bg-white transition-all duration-300">
                {quote.company.logo ? <img src={quote.company.logo} className="w-full h-full object-contain p-6" /> : <PhotoIcon className="h-12 w-12 text-slate-300" />}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => {
                  const file = e.target.files?.[0]; if (file) { const reader = new FileReader(); reader.onloadend = () => setQuote(p => ({ ...p, company: { ...p.company, logo: reader.result as string } })); reader.readAsDataURL(file); }
                }} />
              </label>
              <p className="text-xs text-slate-400 mt-4 font-black uppercase tracking-widest">تحميل الشعار الرسمي</p>
            </div>
            <input required placeholder="اسم الشركة أو المؤسسة" className="w-full p-6 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-black text-lg" value={quote.company.name} onChange={e => setQuote(p => ({ ...p, company: { ...p.company, name: e.target.value }}))} />
            <input required placeholder="العنوان التجاري" className="w-full p-6 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold" value={quote.company.address} onChange={e => setQuote(p => ({ ...p, company: { ...p.company, address: e.target.value }}))} />
            <div className="grid grid-cols-2 gap-6">
              <input type="email" placeholder="البريد الإلكتروني" className="w-full p-6 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold" value={quote.company.email} onChange={e => setQuote(p => ({ ...p, company: { ...p.company, email: e.target.value }}))} />
              <input required placeholder="رقم الهاتف" className="w-full p-6 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold" value={quote.company.phone} onChange={e => setQuote(p => ({ ...p, company: { ...p.company, phone: e.target.value }}))} />
            </div>
            <div className="space-y-3">
              <label className="text-sm font-black text-slate-500 mr-2 uppercase tracking-widest">العملة الافتراضية</label>
              <select className="w-full p-6 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-black appearance-none cursor-pointer" value={quote.company.defaultCurrency} onChange={e => setQuote(p => ({ ...p, company: { ...p.company, defaultCurrency: e.target.value }, currency: e.target.value }))}>
                {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <button type="submit" className="w-full bg-indigo-600 text-white font-black py-6 rounded-[2rem] shadow-2xl shadow-indigo-200 hover:bg-indigo-700 transition-all transform hover:-translate-y-1 text-xl">حفظ والبدء</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen flex flex-col lg:flex-row bg-[#f1f5f9] overflow-hidden h-screen text-right font-tajawal`} dir="rtl">
      <div className="w-full lg:w-[500px] bg-white border-l border-slate-200 flex flex-col h-full shadow-2xl z-20 no-print">
        <div className="p-8 border-b border-slate-100 bg-slate-900 text-white shrink-0 flex justify-between items-center">
          <h1 className="text-3xl font-black flex items-center gap-3 tracking-tighter"><SparklesIcon className="h-9 w-9 text-indigo-400" />Monarch</h1>
          <button onClick={() => setIsSetup(false)} className="text-[10px] bg-white/10 px-4 py-2 rounded-full font-black hover:bg-white/20 transition-all tracking-widest uppercase">تعديل الهوية</button>
        </div>

        <div className="flex bg-slate-50 shrink-0 border-b border-slate-200 p-2 gap-2">
          {(['details', 'items', 'design', 'saved'] as const).map((tab) => (
            <button key={tab} onClick={() => setActiveTab(tab)} className={`flex-1 py-4 text-xs font-black transition-all rounded-2xl ${activeTab === tab ? 'bg-indigo-600 text-white shadow-xl shadow-indigo-100' : 'text-slate-400 hover:bg-slate-200 hover:text-slate-600'}`}>
              {tab === 'details' ? 'المعلومات' : tab === 'items' ? 'البنود' : tab === 'design' ? 'القوالب' : 'الأرشيف'}
            </button>
          ))}
        </div>

        <div className="p-8 space-y-8 flex-grow overflow-y-auto custom-scroll">
          {activeTab === 'details' && (
            <div className="space-y-8 animate-in slide-in-from-right duration-300">
              <section className="bg-indigo-600 p-8 rounded-[2rem] text-white shadow-2xl relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -mr-16 -mt-16 blur-3xl"></div>
                <label className="flex items-center gap-2 text-sm font-black mb-4 uppercase tracking-widest"><SparklesIcon className="h-5 w-5" />التوليد بالذكاء الاصطناعي</label>
                <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="صف عرض السعر... مثلاً: 'صيانة مكيفات لمكتب'" className="w-full p-5 bg-white/10 border-white/20 rounded-2xl text-sm h-32 resize-none placeholder-white/40 focus:bg-white/20 transition-all outline-none font-bold" />
                <button onClick={handleAiGenerate} disabled={isGenerating || !prompt} className="w-full mt-4 bg-white text-indigo-700 font-black py-4 rounded-[1.2rem] flex items-center justify-center gap-3 hover:bg-indigo-50 transition-all disabled:opacity-50 shadow-xl">
                  {isGenerating ? <ArrowPathIcon className="h-6 w-6 animate-spin" /> : 'إنشاء بذكاء'}
                </button>
              </section>

              <div className="space-y-6">
                <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest px-2 flex items-center gap-2">
                  <HashtagIcon className="h-4 w-4" /> المرجع والعنوان
                </h3>
                <div className="space-y-4">
                  <div className="relative group">
                    <input 
                      placeholder="عنوان عرض السعر" 
                      className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-black text-lg pr-12" 
                      value={quote.title} 
                      onChange={e => { const q = { ...quote, title: e.target.value }; setQuote(q); persistQuote(q); }} 
                    />
                    <PencilSquareIcon className="h-6 w-6 absolute right-5 top-1/2 -translate-y-1/2 text-slate-300" />
                  </div>
                  <div className="flex gap-3">
                    <div className="relative flex-grow">
                      <input 
                        placeholder="الرقم التسلسلي" 
                        className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold text-sm" 
                        value={quote.serialNumber} 
                        onChange={e => { const q = { ...quote, serialNumber: e.target.value }; setQuote(q); persistQuote(q); }} 
                      />
                    </div>
                    <button 
                      onClick={handleRegenerateSerial}
                      title="توليد رقم جديد"
                      className="bg-slate-100 p-5 rounded-3xl hover:bg-indigo-100 text-indigo-600 transition-all"
                    >
                      <ArrowPathRoundedSquareIcon className="h-6 w-6" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-5">
                <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest px-2 flex items-center gap-2">
                  <UserIcon className="h-4 w-4" /> بيانات العميل
                </h3>
                <input placeholder="اسم العميل" className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-black" value={quote.client.name} onChange={e => { const q = { ...quote, client: { ...quote.client, name: e.target.value } }; setQuote(q); persistQuote(q); }} />
                <input placeholder="عنوان العميل" className="w-full p-5 bg-slate-100 rounded-3xl border-none focus:ring-8 ring-indigo-50 transition-all font-bold" value={quote.client.address} onChange={e => { const q = { ...quote, client: { ...quote.client, address: e.target.value } }; setQuote(q); persistQuote(q); }} />
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-slate-400 mr-2 uppercase tracking-tighter">العملة الحالية</label>
                  <select className="w-full p-5 bg-slate-100 rounded-3xl text-sm appearance-none cursor-pointer border-none ring-1 ring-slate-200 font-black" value={quote.currency} onChange={e => { const q = { ...quote, currency: e.target.value }; setQuote(q); persistQuote(q); }}>
                    {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'items' && (
            <div className="space-y-6 animate-in slide-in-from-right duration-300">
              {audit && (
                <div
                  className={`rounded-3xl p-6 border-2 space-y-3 ${
                    audit.verdict === 'blocked'
                      ? 'bg-red-50 border-red-200'
                      : audit.verdict === 'review'
                        ? 'bg-amber-50 border-amber-200'
                        : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black uppercase tracking-widest text-slate-500">مراجعة Monarch</span>
                    <span
                      className={`text-xs font-black px-3 py-1 rounded-full text-white ${
                        audit.verdict === 'blocked'
                          ? 'bg-red-500'
                          : audit.verdict === 'review'
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                      }`}
                    >
                      {audit.verdict === 'blocked' ? 'ممنوع الإرسال' : audit.verdict === 'review' ? 'يحتاج مراجعة' : 'جاهز للإرسال'}
                    </span>
                  </div>
                  {audit.findings.length > 0 ? (
                    <ul className="space-y-1">
                      {audit.findings.map((f, i) => (
                        <li key={i} className="text-xs font-bold text-slate-600 flex gap-2">
                          <span className="font-mono text-[10px] text-slate-400">{f.code}</span>
                          <span>{f.message}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs font-bold text-emerald-700">لا توجد ملاحظات — المستند مطابق للهوية والأرقام.</p>
                  )}
                </div>
              )}
              <div className="flex justify-between items-center px-2">
                <h3 className="font-black text-slate-900 text-xl tracking-tight">بنود العرض</h3>
                <button onClick={() => { const q = { ...quote, items: [...quote.items, { id: Math.random().toString(36).substr(2, 9), description: 'بند جديد', quantity: 1, unitPrice: 0, total: 0, uom: 'وحدة' }] }; setQuote(q); persistQuote(q); }} className="bg-indigo-600 text-white p-3 rounded-2xl hover:bg-indigo-700 transition-all shadow-lg"><PlusIcon className="h-6 w-6" /></button>
              </div>
              {quote.items.length === 0 && <div className="text-center py-24 bg-slate-50 border-4 border-dashed border-slate-200 rounded-[2.5rem] text-slate-400 text-sm font-black">أضف بنوداً لعرض السعر</div>}
              {quote.items.map(item => (
                <div key={item.id} className="p-6 bg-white rounded-3xl border-2 border-slate-100 space-y-4 shadow-sm group relative hover:border-indigo-100 transition-all">
                   <button onClick={() => { const q = { ...quote, items: quote.items.filter(i => i.id !== item.id) }; setQuote(q); persistQuote(q); }} className="absolute -left-2 -top-2 bg-red-100 text-red-600 p-2 rounded-full opacity-0 group-hover:opacity-100 transition-all hover:bg-red-200"><TrashIcon className="h-4 w-4" /></button>
                  <input className="w-full bg-slate-50 p-4 rounded-xl text-sm font-black border-none ring-1 ring-slate-100" value={item.description} onChange={e => updateItem(item.id, { description: e.target.value })} />
                  <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1"><label className="text-[10px] font-black opacity-30 mr-1 uppercase">الكمية</label><input type="number" className="w-full p-3 bg-slate-50 rounded-xl text-sm font-bold border-none" value={item.quantity} onChange={e => updateItem(item.id, { quantity: Number(e.target.value) })} /></div>
                    <div className="space-y-1"><label className="text-[10px] font-black opacity-30 mr-1 uppercase">الوحدة</label><input className="w-full p-3 bg-slate-50 rounded-xl text-sm font-bold border-none" value={item.uom} onChange={e => updateItem(item.id, { uom: e.target.value })} /></div>
                    <div className="space-y-1"><label className="text-[10px] font-black opacity-30 mr-1 uppercase">السعر</label><input type="number" className="w-full p-3 bg-slate-50 rounded-xl text-sm font-black border-none" value={item.unitPrice} onChange={e => updateItem(item.id, { unitPrice: Number(e.target.value) })} /></div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'design' && (
            <div className="space-y-8 animate-in slide-in-from-right duration-300">
              <section className="bg-slate-900 p-8 rounded-[2rem] text-white shadow-2xl space-y-4 relative overflow-hidden">
                <div className="absolute -top-16 -left-16 w-40 h-40 bg-indigo-500/20 rounded-full blur-3xl"></div>
                <label className="flex items-center gap-2 text-sm font-black uppercase tracking-widest"><SwatchIcon className="h-5 w-5" />مدير التصميم بالذكاء الاصطناعي</label>
                <p className="text-xs font-bold text-white/50 leading-relaxed">يختار الاتجاه البصري ويوزّع الشرائح بنفسه — بدون قالب ثابت. النتيجة قابلة للمراجعة قبل الإرسال.</p>
                <button onClick={handlePlanDesign} disabled={isDesigning || quote.items.length === 0} className="w-full bg-white text-slate-900 font-black py-4 rounded-[1.2rem] flex items-center justify-center gap-3 hover:bg-indigo-50 transition-all disabled:opacity-40 shadow-xl">
                  {isDesigning ? <ArrowPathIcon className="h-6 w-6 animate-spin" /> : <SparklesIcon className="h-6 w-6" />}
                  {design ? 'إعادة توليد التصميم' : 'توليد التصميم'}
                </button>
                {quote.items.length === 0 && <p className="text-[10px] font-black text-amber-300/80 text-center">أضف بنوداً أولاً</p>}

                {design && (
                  <div className="pt-4 border-t border-white/10 space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-widest text-white/40">الاتجاه البصري</span>
                      <span className={`text-[10px] font-black px-3 py-1 rounded-full ${design.source === 'ai' ? 'bg-emerald-500' : 'bg-slate-500'}`}>
                        {design.source === 'ai' ? 'توليد بالذكاء' : 'قواعد احتياطية'}
                      </span>
                    </div>
                    <p className="text-2xl font-black tracking-tight">{design.direction}</p>
                    {design.rationale && <p className="text-xs font-bold text-white/60 leading-relaxed">{design.rationale}</p>}
                    <div className="flex flex-wrap gap-2">
                      {design.skills.map(skill => (
                        <span key={skill} className="text-[10px] font-black bg-white/10 px-3 py-1.5 rounded-full uppercase tracking-tighter">{skill}</span>
                      ))}
                    </div>
                    <div className="space-y-2">
                      <span className="text-[10px] font-black uppercase tracking-widest text-white/40">{design.archetypes.length} شرائح</span>
                      <div className="flex flex-wrap gap-1.5">
                        {design.archetypes.map((a, i) => (
                          <span key={i} className="text-[10px] font-mono bg-indigo-500/20 text-indigo-200 px-2 py-1 rounded-lg">{i + 1}. {a}</span>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-3 pt-1">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full border-2 border-white/20" style={{ background: quote.brand.primaryColor }} />
                        <span className="text-[10px] font-mono text-white/50">{quote.brand.primaryColor}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full border-2 border-white/20" style={{ background: quote.brand.accentColor }} />
                        <span className="text-[10px] font-mono text-white/50">{quote.brand.accentColor}</span>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {design?.html && (
                <section className="space-y-3">
                  <h3 className="font-black text-slate-900 text-sm uppercase tracking-widest px-2">معاينة التصميم</h3>
                  <iframe
                    title="deck-preview"
                    srcDoc={design.html}
                    className="w-full h-[420px] rounded-[2rem] border-4 border-slate-100 bg-slate-900"
                  />
                </section>
              )}

              <section className="space-y-4">
                <h3 className="font-black text-slate-900 text-sm uppercase tracking-widest px-2">اللغة والخطوط</h3>
                <div className="flex gap-2">
                  <button onClick={() => setQuote(q => ({ ...q, documentLanguage: 'ar' }))} className={`flex-1 py-4 rounded-2xl text-xs font-black transition-all ${quote.documentLanguage === 'ar' ? 'bg-indigo-600 text-white shadow-xl shadow-indigo-100' : 'bg-slate-100 text-slate-500'}`}>العربية</button>
                  <button onClick={() => setQuote(q => ({ ...q, documentLanguage: 'en' }))} className={`flex-1 py-4 rounded-2xl text-xs font-black transition-all ${quote.documentLanguage === 'en' ? 'bg-indigo-600 text-white shadow-xl shadow-indigo-100' : 'bg-slate-100 text-slate-500'}`}>English</button>
                </div>
                <select className="w-full p-5 bg-slate-100 rounded-3xl text-sm appearance-none font-black border-none cursor-pointer" value={quote.fontFamily} onChange={e => setQuote(q => ({ ...q, fontFamily: e.target.value as FontType }))}>
                  {FONTS.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </section>
              <section className="space-y-4">
                <h3 className="font-black text-slate-900 text-sm uppercase tracking-widest px-2">القوالب المختارة</h3>
                <div className="grid grid-cols-1 gap-4">
                  {TEMPLATES.map(t => (
                    <button key={t.id} onClick={() => setQuote(q => ({ ...q, templateId: t.id }))} className={`p-6 rounded-[2rem] border-4 transition-all text-right flex flex-col gap-2 ${quote.templateId === t.id ? 'border-indigo-600 bg-indigo-50 shadow-xl' : 'border-slate-100 hover:border-indigo-100 bg-white'}`}>
                      <div className="flex justify-between items-center"><span className="font-black text-slate-900 text-lg">{t.name}</span>{quote.templateId === t.id && <CheckBadgeIcon className="h-6 w-6 text-indigo-600" />}</div>
                      <div className="text-[10px] text-slate-500 font-bold leading-relaxed opacity-60">{t.description}</div>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}
          
          {activeTab === 'saved' && (
            <div className="space-y-4 animate-in slide-in-from-right duration-300">
              <div className="flex justify-between items-center mb-2"><h3 className="font-black text-slate-900 text-lg">الأرشيف والمحفوظات</h3><button onClick={() => { const q = INITIAL_QUOTE(); setQuote(q); persistQuote(q); setActiveTab('details'); }} className="bg-indigo-100 text-indigo-700 text-[10px] px-5 py-2 rounded-full font-black shadow-sm">+ عرض جديد</button></div>
              {savedQuotes.length === 0 && <div className="text-center py-24 text-slate-300 text-sm font-black italic bg-slate-50 rounded-[2rem] border-4 border-dashed border-slate-200">الأرشيف فارغ</div>}
              {savedQuotes.map(sq => (
                <div key={sq.id} className={`p-6 rounded-[1.5rem] border-4 transition-all cursor-pointer group flex flex-col gap-3 ${quote.id === sq.id ? 'bg-indigo-50 border-indigo-400 shadow-md' : 'bg-white border-slate-100 hover:border-indigo-200'}`} onClick={() => setQuote(sq)}>
                  <div className="flex justify-between items-start">
                    <div>
                      <p className={`font-black text-base ${quote.id === sq.id ? 'text-indigo-900' : 'text-slate-800'}`}>{sq.title}</p>
                      <p className="text-[10px] opacity-40 font-black mt-1 tracking-widest">{sq.serialNumber} • {new Date(sq.lastUpdated || 0).toLocaleDateString()}</p>
                    </div>
                    <button onClick={(e) => { e.stopPropagation(); deleteSaved(sq.id); }} className="text-red-300 hover:text-red-600 transition-all p-2 rounded-full hover:bg-red-50"><TrashIcon className="h-5 w-5" /></button>
                  </div>
                  <div className="mt-4 flex justify-between items-center border-t border-slate-100 pt-3"><span className="text-xs font-black text-indigo-700 bg-indigo-100 px-3 py-1.5 rounded-full">{sq.totalAmount.toLocaleString()} {sq.currency}</span><ArrowRightIcon className={`h-4 w-4 group-hover:translate-x-[-4px] transition-transform ${quote.id === sq.id ? 'text-indigo-500' : 'text-slate-300'}`} /></div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Global Control Bar */}
        <div className="p-10 border-t border-slate-200 bg-slate-50 shrink-0">
          <div className="flex justify-between items-end mb-8">
            <span className="text-slate-400 text-xs font-black uppercase tracking-[0.2em] mb-1">المجموع الكلي</span>
            <div className="flex items-baseline gap-2"><span className="text-5xl font-black text-slate-900 leading-none tracking-tighter">{quote.totalAmount.toLocaleString()}</span><span className="text-xs font-black text-indigo-600 uppercase tracking-widest">{quote.currency}</span></div>
          </div>
          <div className="grid grid-cols-5 gap-3">
            <button title="Export PDF" onClick={() => exportToPdf('quotation-preview', quote.serialNumber)} className="flex flex-col items-center justify-center bg-red-600 text-white p-4 rounded-2xl hover:bg-red-700 transition-all shadow-xl shadow-red-100 active:scale-95"><DocumentIcon className="h-7 w-7" /><span className="text-[10px] font-black mt-2 uppercase tracking-tighter">PDF</span></button>
            <button title="Export Image" onClick={() => exportToImage('quotation-preview', quote.serialNumber, 'png')} className="flex flex-col items-center justify-center bg-emerald-600 text-white p-4 rounded-2xl hover:bg-emerald-700 transition-all shadow-xl shadow-emerald-100 active:scale-95"><PhotoIcon className="h-7 w-7" /><span className="text-[10px] font-black mt-2 uppercase tracking-tighter">IMG</span></button>
            <button title="Export HTML" onClick={() => exportToHtml('quotation-preview', quote.serialNumber)} className="flex flex-col items-center justify-center bg-sky-500 text-white p-4 rounded-2xl hover:bg-sky-600 transition-all shadow-xl shadow-sky-100 active:scale-95"><CodeBracketIcon className="h-7 w-7" /><span className="text-[10px] font-black mt-2 uppercase tracking-tighter">HTML</span></button>
            <button title="Export Word" onClick={() => exportToDoc('quotation-preview', quote.serialNumber)} className="flex flex-col items-center justify-center bg-indigo-700 text-white p-4 rounded-2xl hover:bg-indigo-800 transition-all shadow-xl shadow-indigo-100 active:scale-95"><DocumentTextIcon className="h-7 w-7" /><span className="text-[10px] font-black mt-2 uppercase tracking-tighter">DOC</span></button>
            <button title="Print View" onClick={() => window.print()} className="flex flex-col items-center justify-center bg-white border-2 border-slate-200 text-slate-600 p-4 rounded-2xl hover:bg-slate-100 transition-all active:scale-95"><PrinterIcon className="h-7 w-7" /><span className="text-[10px] font-black mt-2 uppercase tracking-tighter">PRINT</span></button>
          </div>
        </div>
      </div>

      {/* Main Preview Stage */}
      <div className="flex-grow bg-[#e2e8f0]/40 overflow-y-auto p-12 lg:p-24 flex justify-center items-start scroll-smooth relative">
        <div className="w-full max-w-[880px] origin-top transition-transform duration-500 hover:scale-[1.005]">
          <QuotationPreview quote={quote} id="quotation-preview" onUpdate={(updates) => { const updated = { ...quote, ...updates }; setQuote(updated); persistQuote(updated); }} />
        </div>
      </div>
    </div>
  );
}
