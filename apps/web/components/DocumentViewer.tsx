import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownTrayIcon,
  PaperAirplaneIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  XCircleIcon,
  PencilSquareIcon,
  XMarkIcon,
  ArrowPathIcon,
  ChatBubbleLeftRightIcon,
} from '@heroicons/react/24/outline';
import {
  getDocument,
  renderDocument,
  renderDocumentPrint,
  sendDocument,
  updateDocument,
  whatsappLink,
  SendBlockedError,
  type DocumentDetail,
  type DocumentRecord,
} from '../services/apiClient';

const VERDICT = {
  ok: { label: 'معتمد', cls: 'bg-emerald-100 text-emerald-700', Icon: CheckCircleIcon },
  review: { label: 'مراجعة', cls: 'bg-amber-100 text-amber-800', Icon: ExclamationTriangleIcon },
  blocked: { label: 'ممنوع الإرسال', cls: 'bg-red-100 text-red-700', Icon: XCircleIcon },
  sent: { label: 'مُرسل', cls: 'bg-sky-100 text-sky-700', Icon: CheckCircleIcon },
} as const;

const LEVEL_CLS = {
  error: 'border-red-200 bg-red-50 text-red-800',
  warn: 'border-amber-200 bg-amber-50 text-amber-900',
  info: 'border-[#E5E0D6] bg-paper-rail text-ink-muted',
} as const;

const FORMATS = [
  { id: 'pdf', label: 'PDF', cls: 'bg-red-600 hover:bg-red-700' },
  { id: 'docx', label: 'Word', cls: 'bg-clay hover:bg-clay-dark' },
  { id: 'pptx', label: 'سلايدات', cls: 'bg-orange-600 hover:bg-orange-700' },
  { id: 'xlsx', label: 'شيت', cls: 'bg-green-700 hover:bg-green-800' },
] as const;

/**
 * The document viewer replaces the old form editor.
 *
 * The AI employee owns the document now, so this view is for reading and
 * approving rather than typing: the numbers, the audit findings and the
 * actions (download, send, edit with the agent) all in one mobile-first page.
 */
export default function DocumentViewer({
  documentId,
  onBack,
  onChanged,
}: {
  documentId: string;
  onBack?: () => void;
  onChanged?: () => void;
}) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    try {
      const { document } = await getDocument(documentId);
      setDoc(document);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل المستند');
    }
  }, [documentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const download = async (format: 'pdf' | 'docx' | 'pptx' | 'xlsx') => {
    setBusy(true);
    setNotice(null);
    try {
      const blob = await renderDocument(documentId, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${doc?.serial ?? 'document'}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'تعذر التصدير');
    } finally {
      setBusy(false);
    }
  };

  const print = async () => {
    setBusy(true);
    setNotice(null);
    try {
      // Open the print-locked HTML in a new tab; the browser paginates it and
      // the user can print or "Save as PDF" with real page breaks.
      const blob = await renderDocumentPrint(documentId);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      // Give the tab a moment to load before releasing the URL.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'تعذر فتح نسخة الطباعة');
    } finally {
      setBusy(false);
    }
  };

  const send = async (ack = false) => {
    setBusy(true);
    setNotice(null);
    try {
      const out = await sendDocument(documentId, { acknowledge: ack });
      setNotice(`تم إرسال ${out.document.serial ?? 'المستند'}${out.acknowledged ? ' مع تأكيد التحذيرات' : ''}`);
      await load();
      onChanged?.();
    } catch (e) {
      if (e instanceof SendBlockedError) {
        setNotice(e.hint ?? 'المستند ممنوع من الإرسال');
      } else {
        setNotice(e instanceof Error ? e.message : 'تعذر الإرسال');
      }
    } finally {
      setBusy(false);
    }
  };

  const shareOnWhatsApp = async () => {
    const s = (doc?.spec ?? {}) as { title?: string; client?: { phone?: string } };
    const phone = s.client?.phone ?? '';
    if (!phone) {
      setNotice('مفيش رقم موبايل للعميل على المستند. ضيفه الأول (أو قوله للموظف يضيفه).');
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const text = `عرض سعر ${doc?.serial ?? ''} من ${s.title ?? ''} — الإجمالي ${doc?.computed.total ?? ''}`;
      const { url } = await whatsappLink(phone, text);
      window.open(url, '_blank', 'noopener');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'تعذر تجهيز رابط واتساب');
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p className="text-[14px] text-ink-muted">{error}</p>
          {onBack && (
            <button type="button" onClick={onBack} className="mt-3 rounded-xl bg-paper-rail px-4 py-2.5 text-[13px] font-bold text-ink">
              رجوع
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!doc) return <div className="grid h-full place-items-center text-[13px] text-ink-faint">…جارٍ التحميل</div>;

  const verdict = VERDICT[doc.status] ?? VERDICT.review;
  const spec = doc.spec as {
    title?: string;
    client?: { name?: string; address?: string; email?: string; phone?: string };
    items?: { description: string; qty: number; uom: string; unitPrice: number | null }[];
    taxRate?: number | null;
    discount?: number | null;
    notes?: string;
    paymentTerms?: string;
  };
  const items = spec.items ?? [];
  const blocking = doc.audit.findings.filter((f) => f.level === 'error');

  return (
    <div className="h-full overflow-y-auto custom-scroll">
      <div className="mx-auto max-w-2xl p-4 pb-28 lg:p-8">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate font-serif text-xl text-ink">{spec.title ?? doc.serial ?? 'مستند'}</h2>
            <p className="text-[12px] text-ink-faint">
              {doc.serial} · {doc.client_name || spec.client?.name || 'بدون عميل'}
            </p>
          </div>
          <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold ${verdict.cls}`}>
            <verdict.Icon className="h-3.5 w-3.5" /> {verdict.label}
          </span>
        </div>

        {notice && (
          <div className="mb-4 rounded-xl border border-[#E5E0D6] bg-paper-rail px-4 py-3 text-[13px] text-ink-muted">{notice}</div>
        )}

        {/* Totals */}
        <section className="mb-4 grid grid-cols-3 gap-2 rounded-2xl border border-[#E5E0D6] bg-paper-card p-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-faint">المجموع الفرعي</p>
            <p className="mt-0.5 text-[15px] font-bold text-ink">{doc.computed.subtotal}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-faint">الضريبة</p>
            <p className="mt-0.5 text-[15px] font-bold text-ink">{doc.computed.taxAmount}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-faint">الإجمالي</p>
            <p className="mt-0.5 text-[15px] font-bold text-clay">{doc.computed.total}</p>
          </div>
        </section>

        {/* Audit */}
        <section className="mb-4 space-y-2">
          <h3 className="px-1 text-[12px] font-bold uppercase tracking-wider text-ink-faint">
            المراجعة ({doc.audit.findings.length})
          </h3>
          {doc.audit.findings.length === 0 ? (
            <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[13px] text-emerald-800">
              مفيش ملاحظات. المستند جاهز.
            </p>
          ) : (
            doc.audit.findings.map((f, i) => (
              <div key={i} className={`rounded-xl border px-4 py-2.5 text-[13px] leading-relaxed ${LEVEL_CLS[f.level]}`}>
                <span className="mr-1 font-mono text-[11px] opacity-60">{f.code}</span>
                {f.message}
              </div>
            ))
          )}
        </section>

        {/* Items */}
        <section className="mb-4 space-y-2">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-[12px] font-bold uppercase tracking-wider text-ink-faint">البنود ({items.length})</h3>
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-bold text-clay hover:bg-clay/10"
            >
              {editing ? <XMarkIcon className="h-4 w-4" /> : <PencilSquareIcon className="h-4 w-4" />}
              {editing ? 'إغلاق' : 'تعديل'}
            </button>
          </div>
          <div className="overflow-hidden rounded-2xl border border-[#E5E0D6] bg-white">
            {items.map((it, i) => (
              <div key={i} className="flex items-center gap-3 border-b border-[#F0ECE2] px-4 py-3 last:border-0">
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-paper-rail text-[11px] font-bold text-ink-faint">{i + 1}</span>
                <div className="min-w-0 flex-grow">
                  <p className="truncate text-[14px] text-ink">{it.description}</p>
                  <p className="text-[11px] text-ink-faint">
                    {it.qty} {it.uom} × {it.unitPrice ?? '—'}
                  </p>
                </div>
              </div>
            ))}
            {items.length === 0 && <p className="px-4 py-4 text-[13px] text-ink-faint">مفيش بنود.</p>}
          </div>
          {editing && (
            <p className="rounded-xl bg-paper-rail px-4 py-3 text-[12px] leading-relaxed text-ink-muted">
              عدّل البنود بالمحادثة: «غيّر سعر البند التاني لـ 500». الموظف الذكي يحدّث المستند ويعيد المراجعة.
            </p>
          )}
        </section>

        {spec.notes && (
          <section className="mb-4 rounded-2xl border border-[#E5E0D6] bg-paper-card p-4">
            <h3 className="mb-1 text-[12px] font-bold uppercase tracking-wider text-ink-faint">ملاحظات</h3>
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{spec.notes}</p>
          </section>
        )}

        {/* Actions */}
        <section className="fixed inset-x-0 bottom-0 border-t border-[#E5E0D6] bg-paper-rail/95 px-4 py-3 backdrop-blur lg:static lg:rounded-2xl lg:border lg:bg-paper-card">
          <p className={`mb-2.5 flex items-center gap-1.5 text-[12px] font-bold ${verdict.cls} rounded-lg px-3 py-2`}>
            <verdict.Icon className="h-3.5 w-3.5" />
            {doc.status === 'blocked'
              ? 'المستند مش هينفع يتبعت قبل ما تصلّح الأخطاء اللي فوق.'
              : doc.status === 'review'
                ? 'راجع التحذيرات اللي فوق، وبعدين ابعت.'
                : doc.status === 'sent'
                  ? 'تم إرسال المستند.'
                  : 'المستند سليم وجاهز للإرسال.'}
          </p>
          <div className="mx-auto flex max-w-2xl flex-wrap items-center gap-2">
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                disabled={busy}
                onClick={() => void download(f.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-[13px] font-bold text-white transition-colors disabled:opacity-40 ${f.cls}`}
              >
                <ArrowDownTrayIcon className="h-4 w-4" /> {f.label}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => void print()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCD4C2] bg-white px-3.5 py-2.5 text-[13px] font-bold text-ink transition-colors hover:border-clay/50 disabled:opacity-40"
            >
              <ArrowPathIcon className="h-4 w-4" /> نسخة طباعة
            </button>
            {doc.status !== 'blocked' && (
              <button
                type="button"
                onClick={shareOnWhatsApp}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 py-2.5 text-[13px] font-bold text-white transition-colors hover:bg-[#1da851]"
              >
                <ChatBubbleLeftRightIcon className="h-4 w-4" /> ابعت واتساب
              </button>
            )}
            {doc.status === 'review' && (
              <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="accent-clay" />
                راجعت التحذيرات
              </label>
            )}
            <button
              type="button"
              disabled={busy || blocking.length > 0 || (doc.status === 'review' && !acknowledged)}
              onClick={() => void send(doc.status === 'review')}
              className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2.5 text-[13px] font-bold text-white transition-colors hover:bg-clay-dark disabled:opacity-40"
            >
              {busy ? <ArrowPathIcon className="h-4 w-4 animate-spin" /> : <PaperAirplaneIcon className="h-4 w-4" />}
              إرسال
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
