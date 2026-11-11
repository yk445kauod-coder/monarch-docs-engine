import React, { useCallback, useEffect, useState } from 'react';
import {
  FolderIcon,
  ArchiveBoxIcon,
  ArrowUturnLeftIcon,
  ArrowPathIcon,
  DocumentTextIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { listDocuments, archiveDocument, type DocumentRecord, type DocumentScope } from '../services/apiClient';

const STATUS: Record<DocumentRecord['status'], { label: string; className: string }> = {
  blocked: { label: 'متوقف', className: 'bg-red-100 text-red-700' },
  review: { label: 'مراجعة', className: 'bg-amber-100 text-amber-800' },
  ok: { label: 'سليم', className: 'bg-emerald-100 text-emerald-700' },
  sent: { label: 'مُرسل', className: 'bg-sky-100 text-sky-700' },
};

const KIND: Record<string, string> = { quote: 'عرض سعر', invoice: 'فاتورة', slides: 'عرض تقديمي', sheet: 'شيت' };

export function DocumentsLibrary({
  scope,
  onOpen,
  onCount,
  onCreate,
}: {
  scope: DocumentScope;
  onOpen: (doc: DocumentRecord) => void;
  onCount?: (n: number) => void;
  /** Opens the agent so an empty library still has a way forward. */
  onCreate?: () => void;
}) {
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { documents } = await listDocuments(scope);
      setDocs(documents);
      onCount?.(documents.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل المستندات');
    } finally {
      setLoading(false);
    }
  }, [scope, onCount]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleArchive = async (doc: DocumentRecord) => {
    setBusyId(doc.id);
    try {
      await archiveDocument(doc.id, !doc.archived_at);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحديث المستند');
    } finally {
      setBusyId(null);
    }
  };

  const archived = scope === 'archived';
  const Icon = archived ? ArchiveBoxIcon : FolderIcon;

  return (
    <div className="mx-auto max-w-3xl p-4 lg:p-8">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-serif text-2xl text-ink">
          <Icon className="h-6 w-6 text-clay" />
          {archived ? 'الأرشيف' : 'مكتبة المستندات'}
        </h2>
        <button type="button" onClick={() => void load()} className="rounded-lg p-2 text-ink-faint hover:bg-paper-bubble" aria-label="تحديث">
          <ArrowPathIcon className={`h-5 w-5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && <p className="mb-3 rounded-xl border border-[#e7c9c2] bg-[#fbf0ed] px-3 py-2 text-[13px] text-[#a2402a]">{error}</p>}

      {loading && docs.length === 0 ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-2xl border border-[#E5E0D6] bg-paper-card" />
          ))}
        </div>
      ) : docs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#DCD4C2] bg-paper-card/60 p-10 text-center">
          <DocumentTextIcon className="mx-auto h-8 w-8 text-ink-faint" />
          <p className="mt-2 text-[14px] font-semibold text-ink-muted">{archived ? 'الأرشيف فاضي' : 'لسه مفيش مستندات'}</p>
          <p className="mt-1 text-[12px] text-ink-faint">
            {archived ? 'المستندات اللي تأرشفها هتظهر هنا.' : 'Monarch يجهّز أول مستند لك من جملة واحدة.'}
          </p>
          {!archived && onCreate && (
            <button
              type="button"
              onClick={onCreate}
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-clay px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-clay-dark"
            >
              <PlusIcon className="h-4 w-4" />
              اعمل أول مستند
            </button>
          )}
        </div>
      ) : (
        <ul className="space-y-2">
          {docs.map((doc) => {
            const status = STATUS[doc.status] ?? STATUS.review;
            return (
              <li key={doc.id} className="flex items-center gap-3 rounded-2xl border border-[#E5E0D6] bg-paper-card p-3.5 transition-colors hover:border-clay/40">
                <button type="button" onClick={() => onOpen(doc)} className="min-w-0 flex-grow text-right">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-semibold text-ink">{doc.serial ?? 'بدون رقم'}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${status.className}`}>{status.label}</span>
                  </span>
                  <span className="mt-0.5 block text-[12px] text-ink-faint">
                    {KIND[doc.kind] ?? doc.kind}
                    {doc.client_name ? ` · ${doc.client_name}` : ''}
                    {' · '}
                    {new Date(doc.created_at).toLocaleDateString('ar-EG')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void toggleArchive(doc)}
                  disabled={busyId === doc.id}
                  aria-label={archived ? 'استرجاع' : 'أرشفة'}
                  className="shrink-0 rounded-lg p-2 text-ink-faint hover:bg-paper-bubble disabled:opacity-40"
                >
                  {archived ? <ArrowUturnLeftIcon className="h-5 w-5" /> : <ArchiveBoxIcon className="h-5 w-5" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default DocumentsLibrary;
