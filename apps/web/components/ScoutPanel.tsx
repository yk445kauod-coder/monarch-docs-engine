import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  GlobeAltIcon,
  ArrowPathIcon,
  PlusIcon,
  XMarkIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  CurrencyDollarIcon,
  TagIcon,
} from '@heroicons/react/24/outline';
import {
  startScoutCrawl,
  getScoutJob,
  getScoutModel,
  importScoutPrices,
  applyScoutProfile,
  ApiError,
  type ScoutJobRecord,
  type ScoutModel,
  type ScoutEntity,
} from '../services/apiClient';

/** One seed URL row the user is editing. */
interface SeedRow {
  id: number;
  value: string;
}

const ROLE_LABEL: Record<string, string> = {
  home: 'الرئيسية',
  about: 'من نحن',
  services: 'خدمات',
  products: 'منتجات',
  pricing: 'أسعار',
  contact: 'تواصل',
  blog: 'مدونة',
  other: 'أخرى',
};

const STATUS_LABEL: Record<string, string> = {
  queued: 'في الانتظار',
  running: 'جارٍ الزحف',
  done: 'انتهى',
  blocked: 'متوقف',
  error: 'خطأ',
};

const ENTITY_LABEL: Record<string, string> = {
  service: 'خدمة',
  product: 'منتج',
  category: 'تصنيف',
  price: 'سعر',
  location: 'مكان',
  person: 'شخص',
  contact: 'تواصل',
  brand: 'علامة',
};

/** Entities grouped by type, in a stable order, so the list reads like a profile. */
const ENTITY_ORDER = ['brand', 'service', 'product', 'category', 'price', 'location', 'person', 'contact'];

export function groupEntities(entities: ScoutEntity[]): { type: string; items: ScoutEntity[] }[] {
  const byType = new Map<string, ScoutEntity[]>();
  for (const entity of entities) {
    const bucket = byType.get(entity.type) ?? [];
    bucket.push(entity);
    byType.set(entity.type, bucket);
  }
  return ENTITY_ORDER.filter((t) => byType.has(t)).map((type) => ({ type, items: byType.get(type)! }));
}

/** A price entity carries its amount and currency in `attributes`. */
function priceOf(entity: ScoutEntity): { amount: number; currency: string } | null {
  if (entity.type !== 'price') return null;
  const amount = Number(entity.attributes.unitPrice);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const currency = typeof entity.attributes.currency === 'string' ? entity.attributes.currency : 'EGP';
  return { amount, currency };
}

/**
 * Scout: crawl a site into a model of the business.
 *
 * Start a crawl from one or more URLs, watch it finish, then read what it
 * found — pages by role, and the entities on them. Discovered prices are
 * written to an inactive "From your website" list, so they never reach a
 * document until a human approves them.
 */
export default function ScoutPanel() {
  const [seeds, setSeeds] = useState<SeedRow[]>([{ id: 1, value: '' }]);
  const [maxPages, setMaxPages] = useState(30);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<ScoutJobRecord | null>(null);
  const [model, setModel] = useState<ScoutModel | null>(null);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<{ inserted: number } | null>(null);
  const [applying, setApplying] = useState(false);
  const [appliedBrand, setAppliedBrand] = useState<string | null>(null);
  const nextId = useRef(2);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const loadModel = useCallback(async (jobId: string) => {
    try {
      const { model: m } = await getScoutModel(jobId);
      setModel(m);
    } catch {
      setModel(null);
    }
  }, []);

  const poll = useCallback(
    (jobId: string) => {
      stopPolling();
      pollRef.current = setInterval(() => {
        void (async () => {
          try {
            const { job: j } = await getScoutJob(jobId);
            setJob(j);
            if (j.status === 'done' || j.status === 'blocked' || j.status === 'error') {
              stopPolling();
              await loadModel(jobId);
            }
          } catch {
            stopPolling();
            setError('failed');
          }
        })();
      }, 2500);
    },
    [stopPolling, loadModel],
  );

  const addSeed = () => setSeeds((rows) => [...rows, { id: nextId.current++, value: '' }]);
  const removeSeed = (id: number) => setSeeds((rows) => (rows.length === 1 ? rows : rows.filter((r) => r.id !== id)));
  const setSeed = (id: number, value: string) =>
    setSeeds((rows) => rows.map((r) => (r.id === id ? { ...r, value } : r)));

  const start = async () => {
    const urls = seeds.map((s) => s.value.trim()).filter(Boolean);
    if (urls.length === 0) {
      setError('no_urls');
      return;
    }
    setStarting(true);
    setError(null);
    setModel(null);
    setImported(null);
    try {
      const { jobId } = await startScoutCrawl({ urls, maxPages });
      setJob({
        id: jobId,
        status: 'queued',
        seed_urls: urls,
        pages_done: 0,
        pages_ai: 0,
        error: null,
        started_at: new Date().toISOString(),
        finished_at: null,
      });
      poll(jobId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) setError('quota');
      else if (err instanceof ApiError && err.code === 'no_valid_urls') setError('no_valid_urls');
      else setError('failed');
    } finally {
      setStarting(false);
    }
  };

  const importPrices = async () => {
    if (!model || !job) return;
    const items = model.entities
      .map((e) => {
        const p = priceOf(e);
        if (!p) return null;
        return {
          description: e.name,
          uom: typeof e.attributes.uom === 'string' ? e.attributes.uom : 'وحدة',
          unitPrice: p.amount,
          currency: p.currency,
          sourceUrl: e.sourceUrl,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (items.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      const out = await importScoutPrices({ jobId: job.id, items });
      setImported({ inserted: out.inserted });
    } catch {
      setError('failed');
    } finally {
      setImporting(false);
    }
  };

  const applyToBrand = async () => {
    if (!job) return;
    setApplying(true);
    setError(null);
    try {
      const out = await applyScoutProfile(job.id);
      setAppliedBrand(String(out.applied.name ?? ''));
    } catch {
      setError('failed');
    } finally {
      setApplying(false);
    }
  };

  const prices = model?.entities.filter((e) => priceOf(e)) ?? [];
  const running = job && (job.status === 'queued' || job.status === 'running');

  return (
    <div className="space-y-6 animate-in slide-in-from-right duration-300">
      <section className="bg-ink p-8 rounded-[2rem] text-white shadow-2xl relative overflow-hidden">
        <div className="absolute -top-16 -left-16 w-40 h-40 bg-clay/20 rounded-full blur-3xl" />
        <label className="flex items-center gap-2 text-sm font-black uppercase tracking-widest">
          <GlobeAltIcon className="h-5 w-5" />افحص موقعك
        </label>
        <p className="text-xs font-bold text-white/50 leading-relaxed mt-3">
          اكتب رابط موقعك (أو أكثر من صفحة) — Monarch يزحف الموقع، يقرأ صفحاته، ويطلّع منها
          خدماتك وأسعارك. الأسعار بتتسجّل في قائمة غير مفعّلة لحد ما تراجعها بنفسك.
        </p>

        <div className="space-y-2 mt-6">
          {seeds.map((row) => (
            <div key={row.id} className="flex gap-2">
              <input
                value={row.value}
                onChange={(e) => setSeed(row.id, e.target.value)}
                placeholder="https://example.com"
                dir="ltr"
                className="flex-1 p-3 rounded-xl bg-white/10 border-2 border-white/10 text-sm font-bold text-white placeholder:text-white/30 outline-none focus:border-clay"
              />
              <button
                type="button"
                onClick={() => removeSeed(row.id)}
                disabled={seeds.length === 1}
                className="shrink-0 px-3 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-30 transition-all"
                aria-label="حذف الرابط"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-3 mt-3">
          <button
            type="button"
            onClick={addSeed}
            className="flex items-center gap-1.5 text-[10px] font-black px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 transition-all"
          >
            <PlusIcon className="h-4 w-4" />رابط تاني
          </button>
          <label className="flex items-center gap-2 text-[10px] font-black text-white/60">
            أقصى عدد صفحات
            <input
              type="number"
              min={1}
              max={60}
              value={maxPages}
              onChange={(e) => setMaxPages(Math.max(1, Math.min(60, Number(e.target.value) || 1)))}
              dir="ltr"
              className="w-16 p-2 rounded-lg bg-white/10 border-2 border-white/10 text-white text-center outline-none focus:border-clay"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={() => void start()}
          disabled={starting || !!running}
          className="mt-5 w-full flex items-center justify-center gap-2 py-4 rounded-2xl bg-clay text-white text-sm font-black hover:bg-clay-dark disabled:opacity-50 transition-all active:scale-[0.99]"
        >
          {starting || running ? <ArrowPathIcon className="h-5 w-5 animate-spin" /> : <GlobeAltIcon className="h-5 w-5" />}
          {running ? 'جارٍ الزحف…' : 'ابدأ الفحص'}
        </button>
      </section>

      {error === 'no_urls' && (
        <Banner tone="warn">اكتب رابط واحد على الأقل.</Banner>
      )}
      {error === 'no_valid_urls' && (
        <Banner tone="warn">الروابط دي مش صالحة أو بتشاور على عنوان داخلي — استخدم رابط موقع عام.</Banner>
      )}
      {error === 'quota' && (
        <Banner tone="warn">وصلت لحد صفحات الزحف في باقتك الشهرية. رقّي الباقة من صفحة الاشتراك.</Banner>
      )}
      {error === 'failed' && <Banner tone="error">حصل خطأ. حاول تاني.</Banner>}

      {job && (
        <section className="bg-white border-4 border-[#E5E0D6] rounded-[1.5rem] p-5 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[10px] font-black uppercase tracking-widest text-ink-faint">حالة الفحص</p>
            <p className="text-sm font-black text-ink mt-1">
              {STATUS_LABEL[job.status] ?? job.status}
              {job.pages_done > 0 && <span className="text-ink-faint"> · {job.pages_done} صفحة</span>}
            </p>
            <p className="text-[10px] font-mono text-ink-faint mt-1 truncate" dir="ltr">
              {job.seed_urls.join(', ')}
            </p>
          </div>
          {running && <ArrowPathIcon className="h-6 w-6 animate-spin text-clay shrink-0" />}
          {job.status === 'done' && <CheckCircleIcon className="h-6 w-6 text-emerald-500 shrink-0" />}
          {(job.status === 'blocked' || job.status === 'error') && (
            <ExclamationTriangleIcon className="h-6 w-6 text-amber-500 shrink-0" />
          )}
        </section>
      )}

      {job?.error && <Banner tone="error">{job.error}</Banner>}

      {model && model.entities.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between px-2 gap-3">
            <h3 className="font-black text-ink text-sm uppercase tracking-widest flex items-center gap-2">
              <TagIcon className="h-4 w-4" />اللي لقيناه عن شركتك ({model.entities.length})
            </h3>
            <button
              type="button"
              onClick={applyToBrand}
              disabled={applying || appliedBrand !== null}
              className="text-[11px] font-black bg-ink text-white px-4 py-2 rounded-full disabled:opacity-60 shrink-0"
            >
              {appliedBrand !== null ? 'اتحدّثت العلامة ✓' : applying ? 'جارٍ التحديث…' : 'طبّق على هوية الشركة'}
            </button>
          </div>
          {appliedBrand !== null && (
            <p className="text-[11px] font-bold text-clay-dark px-2">
              الاسم والموقع والعنوان الناقص اتملّوا في الهوية. ما لم نلمس أي قيمة كتبتها بنفسك.
            </p>
          )}
          {groupEntities(model.entities).map((group) => (
            <div key={group.type} className="p-4 rounded-[1.25rem] border-4 border-[#E5E0D6] bg-white">
              <p className="text-[10px] font-black uppercase tracking-widest text-clay mb-2">
                {ENTITY_LABEL[group.type] ?? group.type}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {group.items.map((entity, i) => {
                  const p = priceOf(entity);
                  return (
                    <span
                      key={`${entity.name}-${i}`}
                      title={entity.sourceUrl}
                      className="text-[11px] font-black bg-paper-bubble text-ink px-3 py-1.5 rounded-full"
                    >
                      {entity.name}
                      {p && <span className="text-clay-dark" dir="ltr"> · {p.amount.toLocaleString('en-US')} {p.currency}</span>}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      )}

      {model && model.pages.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-black text-ink text-sm uppercase tracking-widest px-2">الصفحات ({model.pages.length})</h3>
          {model.pages.map((page) => (
            <div key={page.url} className="p-4 rounded-[1.25rem] border-4 border-[#E5E0D6] bg-white">
              <div className="flex items-center justify-between gap-3">
                <p className="font-black text-ink text-sm truncate">{page.title || page.url}</p>
                <span className="shrink-0 text-[10px] font-black px-2.5 py-1 rounded-full bg-paper-bubble text-ink-faint">
                  {ROLE_LABEL[page.role] ?? page.role}
                </span>
              </div>
              <p className="text-[10px] font-mono text-ink-faint mt-1 truncate" dir="ltr">{page.url}</p>
              {page.text && (
                <p className="text-[11px] font-bold text-ink-soft leading-relaxed mt-2 line-clamp-3">{page.text}</p>
              )}
            </div>
          ))}
        </section>
      )}

      {model && prices.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between px-2">
            <h3 className="font-black text-ink text-sm uppercase tracking-widest flex items-center gap-2">
              <CurrencyDollarIcon className="h-4 w-4" />أسعار مكتشفة ({prices.length})
            </h3>
            {!imported && (
              <button
                type="button"
                onClick={() => void importPrices()}
                disabled={importing}
                className="text-[10px] font-black text-clay hover:underline disabled:opacity-50"
              >
                {importing ? 'جارٍ الحفظ…' : 'احفظ في قائمة الأسعار'}
              </button>
            )}
          </div>
          {imported && (
            <Banner tone="ok">
              اتحفظ {imported.inserted} بند في قائمة «من موقعك» (غير مفعّلة). فعّلها من قائمة الأسعار بعد المراجعة.
            </Banner>
          )}
          <div className="rounded-[1.25rem] border-4 border-[#E5E0D6] bg-white divide-y divide-[#E5E0D6]">
            {prices.map((entity, i) => {
              const p = priceOf(entity)!;
              return (
                <div key={`${entity.name}-${i}`} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-black text-ink text-sm truncate flex items-center gap-2">
                      <TagIcon className="h-4 w-4 text-clay shrink-0" />{entity.name}
                    </p>
                    <p className="text-[10px] font-mono text-ink-faint mt-0.5 truncate" dir="ltr">{entity.sourceUrl}</p>
                  </div>
                  <span className="shrink-0 font-black text-ink text-sm" dir="ltr">
                    {p.amount.toLocaleString('en-US')} {p.currency}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {model && model.pages.length > 0 && model.entities.length === 0 && (
        <Banner tone="warn">لقينا صفحات بس مفيش كيانات (خدمات/أسعار) واضحة في النص. جرّب روابط صفحات الخدمات أو الأسعار مباشرة.</Banner>
      )}

      <section className="bg-paper-rail rounded-[1.5rem] p-5 space-y-2">
        <h4 className="text-[10px] font-black uppercase tracking-widest text-ink-faint">إزاي بتشتغل؟</h4>
        <p className="text-[11px] font-bold text-ink-faint leading-relaxed">
          الفحص بيحترم robots.txt، وبيقف عند حدود النطاق، وبيسيب بصمة مهذبة. مفيش سعر بيتكتب في
          مستند من غير موافقتك، ومفيش كيان من غير صفحة اتزرقت فعلاً.
        </p>
      </section>
    </div>
  );
}

function Banner({ tone, children }: { tone: 'ok' | 'warn' | 'error'; children: React.ReactNode }) {
  const styles = {
    ok: 'bg-emerald-50 border-emerald-200 text-emerald-800',
    warn: 'bg-clay/[0.07] border-clay/30 text-clay-dark',
    error: 'bg-red-50 border-red-200 text-red-700',
  }[tone];
  return <div className={`border-4 rounded-[1.5rem] p-5 text-xs font-black leading-relaxed ${styles}`}>{children}</div>;
}
