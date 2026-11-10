
import React, { useState, useEffect, useCallback } from 'react';
import type { Quotation, QuoteItem, TemplateType, FontType, DocumentLanguage, DocumentKind } from './types';
import {
  extractQuotation,
  planDesign,
  me,
  logout as apiLogout,
  getToken,
  setToken,
  listBrands,
  createBrand,
  updateBrand,
  listDocuments,
  archiveDocument,
  getDocument,
  createDocument,
  updateDocument,
  deleteDocument,
  renderDocument,
  ApiError,
  type AuditReport,
  type DesignPlanResponse,
  type DocumentRecord,
  type DocumentScope,
  type SessionUser,
  type PlanRecord,
  type BrandInput,
  listPlans,
  sendDocument,
  SendBlockedError,
  listNotifications,
} from './services/apiClient';
import { exportToHtml, exportToImage } from './services/exportService';
import QuotationPreview from './components/QuotationPreview';
import ChannelsPanel from './components/ChannelsPanel';
import BillingPanel from './components/BillingPanel';
import AdminPanel from './components/AdminPanel';
import NotificationsBell from './components/NotificationsBell';
import ContactPanel from './components/ContactPanel';
import AuthGate from './components/AuthGate';
import AgentConsole from './components/AgentConsole';
import OnboardingWizard from './components/OnboardingWizard';
import AppShell, { type AppSection } from './components/AppShell';
import DocumentsLibrary from './components/DocumentsLibrary';
import SettingsPanel from './components/SettingsPanel';
import { 
  PlusIcon, SparklesIcon, TrashIcon, DocumentTextIcon, CodeBracketIcon, DocumentIcon, PrinterIcon, UserIcon, 
  SwatchIcon, ArrowPathIcon, ArrowRightIcon, LinkIcon, PresentationChartBarIcon, TableCellsIcon, 
  CheckBadgeIcon, PhotoIcon, PencilSquareIcon,
  HashtagIcon, ArrowPathRoundedSquareIcon, PaperClipIcon, MicrophoneIcon, XMarkIcon, ArchiveBoxIcon
} from '@heroicons/react/24/outline';

const generateNewSerial = (kind: DocumentKind = 'quote') => {
  const prefix = kind === 'invoice' ? 'IV' : kind === 'slides' ? 'SL' : kind === 'sheet' ? 'SH' : 'QT';
  return `${prefix}-${new Date().getFullYear()}-${Math.floor(Math.random() * 9000 + 1000)}`;
};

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
  kind: 'quote',
  discount: 0,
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
  // Session is required: documents live on the server, not in localStorage.
  const [session, setSession] = useState<SessionUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [isSetup, setIsSetup] = useState(false);
  const [quote, setQuote] = useState<Quotation>(INITIAL_QUOTE());
  const [prompt, setPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [attachFile, setAttachFile] = useState<File | null>(null);
  const [audioClip, setAudioClip] = useState<File | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [activeTab, setActiveTab] = useState<'details' | 'items' | 'design' | 'channels' | 'billing' | 'contact' | 'admin' | 'saved'>('details');
  // The AI employee is the front door; the editor is the document detail view.
  const [view, setView] = useState<'agent' | 'editor'>('agent');
  // Which sidebar destination is showing while `view === 'agent'`.
  const [section, setSection] = useState<AppSection>('agent');
  const [unread, setUnread] = useState(0);
  const [savedQuotes, setSavedQuotes] = useState<DocumentRecord[]>([]);
  const [docScope, setDocScope] = useState<DocumentScope>('active');
  const [currentDocId, setCurrentDocId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [audit, setAudit] = useState<AuditReport | null>(null);
  const [sending, setSending] = useState(false);
  const [sentInfo, setSentInfo] = useState<string | null>(null);
  const [design, setDesign] = useState<DesignPlanResponse | null>(null);
  const [isDesigning, setIsDesigning] = useState(false);
  const [brandId, setBrandId] = useState<string | null>(null);
  const [plans, setPlans] = useState<PlanRecord[]>([]);

  // Validate the stored token once on mount.
  useEffect(() => {
    if (!getToken()) {
      setAuthChecked(true);
      return;
    }
    me()
      .then((user) => setSession(user))
      .catch(() => setToken(null))
      .finally(() => setAuthChecked(true));
  }, []);

  /** Load the org's brand kit and saved documents once authenticated. */
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    (async () => {
      try {
        const [brands, docs] = await Promise.all([listBrands(), listDocuments()]);
        if (cancelled) return;
        const brand = brands.brands[0];
        if (brand) {
          setBrandId(brand.id);
          setQuote((q) => ({
            ...q,
            company: {
              ...q.company,
              name: brand.name,
              address: brand.colors ? q.company.address : q.company.address,
              email: q.company.email,
              phone: q.company.phone,
            },
            brand: {
              ...q.brand,
              name: brand.name,
              website: brand.website ?? undefined,
              logoUrl: brand.logo_url ?? undefined,
              primaryColor: brand.colors?.primary ?? q.brand.primaryColor,
              accentColor: brand.colors?.accent ?? q.brand.accentColor,
              inkColor: brand.ink_color ?? q.brand.inkColor,
              surfaceColor: brand.surface_color ?? q.brand.surfaceColor,
              arabicFont: brand.arabic_font ?? q.brand.arabicFont,
              latinFont: brand.latin_font ?? q.brand.latinFont,
              source: brand.source === 'website' ? 'website' : 'manual',
            },
          }));
          setIsSetup(true);
        }
        setSavedQuotes(docs.documents);
        try {
          const { plans } = await listPlans();
          if (!cancelled) setPlans(plans);
        } catch {
          // Pricing is informational; the channels panel gates on the plan detail.
        }
      } catch {
        // A failed preload is not fatal: the user can still create documents.
      }
    })();
    return () => { cancelled = true; };
  }, [session]);

  /** Map the working quotation onto the engine's DocumentSpec. */
  const toSpec = useCallback((q: Quotation) => ({
    kind: q.kind,
    title: q.title || (q.kind === 'invoice' ? 'فاتورة' : 'عرض سعر'),
    currency: q.currency,
    language: q.documentLanguage,
    client: { name: q.client.name || '—', address: q.client.address || undefined, email: q.client.email || undefined, phone: q.client.phone || undefined },
    items: q.items.map((item) => ({
      description: item.description,
      qty: item.quantity,
      uom: item.uom,
      unitPrice: item.unitPrice,
      total: item.total,
    })),
    taxRate: q.taxRate,
    discount: q.discount,
    paymentTerms: q.paymentTerms || undefined,
    notes: q.notes || undefined,
    date: q.date,
    serial: q.serialNumber,
    ...(q.kind === 'invoice'
      ? { dueDate: q.dueDate || undefined, poNumber: q.poNumber || undefined, amountPaid: q.amountPaid ?? 0 }
      : {}),
  }), []);

  const refreshDocuments = useCallback(async () => {
    try {
      const docs = await listDocuments(docScope);
      setSavedQuotes(docs.documents);
    } catch {
      // Leave the last known list in place on a transient failure.
    }
  }, [docScope]);

  /** Reload the archive list whenever the active/archived scope changes. */
  useEffect(() => {
    if (session) void refreshDocuments();
  }, [session, refreshDocuments]);

  /** Badge count for the mobile top bar. */
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    listNotifications()
      .then((n) => {
        if (!cancelled) setUnread(n.unread);
      })
      .catch(() => {
        // The badge simply stays at its last value.
      });
    return () => {
      cancelled = true;
    };
  }, [session]);

  /** Keep the quota badge current after a save creates a new document. */
  const refreshUsage = useCallback(async () => {
    try {
      setSession(await me());
    } catch {
      // The badge simply stays at its last value.
    }
  }, []);


  /**
   * Onboarding finished: fold the collected identity into the working quote,
   * mark setup done, and — if the user picked a starter — hand it to the same
   * extraction path the console uses so the first document is real content.
   */
  const handleOnboardingComplete = (brand: BrandInput, starterPrompt?: string) => {
    setQuote((q) => ({
      ...q,
      company: {
        ...q.company,
        name: brand.name || q.company.name,
        email: brand.email ?? q.company.email,
        phone: brand.phone ?? q.company.phone,
        address: brand.address ?? q.company.address,
        logo: brand.logoUrl ?? q.company.logo,
      },
      brand: {
        ...q.brand,
        name: brand.name || q.brand.name,
        website: brand.website ?? q.brand.website,
        logoUrl: brand.logoUrl ?? q.brand.logoUrl,
        accentColor: brand.accentColor ?? q.brand.accentColor,
        source: 'manual',
      },
    }));
    setIsSetup(true);
    if (starterPrompt) {
      setPrompt(starterPrompt);
    }
  };

  const calculateTotals = useCallback((items: QuoteItem[], discountPct = 0, taxRate = 14) => {
    const subtotal = items.reduce((acc, item) => acc + item.total, 0);
    const discountAmount = (subtotal * discountPct) / 100;
    const taxAmount = ((subtotal - discountAmount) * taxRate) / 100;
    const totalAmount = subtotal - discountAmount + taxAmount;
    setQuote(prev => ({ ...prev, items, subtotal, taxAmount, totalAmount }));
  }, []);

  useEffect(() => {
    calculateTotals(quote.items, quote.discount ?? 0, quote.taxRate);
  }, [quote.items, quote.taxRate, quote.discount, calculateTotals]);

  /**
   * Persist the current quotation to the server. The first save creates the
   * document and remembers its id; later saves update it. The server owns the
   * computed totals and the audit verdict.
   */
  const persistQuote = useCallback(async (q: Quotation) => {
    if (!session || !isSetup) return;
    setSaveState('saving');
    try {
      const spec = toSpec(q);
      const result = currentDocId
        ? await updateDocument(currentDocId, spec)
        : await createDocument(spec);
      if (!currentDocId) {
        setCurrentDocId(result.document.id);
        await refreshUsage();
      }
      setAudit(result.audit);
      await refreshDocuments();
      setSaveState('saved');
    } catch (err) {
      setSaveState('error');
      if (err instanceof ApiError && err.code === 'quota_exceeded') {
        alert('وصلت للحد الأقصى من المستندات في باقتك هذا الشهر. قم بترقية الباقة للمتابعة.');
      }
    }
  }, [session, isSetup, currentDocId, toSpec, refreshDocuments, refreshUsage]);

  /** Debounced auto-save: the editor fires on every keystroke. */
  const saveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const queueSave = useCallback((q: Quotation) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void persistQuote(q); }, 1200);
  }, [persistQuote]);

  const handleAiGenerate = async () => {
    if (!prompt && !attachFile && !audioClip) return;
    setIsGenerating(true);
    try {
      // Extraction runs on the server, behind auth and the audit gate. There is
      // deliberately no browser-side model call: that would ship an LLM key to
      // every visitor.
      const result = await extractQuotation(prompt, quote, {
        file: attachFile ?? undefined,
        audio: audioClip ?? undefined,
      });
      const generated: Partial<Quotation> = result.patch;
      setAudit(result.audit);
      setQuote(prev => {
        const newItems = generated.items || prev.items;
        const subtotal = newItems.reduce((acc, item) => acc + item.total, 0);
        const discount = generated.discount ?? prev.discount ?? 0;
        const taxRate = generated.taxRate ?? prev.taxRate;
        const discountAmount = (subtotal * discount) / 100;
        const taxAmount = ((subtotal - discountAmount) * taxRate) / 100;
        const updated = {
          ...prev,
          title: generated.title || prev.title,
          items: newItems,
          notes: generated.notes || prev.notes,
          paymentTerms: generated.paymentTerms || prev.paymentTerms,
          currency: generated.currency || prev.currency,
          kind: generated.kind ?? prev.kind,
          discount,
          taxRate,
          dueDate: generated.dueDate ?? prev.dueDate,
          poNumber: generated.poNumber ?? prev.poNumber,
          amountPaid: generated.amountPaid ?? prev.amountPaid,
          subtotal,
          taxAmount,
          totalAmount: subtotal - discountAmount + taxAmount,
        };
        queueSave(updated); return updated;
      });
      setAttachFile(null);
      setAudioClip(null);
      setActiveTab('items');
    } catch (error) { alert(error instanceof Error ? error.message : "Error"); } finally { setIsGenerating(false); }
  };

  /** Record a voice note in the browser and hand it to the extractor. */
  const toggleRecording = async () => {
    if (isRecording) {
      recorderRef.current?.stop();
      setIsRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      alert('المتصفح لا يدعم التسجيل الصوتي');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const type = recorder.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : 'webm';
        setAudioClip(new File(chunks, `note.${ext}`, { type }));
      };
      recorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      alert('تعذر الوصول للميكروفون');
    }
  };

  /** Ask the AI design director to plan the deck and preview it inline. */
  const handlePlanDesign = async () => {
    setIsDesigning(true);
    try {
      const result = await planDesign(toSpec(quote), quote.brand);
      setDesign(result);
      const updated = { ...quote, templateId: (result.direction as TemplateType) || quote.templateId };
      setQuote(updated);
      queueSave(updated);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'تعذر توليد التصميم');
    } finally {
      setIsDesigning(false);
    }
  };

  const updateItem = (id: string, updates: Partial<QuoteItem>) => {
    const newItems = quote.items.map(item => { if (item.id === id) { const updated = { ...item, ...updates }; updated.total = (updated.quantity || 0) * (updated.unitPrice || 0); return updated; } return item; });
    const updated = { ...quote, items: newItems }; setQuote(updated); queueSave(updated);
  };

  const deleteSaved = async (id: string) => {
    setSavedQuotes(prev => prev.filter(d => d.id !== id));
    if (currentDocId === id) setCurrentDocId(null);
    try { await deleteDocument(id); } catch { await refreshDocuments(); }
  };

  /** Archive or restore a document; history and rendered files are kept. */
  const toggleArchive = async (doc: DocumentRecord) => {
    const archived = !doc.archived_at;
    setSavedQuotes(prev => prev.filter(d => d.id !== doc.id));
    try {
      await archiveDocument(doc.id, archived);
    } catch {
      /* re-sync below */
    }
    await refreshDocuments();
  };

  /** Open a saved document: its spec becomes the working quotation. */
  const openSaved = async (doc: DocumentRecord) => {
    try {
      const { document } = await getDocument(doc.id);
      const spec = document.spec as {
        kind?: DocumentKind; title?: string; currency?: string; language?: DocumentLanguage;
        client?: { name?: string; address?: string; email?: string; phone?: string };
        items?: { description: string; qty: number; uom: string; unitPrice: number | null; total?: number }[];
        taxRate?: number | null; discount?: number | null; notes?: string; paymentTerms?: string; serial?: string; date?: string;
        dueDate?: string; poNumber?: string; amountPaid?: number | null;
      };
      const items: QuoteItem[] = (spec.items ?? []).map((it, i) => ({
        id: `${doc.id}-${i}`,
        description: it.description,
        quantity: it.qty,
        unitPrice: it.unitPrice ?? 0,
        total: it.total ?? (it.unitPrice ?? 0) * it.qty,
        uom: it.uom,
      }));
      setQuote((prev) => ({
        ...prev,
        id: doc.id,
        serialNumber: spec.serial ?? prev.serialNumber,
        title: spec.title ?? prev.title,
        currency: spec.currency ?? prev.currency,
        documentLanguage: spec.language ?? prev.documentLanguage,
        client: { ...prev.client, ...(spec.client ?? {}) },
        items,
        taxRate: spec.taxRate ?? prev.taxRate,
        notes: spec.notes ?? '',
        paymentTerms: spec.paymentTerms ?? '',
        kind: spec.kind ?? prev.kind,
        discount: spec.discount ?? 0,
        dueDate: spec.dueDate,
        poNumber: spec.poNumber,
        amountPaid: spec.amountPaid ?? 0,
      }));
      setAudit(document.audit);
      setCurrentDocId(doc.id);
      setActiveTab('details');
    } catch (error) {
      alert(error instanceof Error ? error.message : 'تعذر فتح المستند');
    }
  };

  /** Start a blank quotation; the next save creates a new document. */
  const newQuote = () => {
    setQuote(INITIAL_QUOTE());
    setCurrentDocId(null);
    setAudit(null);
    setDesign(null);
    setActiveTab('details');
  };

  const handleRegenerateSerial = () => {
    const newSerial = generateNewSerial(quote.kind);
    const updated = { ...quote, serialNumber: newSerial };
    setQuote(updated);
    queueSave(updated);
  };

  const handleLogout = async () => {
    try { await apiLogout(); } catch { /* clearing the token is enough */ }
    setToken(null);
    setSession(null);
    setQuote(INITIAL_QUOTE());
    setSavedQuotes([]);
    setCurrentDocId(null);
  };

  /** Download a brand-locked file from the server engine. */
  const downloadRendered = async (format: 'docx' | 'pdf' | 'pptx' | 'xlsx') => {
    if (!currentDocId) {
      alert('احفظ المستند أولاً');
      return;
    }
    try {
      const blob = await renderDocument(currentDocId, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${quote.serialNumber || 'document'}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'تعذر التصدير');
    }
  };

  /**
   * Release the document through the server's send gate. `blocked` is refused;
   * a `review` verdict is re-sent with acknowledgement so a human can sign off
   * on the warnings they have seen.
   */
  const handleSend = async (acknowledge = false) => {
    if (!currentDocId) {
      alert('احفظ المستند أولاً');
      return;
    }
    setSending(true);
    setSentInfo(null);
    try {
      const result = await sendDocument(currentDocId, { acknowledge });
      setSentInfo(`تم إرسال ${result.document.serial ?? 'المستند'}${result.acknowledged ? ' مع تأكيد التحذيرات' : ''}`);
      await refreshDocuments();
    } catch (error) {
      if (error instanceof SendBlockedError) {
        if (error.reason === 'review_unacknowledged' && confirm(`فيه ${error.blocking.length} تحذير. إرسال مع التأكيد؟`)) {
          setSending(false);
          return handleSend(true);
        }
        alert(error.hint ?? 'المستند ممنوع من الإرسال');
      } else {
        alert(error instanceof Error ? error.message : 'تعذر الإرسال');
      }
    } finally {
      setSending(false);
    }
  };

  /** The org's current plan row, used to gate channel features in the UI. */
  const currentPlan = plans.find((p) => p.id === session?.plan) ?? session?.planDetail ?? null;

  /** Open a document the agent referenced, then switch to the editor view. */
  const openFromAgent = async (id: string) => {
    try {
      const { document } = await getDocument(id);
      await openSaved({ id: document.id, serial: document.serial } as DocumentRecord);
      setView('editor');
    } catch (error) {
      alert(error instanceof Error ? error.message : 'تعذر فتح المستند');
    }
  };

  if (!authChecked) {
    return <div className="min-h-screen bg-ink flex items-center justify-center text-white font-black" dir="rtl">جارٍ التحميل…</div>;
  }

  if (!session) {
    return <AuthGate onAuthenticated={() => { me().then(setSession).catch(() => setToken(null)); }} />;
  }

  if (!isSetup) {
    return (
      <OnboardingWizard
        session={session}
        onComplete={handleOnboardingComplete}
        onSkip={() => setIsSetup(true)}
      />
    );
  }

  const navigate = (s: AppSection) => {
    setSection(s);
    setView('agent');
  };

  if (view === 'agent') {
    return (
      <AppShell
        section={section}
        onNavigate={navigate}
        isAdmin={session.isPlatformAdmin}
        orgName={session.org_name}
        planName={currentPlan?.name}
        usage={{ used: session.usage?.documentsCreated ?? 0, limit: session.planDetail?.documentsPerMonth ?? null }}
        unread={unread}
        notifications={<NotificationsBell onUnreadChange={setUnread} />}
      >
        {section === 'agent' && <AgentConsole onOpenDocument={(id) => void openFromAgent(id)} />}
        {section === 'documents' && (
          <DocumentsLibrary scope="active" onOpen={(doc) => void openSaved(doc)} />
        )}
        {section === 'archive' && (
          <DocumentsLibrary scope="archived" onOpen={(doc) => void openSaved(doc)} />
        )}
        {section === 'channels' && <div className="h-full overflow-y-auto custom-scroll"><ChannelsPanel plan={currentPlan} /></div>}
        {section === 'billing' && (
          <div className="h-full overflow-y-auto custom-scroll">
            <BillingPanel currentPlan={session.plan ?? 'free'} onPlanChanged={() => void refreshUsage()} />
          </div>
        )}
        {section === 'brand' && (
          <div className="h-full overflow-y-auto custom-scroll">
            <OnboardingWizard session={session} onComplete={handleOnboardingComplete} onSkip={() => navigate('agent')} />
          </div>
        )}
        {section === 'contact' && <div className="h-full overflow-y-auto custom-scroll"><ContactPanel /></div>}
        {section === 'admin' && session.isPlatformAdmin && (
          <div className="h-full overflow-y-auto custom-scroll"><AdminPanel /></div>
        )}
        {section === 'templates' && (
          <div className="mx-auto max-w-2xl p-4 lg:p-8">
            <h2 className="mb-3 flex items-center gap-2 font-serif text-2xl text-ink"><SwatchIcon className="h-6 w-6 text-clay" /> القوالب</h2>
            <div className="rounded-2xl border border-[#E5E0D6] bg-paper-card p-5">
              <p className="text-[13px] leading-relaxed text-ink-faint">
                القوالب الجاهزة بتيجي من هوية شركتك. القوالب المخصّصة والتصميم اليدوي بيتم من تبويب «القوالب» جوه المحرر.
              </p>
              <button type="button" onClick={() => setView('editor')} className="mt-3 rounded-xl bg-clay px-4 py-2.5 text-[13px] font-bold text-white hover:bg-clay-dark">
                افتح المحرر
              </button>
            </div>
          </div>
        )}
        {(section === 'account' || section === 'memory' || section === 'privacy' || section === 'personalization') && (
          <div className="h-full overflow-y-auto custom-scroll">
            <SettingsPanel section={section} session={session} onLogout={() => void handleLogout()} onReopenBrand={() => navigate('brand')} />
          </div>
        )}
      </AppShell>
    );
  }

  return (
    <AppShell
      section={section}
      onNavigate={navigate}
      isAdmin={session.isPlatformAdmin}
      orgName={session.org_name}
      planName={currentPlan?.name}
      usage={{ used: session.usage?.documentsCreated ?? 0, limit: session.planDetail?.documentsPerMonth ?? null }}
      unread={unread}
      notifications={<NotificationsBell onUnreadChange={setUnread} />}
    >
    <div className={`flex h-full flex-col lg:flex-row bg-paper overflow-hidden text-right font-tajawal`} dir="rtl">
      <div className="w-full lg:w-[500px] bg-white border-l border-[#E5E0D6] flex flex-col h-full shadow-2xl z-20 no-print">
        <div className="p-8 border-b border-[#E5E0D6] bg-ink text-white shrink-0 flex justify-between items-center">
          <h1 className="text-3xl font-black flex items-center gap-3 tracking-tighter"><SparklesIcon className="h-9 w-9 text-clay" />Monarch</h1>
          <div className="flex items-center gap-2">
            {session.usage && (
              <span className="text-[10px] font-black px-3 py-1.5 rounded-full tracking-widest bg-white/10" title={`باقة ${session.planDetail?.name ?? session.plan}`}>
                {session.usage.documentsCreated}
                {session.planDetail?.documentsPerMonth != null ? `/${session.planDetail.documentsPerMonth}` : ''} مستند
              </span>
            )}
            <span className={`text-[10px] font-black px-3 py-1.5 rounded-full tracking-widest ${saveState === 'error' ? 'bg-red-500/80' : saveState === 'saving' ? 'bg-clay/80' : 'bg-emerald-500/80'}`}>
              {saveState === 'error' ? 'فشل الحفظ' : saveState === 'saving' ? 'جارٍ الحفظ…' : 'محفوظ'}
            </span>
            <NotificationsBell />
            <button onClick={() => setView('agent')} className="text-[10px] bg-white/10 px-4 py-2 rounded-full font-black hover:bg-clay-dark transition-all tracking-widest uppercase">الموظف الذكي</button>
            <button onClick={() => setIsSetup(false)} className="text-[10px] bg-white/10 px-4 py-2 rounded-full font-black hover:bg-white/20 transition-all tracking-widest uppercase">تعديل الهوية</button>
            <button onClick={handleLogout} className="text-[10px] bg-white/10 px-4 py-2 rounded-full font-black hover:bg-white/20 transition-all tracking-widest uppercase">خروج</button>
          </div>
        </div>

        <div className="flex bg-paper-rail shrink-0 border-b border-[#E5E0D6] p-2 gap-2">
          {(['details', 'items', 'design', 'channels', 'billing', 'contact', ...(session?.isPlatformAdmin ? (['admin'] as const) : []), 'saved'] as const).map((tab) => (
            <button key={tab} onClick={() => setActiveTab(tab)} className={`flex-1 py-4 text-[11px] font-black transition-all rounded-2xl ${activeTab === tab ? 'bg-clay text-white shadow-xl shadow-[0_10px_30px_-14px_rgba(201,100,66,.4)]' : 'text-ink-faint hover:bg-[#E5E0D6] hover:text-ink-muted'}`}>
              {tab === 'details' ? 'المعلومات' : tab === 'items' ? 'البنود' : tab === 'design' ? 'القوالب' : tab === 'channels' ? 'القنوات' : tab === 'billing' ? 'الباقة' : tab === 'contact' ? 'تواصل معنا' : tab === 'admin' ? 'المنصة' : 'الأرشيف'}
            </button>
          ))}
        </div>

        <div className="p-8 space-y-8 flex-grow overflow-y-auto custom-scroll">
          {activeTab === 'details' && (
            <div className="space-y-8 animate-in slide-in-from-right duration-300">
              <section className="bg-clay p-8 rounded-[2rem] text-white shadow-2xl relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -mr-16 -mt-16 blur-3xl"></div>
                <label className="flex items-center gap-2 text-sm font-black mb-4 uppercase tracking-widest"><SparklesIcon className="h-5 w-5" />التوليد بالذكاء الاصطناعي</label>
                <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="صف عرض السعر... مثلاً: 'صيانة مكيفات لمكتب'" className="w-full p-5 bg-white/10 border-white/20 rounded-2xl text-sm h-32 resize-none placeholder-white/40 focus:bg-white/20 transition-all outline-none font-bold" />

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <label className="cursor-pointer flex items-center gap-2 text-xs font-black bg-white/10 hover:bg-white/20 px-4 py-2.5 rounded-xl transition-all">
                    <PaperClipIcon className="h-4 w-4" />
                    ملف المتطلبات
                    <input type="file" accept=".txt,.md,.csv,.json,.yaml,.yml,text/*" className="hidden" onChange={(e) => setAttachFile(e.target.files?.[0] ?? null)} />
                  </label>
                  <button type="button" onClick={toggleRecording} className={`flex items-center gap-2 text-xs font-black px-4 py-2.5 rounded-xl transition-all ${isRecording ? 'bg-red-500 text-white animate-pulse' : 'bg-white/10 hover:bg-white/20'}`}>
                    <MicrophoneIcon className="h-4 w-4" />
                    {isRecording ? 'إيقاف التسجيل' : 'فويس نوت'}
                  </button>
                </div>

                {(attachFile || audioClip) && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {attachFile && (
                      <span className="flex items-center gap-2 text-[11px] font-bold bg-white/15 px-3 py-1.5 rounded-lg">
                        <DocumentTextIcon className="h-3.5 w-3.5" />{attachFile.name}
                        <button onClick={() => setAttachFile(null)} aria-label="إزالة الملف"><XMarkIcon className="h-3.5 w-3.5" /></button>
                      </span>
                    )}
                    {audioClip && (
                      <span className="flex items-center gap-2 text-[11px] font-bold bg-white/15 px-3 py-1.5 rounded-lg">
                        <MicrophoneIcon className="h-3.5 w-3.5" />تسجيل صوتي
                        <button onClick={() => setAudioClip(null)} aria-label="إزالة التسجيل"><XMarkIcon className="h-3.5 w-3.5" /></button>
                      </span>
                    )}
                  </div>
                )}

                <button onClick={handleAiGenerate} disabled={isGenerating || (!prompt && !attachFile && !audioClip)} className="w-full mt-4 bg-white text-clay-dark font-black py-4 rounded-[1.2rem] flex items-center justify-center gap-3 hover:bg-paper-bubble transition-all disabled:opacity-50 shadow-xl">
                  {isGenerating ? <ArrowPathIcon className="h-6 w-6 animate-spin" /> : 'إنشاء بذكاء'}
                </button>
              </section>

              <section className="space-y-3">
                <h3 className="text-xs font-black text-ink-faint uppercase tracking-widest px-2">نوع المستند</h3>
                <div className="grid grid-cols-2 gap-3">
                  {([['quote', 'عرض سعر'], ['invoice', 'فاتورة']] as const).map(([k, label]) => (
                    <button
                      key={k}
                      onClick={() => {
                        const nextKind: DocumentKind = k;
                        const q = { ...quote, kind: nextKind, title: quote.title || (nextKind === 'invoice' ? 'فاتورة' : 'عرض سعر') };
                        setQuote(q); queueSave(q);
                      }}
                      className={`py-4 rounded-2xl text-sm font-black transition-all ${quote.kind === k ? 'bg-clay text-white shadow-xl shadow-[0_10px_30px_-14px_rgba(201,100,66,.4)]' : 'bg-paper-bubble text-ink-faint hover:bg-[#E5E0D6]'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </section>

              {quote.kind === 'invoice' && (
                <section className="space-y-4 bg-clay/[0.07] border-4 border-clay/20 rounded-[1.5rem] p-5">
                  <h3 className="text-xs font-black text-clay-dark uppercase tracking-widest">بيانات الفاتورة</h3>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-clay-dark/70 mr-1 uppercase">تاريخ الاستحقاق</label>
                    <input type="date" className="w-full p-4 bg-white rounded-2xl text-sm font-bold border-none" value={quote.dueDate ?? ''} onChange={e => { const q = { ...quote, dueDate: e.target.value }; setQuote(q); queueSave(q); }} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-clay-dark/70 mr-1 uppercase">أمر الشراء</label>
                      <input className="w-full p-4 bg-white rounded-2xl text-sm font-bold border-none" value={quote.poNumber ?? ''} onChange={e => { const q = { ...quote, poNumber: e.target.value }; setQuote(q); queueSave(q); }} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-clay-dark/70 mr-1 uppercase">المدفوع</label>
                      <input type="number" className="w-full p-4 bg-white rounded-2xl text-sm font-bold border-none" value={quote.amountPaid ?? 0} onChange={e => { const q = { ...quote, amountPaid: Number(e.target.value) }; setQuote(q); queueSave(q); }} />
                    </div>
                  </div>
                </section>
              )}

              <section className="space-y-4">
                <h3 className="text-xs font-black text-ink-faint uppercase tracking-widest px-2">الضرائب والخصم</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-ink-faint mr-1 uppercase">نسبة الضريبة %</label>
                    <input type="number" className="w-full p-4 bg-paper-bubble rounded-2xl text-sm font-black border-none" value={quote.taxRate} onChange={e => { const q = { ...quote, taxRate: Number(e.target.value) }; setQuote(q); queueSave(q); }} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-ink-faint mr-1 uppercase">الخصم %</label>
                    <input type="number" className="w-full p-4 bg-paper-bubble rounded-2xl text-sm font-black border-none" value={quote.discount ?? 0} onChange={e => { const q = { ...quote, discount: Number(e.target.value) }; setQuote(q); queueSave(q); }} />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-ink-faint mr-1 uppercase">شروط الدفع</label>
                  <input className="w-full p-4 bg-paper-bubble rounded-2xl text-sm font-bold border-none" placeholder="50% مقدم و50% عند التسليم" value={quote.paymentTerms} onChange={e => { const q = { ...quote, paymentTerms: e.target.value }; setQuote(q); queueSave(q); }} />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-ink-faint mr-1 uppercase">ملاحظات</label>
                  <textarea className="w-full p-4 bg-paper-bubble rounded-2xl text-sm font-bold border-none h-24 resize-none" value={quote.notes} onChange={e => { const q = { ...quote, notes: e.target.value }; setQuote(q); queueSave(q); }} />
                </div>
              </section>

              <div className="space-y-6">
                <h3 className="text-xs font-black text-ink-faint uppercase tracking-widest px-2 flex items-center gap-2">
                  <HashtagIcon className="h-4 w-4" /> المرجع والعنوان
                </h3>
                <div className="space-y-4">
                  <div className="relative group">
                    <input 
                      placeholder="عنوان عرض السعر" 
                      className="w-full p-5 bg-paper-bubble rounded-3xl border-none focus:ring-8 ring-paper-bubble transition-all font-black text-lg pr-12" 
                      value={quote.title} 
                      onChange={e => { const q = { ...quote, title: e.target.value }; setQuote(q); queueSave(q); }} 
                    />
                    <PencilSquareIcon className="h-6 w-6 absolute right-5 top-1/2 -translate-y-1/2 text-[#cdc9be]" />
                  </div>
                  <div className="flex gap-3">
                    <div className="relative flex-grow">
                      <input 
                        placeholder="الرقم التسلسلي" 
                        className="w-full p-5 bg-paper-bubble rounded-3xl border-none focus:ring-8 ring-paper-bubble transition-all font-bold text-sm" 
                        value={quote.serialNumber} 
                        onChange={e => { const q = { ...quote, serialNumber: e.target.value }; setQuote(q); queueSave(q); }} 
                      />
                    </div>
                    <button 
                      onClick={handleRegenerateSerial}
                      title="توليد رقم جديد"
                      className="bg-paper-bubble p-5 rounded-3xl hover:bg-[#E5E0D6] text-clay transition-all"
                    >
                      <ArrowPathRoundedSquareIcon className="h-6 w-6" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-5">
                <h3 className="text-xs font-black text-ink-faint uppercase tracking-widest px-2 flex items-center gap-2">
                  <UserIcon className="h-4 w-4" /> بيانات العميل
                </h3>
                <input placeholder="اسم العميل" className="w-full p-5 bg-paper-bubble rounded-3xl border-none focus:ring-8 ring-paper-bubble transition-all font-black" value={quote.client.name} onChange={e => { const q = { ...quote, client: { ...quote.client, name: e.target.value } }; setQuote(q); queueSave(q); }} />
                <input placeholder="عنوان العميل" className="w-full p-5 bg-paper-bubble rounded-3xl border-none focus:ring-8 ring-paper-bubble transition-all font-bold" value={quote.client.address} onChange={e => { const q = { ...quote, client: { ...quote.client, address: e.target.value } }; setQuote(q); queueSave(q); }} />
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-ink-faint mr-2 uppercase tracking-tighter">العملة الحالية</label>
                  <select className="w-full p-5 bg-paper-bubble rounded-3xl text-sm appearance-none cursor-pointer border-none ring-1 ring-[#E5E0D6] font-black" value={quote.currency} onChange={e => { const q = { ...quote, currency: e.target.value }; setQuote(q); queueSave(q); }}>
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
                        ? 'bg-clay/[0.07] border-clay/30'
                        : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black uppercase tracking-widest text-ink-faint">مراجعة Monarch</span>
                    <span
                      className={`text-xs font-black px-3 py-1 rounded-full text-white ${
                        audit.verdict === 'blocked'
                          ? 'bg-red-500'
                          : audit.verdict === 'review'
                            ? 'bg-clay'
                            : 'bg-emerald-500'
                      }`}
                    >
                      {audit.verdict === 'blocked' ? 'ممنوع الإرسال' : audit.verdict === 'review' ? 'يحتاج مراجعة' : 'جاهز للإرسال'}
                    </span>
                  </div>
                  {audit.findings.length > 0 ? (
                    <ul className="space-y-1">
                      {audit.findings.map((f, i) => (
                        <li key={i} className="text-xs font-bold text-ink-muted flex gap-2">
                          <span className="font-mono text-[10px] text-ink-faint">{f.code}</span>
                          <span>{f.message}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs font-bold text-emerald-700">لا توجد ملاحظات — المستند مطابق للهوية والأرقام.</p>
                  )}
                  <div className="flex items-center gap-3 pt-2">
                    <button
                      onClick={() => handleSend(false)}
                      disabled={sending || audit.verdict === 'blocked' || !currentDocId}
                      className={`flex-1 py-3 rounded-2xl text-sm font-black transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${
                        audit.verdict === 'blocked'
                          ? 'bg-[#E5E0D6] text-ink-faint'
                          : audit.verdict === 'review'
                            ? 'bg-clay text-white hover:bg-clay-dark'
                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {sending
                        ? 'جارٍ الإرسال…'
                        : audit.verdict === 'blocked'
                          ? 'ممنوع الإرسال — صلّح الأخطاء'
                          : audit.verdict === 'review'
                            ? 'إرسال مع تأكيد التحذيرات'
                            : 'إرسال المستند'}
                    </button>
                  </div>
                  {sentInfo && <p className="text-xs font-black text-emerald-700">{sentInfo}</p>}
                </div>
              )}
              <div className="flex justify-between items-center px-2">
                <h3 className="font-black text-ink text-xl tracking-tight">بنود العرض</h3>
                <button onClick={() => { const q = { ...quote, items: [...quote.items, { id: Math.random().toString(36).substr(2, 9), description: 'بند جديد', quantity: 1, unitPrice: 0, total: 0, uom: 'وحدة' }] }; setQuote(q); queueSave(q); }} className="bg-clay text-white p-3 rounded-2xl hover:bg-clay-dark transition-all shadow-lg"><PlusIcon className="h-6 w-6" /></button>
              </div>
              {quote.items.length === 0 && <div className="text-center py-24 bg-paper-rail border-4 border-dashed border-[#E5E0D6] rounded-[2.5rem] text-ink-faint text-sm font-black">أضف بنوداً لعرض السعر</div>}
              {quote.items.map(item => (
                <div key={item.id} className="p-6 bg-white rounded-3xl border-2 border-[#E5E0D6] space-y-4 shadow-sm group relative hover:border-[#E5E0D6] transition-all">
                   <button onClick={() => { const q = { ...quote, items: quote.items.filter(i => i.id !== item.id) }; setQuote(q); queueSave(q); }} className="absolute -left-2 -top-2 bg-red-100 text-red-600 p-2 rounded-full opacity-0 group-hover:opacity-100 transition-all hover:bg-red-200"><TrashIcon className="h-4 w-4" /></button>
                  <input className="w-full bg-paper-rail p-4 rounded-xl text-sm font-black border-none ring-1 ring-[#E5E0D6]" value={item.description} onChange={e => updateItem(item.id, { description: e.target.value })} />
                  <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1"><label className="text-[10px] font-black opacity-30 mr-1 uppercase">الكمية</label><input type="number" className="w-full p-3 bg-paper-rail rounded-xl text-sm font-bold border-none" value={item.quantity} onChange={e => updateItem(item.id, { quantity: Number(e.target.value) })} /></div>
                    <div className="space-y-1"><label className="text-[10px] font-black opacity-30 mr-1 uppercase">الوحدة</label><input className="w-full p-3 bg-paper-rail rounded-xl text-sm font-bold border-none" value={item.uom} onChange={e => updateItem(item.id, { uom: e.target.value })} /></div>
                    <div className="space-y-1"><label className="text-[10px] font-black opacity-30 mr-1 uppercase">السعر</label><input type="number" className="w-full p-3 bg-paper-rail rounded-xl text-sm font-black border-none" value={item.unitPrice} onChange={e => updateItem(item.id, { unitPrice: Number(e.target.value) })} /></div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'design' && (
            <div className="space-y-8 animate-in slide-in-from-right duration-300">
              <section className="bg-ink p-8 rounded-[2rem] text-white shadow-2xl space-y-4 relative overflow-hidden">
                <div className="absolute -top-16 -left-16 w-40 h-40 bg-clay/20 rounded-full blur-3xl"></div>
                <label className="flex items-center gap-2 text-sm font-black uppercase tracking-widest"><SwatchIcon className="h-5 w-5" />مدير التصميم بالذكاء الاصطناعي</label>
                <p className="text-xs font-bold text-white/50 leading-relaxed">يختار الاتجاه البصري ويوزّع الشرائح بنفسه — بدون قالب ثابت. النتيجة قابلة للمراجعة قبل الإرسال.</p>
                <button onClick={handlePlanDesign} disabled={isDesigning || quote.items.length === 0} className="w-full bg-white text-ink font-black py-4 rounded-[1.2rem] flex items-center justify-center gap-3 hover:bg-paper-bubble transition-all disabled:opacity-40 shadow-xl">
                  {isDesigning ? <ArrowPathIcon className="h-6 w-6 animate-spin" /> : <SparklesIcon className="h-6 w-6" />}
                  {design ? 'إعادة توليد التصميم' : 'توليد التصميم'}
                </button>
                {quote.items.length === 0 && <p className="text-[10px] font-black text-clay/80 text-center">أضف بنوداً أولاً</p>}

                {design && (
                  <div className="pt-4 border-t border-white/10 space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-widest text-white/40">الاتجاه البصري</span>
                      <span className={`text-[10px] font-black px-3 py-1 rounded-full ${design.source === 'ai' ? 'bg-emerald-500' : 'bg-ink-faint'}`}>
                        {design.source === 'ai' ? 'توليد بالذكاء' : 'قواعد احتياطية'}
                      </span>
                    </div>
                    <p className="text-2xl font-black tracking-tight">{design.direction}</p>
                    {design.rationale && <p className="text-xs font-bold text-white/60 leading-relaxed">{design.rationale}</p>}
                    {design.skillDetails && design.skillDetails.length > 0 ? (
                      <div className="space-y-2">
                        {design.skillDetails.map((skill) => (
                          <div key={skill.id} className="bg-white/5 rounded-xl px-3 py-2">
                            <span className="text-[10px] font-black uppercase tracking-tighter">{skill.title}</span>
                            <p className="text-[10px] font-bold text-white/50 leading-snug mt-0.5">{skill.reason}</p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {design.skills.map(skill => (
                          <span key={skill} className="text-[10px] font-black bg-white/10 px-3 py-1.5 rounded-full uppercase tracking-tighter">{skill}</span>
                        ))}
                      </div>
                    )}
                    <div className="space-y-2">
                      <span className="text-[10px] font-black uppercase tracking-widest text-white/40">{design.archetypes.length} شرائح</span>
                      <div className="flex flex-wrap gap-1.5">
                        {design.archetypes.map((a, i) => (
                          <span key={i} className="text-[10px] font-mono bg-clay/20 text-[#cdc9be] px-2 py-1 rounded-lg">{i + 1}. {a}</span>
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
                  <h3 className="font-black text-ink text-sm uppercase tracking-widest px-2">معاينة التصميم</h3>
                  <iframe
                    title="deck-preview"
                    srcDoc={design.html}
                    className="w-full h-[420px] rounded-[2rem] border-4 border-[#E5E0D6] bg-ink"
                  />
                </section>
              )}

              <section className="space-y-4">
                <h3 className="font-black text-ink text-sm uppercase tracking-widest px-2">اللغة والخطوط</h3>
                <div className="flex gap-2">
                  <button onClick={() => setQuote(q => ({ ...q, documentLanguage: 'ar' }))} className={`flex-1 py-4 rounded-2xl text-xs font-black transition-all ${quote.documentLanguage === 'ar' ? 'bg-clay text-white shadow-xl shadow-[0_10px_30px_-14px_rgba(201,100,66,.4)]' : 'bg-paper-bubble text-ink-faint'}`}>العربية</button>
                  <button onClick={() => setQuote(q => ({ ...q, documentLanguage: 'en' }))} className={`flex-1 py-4 rounded-2xl text-xs font-black transition-all ${quote.documentLanguage === 'en' ? 'bg-clay text-white shadow-xl shadow-[0_10px_30px_-14px_rgba(201,100,66,.4)]' : 'bg-paper-bubble text-ink-faint'}`}>English</button>
                </div>
                <select className="w-full p-5 bg-paper-bubble rounded-3xl text-sm appearance-none font-black border-none cursor-pointer" value={quote.fontFamily} onChange={e => setQuote(q => ({ ...q, fontFamily: e.target.value as FontType }))}>
                  {FONTS.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </section>
              <section className="space-y-4">
                <h3 className="font-black text-ink text-sm uppercase tracking-widest px-2">القوالب المختارة</h3>
                <div className="grid grid-cols-1 gap-4">
                  {TEMPLATES.map(t => (
                    <button key={t.id} onClick={() => setQuote(q => ({ ...q, templateId: t.id }))} className={`p-6 rounded-[2rem] border-4 transition-all text-right flex flex-col gap-2 ${quote.templateId === t.id ? 'border-clay bg-paper-bubble shadow-xl' : 'border-[#E5E0D6] hover:border-[#E5E0D6] bg-white'}`}>
                      <div className="flex justify-between items-center"><span className="font-black text-ink text-lg">{t.name}</span>{quote.templateId === t.id && <CheckBadgeIcon className="h-6 w-6 text-clay" />}</div>
                      <div className="text-[10px] text-ink-faint font-bold leading-relaxed opacity-60">{t.description}</div>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}
          
          {activeTab === 'channels' && <ChannelsPanel plan={currentPlan} />}
          {activeTab === 'billing' && (
            <BillingPanel currentPlan={session?.plan ?? 'free'} onPlanChanged={() => void refreshUsage()} />
          )}
          {activeTab === 'contact' && <ContactPanel />}
          {activeTab === 'admin' && session?.isPlatformAdmin && <AdminPanel />}

          {activeTab === 'saved' && (
            <div className="space-y-4 animate-in slide-in-from-right duration-300">
              <div className="flex justify-between items-center mb-2">
                <h3 className="font-black text-ink text-lg">الأرشيف والمحفوظات</h3>
                <button onClick={newQuote} className="bg-[#E5E0D6] text-clay-dark text-[10px] px-5 py-2 rounded-full font-black shadow-sm">+ عرض جديد</button>
              </div>
              <div className="flex gap-2 bg-paper-bubble p-1.5 rounded-2xl">
                {([['active', 'النشطة'], ['archived', 'المؤرشفة'], ['all', 'الكل']] as const).map(([scope, label]) => (
                  <button
                    key={scope}
                    onClick={() => setDocScope(scope)}
                    className={`flex-1 py-2.5 rounded-xl text-[11px] font-black transition-all ${docScope === scope ? 'bg-white text-clay-dark shadow-sm' : 'text-ink-faint hover:text-ink-soft'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {savedQuotes.length === 0 && <div className="text-center py-24 text-[#cdc9be] text-sm font-black italic bg-paper-rail rounded-[2rem] border-4 border-dashed border-[#E5E0D6]">{docScope === 'archived' ? 'لا توجد مستندات مؤرشفة' : 'الأرشيف فارغ'}</div>}
              {savedQuotes.map((doc) => (
                <div key={doc.id} className={`p-6 rounded-[1.5rem] border-4 transition-all cursor-pointer group flex flex-col gap-3 ${currentDocId === doc.id ? 'bg-paper-bubble border-clay shadow-md' : doc.archived_at ? 'bg-paper-rail border-[#E5E0D6] opacity-80' : 'bg-white border-[#E5E0D6] hover:border-clay/30'}`} onClick={() => openSaved(doc)}>
                  <div className="flex justify-between items-start">
                    <div>
                      <p className={`font-black text-base ${currentDocId === doc.id ? 'text-ink' : 'text-ink'}`}>{doc.client_name || doc.serial || 'مستند'}</p>
                      <p className="text-[10px] opacity-40 font-black mt-1 tracking-widest">
                        <span className="uppercase">{doc.kind === 'invoice' ? 'فاتورة' : doc.kind === 'slides' ? 'سلايدات' : doc.kind === 'sheet' ? 'شيت' : 'عرض سعر'}</span>
                        {' • '}{doc.serial} • {new Date(doc.updated_at ?? doc.created_at).toLocaleDateString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={(e) => { e.stopPropagation(); void toggleArchive(doc); }}
                        title={doc.archived_at ? 'استعادة' : 'أرشفة'}
                        className={`transition-all p-2 rounded-full ${doc.archived_at ? 'text-emerald-400 hover:text-emerald-600 hover:bg-emerald-50' : 'text-[#cdc9be] hover:text-clay-dark hover:bg-clay/[0.07]'}`}
                      >
                        <ArchiveBoxIcon className="h-5 w-5" />
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); void deleteSaved(doc.id); }} className="text-red-300 hover:text-red-600 transition-all p-2 rounded-full hover:bg-red-50"><TrashIcon className="h-5 w-5" /></button>
                    </div>
                  </div>
                  <div className="mt-4 flex justify-between items-center border-t border-[#E5E0D6] pt-3">
                    <span className={`text-xs font-black px-3 py-1.5 rounded-full ${doc.archived_at ? 'text-ink-faint bg-paper-bubble' : doc.status === 'ok' ? 'text-emerald-700 bg-emerald-100' : doc.status === 'blocked' ? 'text-red-700 bg-red-100' : 'text-clay-dark bg-clay/10'}`}>
                      {doc.archived_at ? 'مؤرشف' : doc.status === 'ok' ? 'معتمد' : doc.status === 'blocked' ? 'ممنوع الإرسال' : doc.status === 'sent' ? 'مُرسل' : 'مراجعة'}
                    </span>
                    <ArrowRightIcon className={`h-4 w-4 group-hover:translate-x-[-4px] transition-transform ${currentDocId === doc.id ? 'text-ink' : 'text-[#cdc9be]'}`} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Global Control Bar */}
        <div className="p-10 border-t border-[#E5E0D6] bg-paper-rail shrink-0">
          <div className="flex justify-between items-end mb-8">
            <span className="text-ink-faint text-xs font-black uppercase tracking-[0.2em] mb-1">المجموع الكلي</span>
            <div className="flex items-baseline gap-2"><span className="text-5xl font-black text-ink leading-none tracking-tighter">{quote.totalAmount.toLocaleString()}</span><span className="text-xs font-black text-clay uppercase tracking-widest">{quote.currency}</span></div>
          </div>
          <div className="grid grid-cols-4 gap-2.5">
            <button title="Export PDF" onClick={() => void downloadRendered('pdf')} className="flex flex-col items-center justify-center bg-red-600 text-white p-3.5 rounded-2xl hover:bg-red-700 transition-all shadow-xl shadow-red-100 active:scale-95"><DocumentIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">PDF</span></button>
            <button title="Export Word" onClick={() => void downloadRendered('docx')} className="flex flex-col items-center justify-center bg-clay text-white p-3.5 rounded-2xl hover:bg-clay-dark transition-all shadow-xl shadow-[0_10px_30px_-14px_rgba(201,100,66,.4)] active:scale-95"><DocumentTextIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">DOC</span></button>
            <button title="Export Slides" onClick={() => void downloadRendered('pptx')} className="flex flex-col items-center justify-center bg-orange-600 text-white p-3.5 rounded-2xl hover:bg-orange-700 transition-all shadow-xl shadow-orange-100 active:scale-95"><PresentationChartBarIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">PPTX</span></button>
            <button title="Export Sheet" onClick={() => void downloadRendered('xlsx')} className="flex flex-col items-center justify-center bg-green-700 text-white p-3.5 rounded-2xl hover:bg-green-800 transition-all shadow-xl shadow-green-100 active:scale-95"><TableCellsIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">XLSX</span></button>
            <button title="Export Image" onClick={() => exportToImage('quotation-preview', quote.serialNumber, 'png')} className="flex flex-col items-center justify-center bg-emerald-600 text-white p-3.5 rounded-2xl hover:bg-emerald-700 transition-all shadow-xl shadow-emerald-100 active:scale-95"><PhotoIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">IMG</span></button>
            <button title="Export HTML" onClick={() => exportToHtml('quotation-preview', quote.serialNumber)} className="flex flex-col items-center justify-center bg-sky-500 text-white p-3.5 rounded-2xl hover:bg-sky-600 transition-all shadow-xl shadow-sky-100 active:scale-95"><CodeBracketIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">HTML</span></button>
            <button title="Print View" onClick={() => window.print()} className="flex flex-col items-center justify-center bg-white border-2 border-[#E5E0D6] text-ink-muted p-3.5 rounded-2xl hover:bg-paper-bubble transition-all active:scale-95"><PrinterIcon className="h-6 w-6" /><span className="text-[10px] font-black mt-1.5 uppercase tracking-tighter">PRINT</span></button>
          </div>
        </div>
      </div>

      {/* Main Preview Stage */}
      <div className="flex-grow bg-[#e2e8f0]/40 overflow-y-auto p-12 lg:p-24 flex justify-center items-start scroll-smooth relative">
        <div className="w-full max-w-[880px] origin-top transition-transform duration-500 hover:scale-[1.005]">
          <QuotationPreview quote={quote} id="quotation-preview" onUpdate={(updates) => { const updated = { ...quote, ...updates }; setQuote(updated); queueSave(updated); }} />
        </div>
      </div>
    </div>
    </AppShell>
  );
}
