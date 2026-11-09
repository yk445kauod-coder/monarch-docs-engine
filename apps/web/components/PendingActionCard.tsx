import React from 'react';
import { CheckIcon, XMarkIcon, ExclamationTriangleIcon, ShieldExclamationIcon } from '@heroicons/react/24/outline';

export interface PendingFinding {
  code: string;
  level: 'error' | 'warn' | 'info';
  message: string;
}

export interface PendingActionView {
  id: string;
  tool: string;
  summary: string;
  findings?: PendingFinding[];
  status?: string;
}

/**
 * A blocked action has an `error` finding, and the server will refuse it. The
 * card hides **تأكيد** so the owner is never offered a button that cannot work.
 */
export function isBlockedAction(action: PendingActionView): boolean {
  return (action.findings ?? []).some((f) => f.level === 'error');
}

const LEVEL_STYLE: Record<PendingFinding['level'], string> = {
  error: 'text-red-700 bg-red-50 border-red-200',
  warn: 'text-clay-dark bg-clay/[0.07] border-clay/30',
  info: 'text-ink-muted bg-paper-rail border-[#E5E0D6]',
};

export function PendingActionCard({
  action,
  onDecide,
  busy,
}: {
  action: PendingActionView;
  onDecide: (decision: 'approve' | 'reject') => void;
  busy?: boolean;
}) {
  const blocked = isBlockedAction(action);
  return (
    <div className="rounded-3xl border-2 border-clay/30 bg-paper-bubble/60 p-5 space-y-4" dir="rtl">
      <div className="flex items-start gap-3">
        {blocked ? (
          <ShieldExclamationIcon className="h-6 w-6 text-red-500 shrink-0" />
        ) : (
          <ExclamationTriangleIcon className="h-6 w-6 text-clay shrink-0" />
        )}
        <div className="space-y-1">
          <p className="font-black text-ink">{action.summary}</p>
          <p className="text-xs text-ink-faint font-bold">
            {blocked ? 'فيه أخطاء مانعة — لازم تتصلّح قبل الإرسال' : 'محتاج موافقتك قبل التنفيذ'}
          </p>
        </div>
      </div>

      {(action.findings ?? []).length > 0 && (
        <ul className="space-y-1.5">
          {(action.findings ?? []).map((f, i) => (
            <li key={`${f.code}-${i}`} className={`text-xs font-bold border rounded-xl px-3 py-2 ${LEVEL_STYLE[f.level]}`}>
              {f.message}
            </li>
          ))}
        </ul>
      )}

      <div className="flex gap-2">
        {!blocked && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide('approve')}
            className="flex-1 flex items-center justify-center gap-2 bg-clay hover:bg-clay-dark disabled:opacity-50 text-white font-black py-3 rounded-2xl transition-all"
          >
            <CheckIcon className="h-5 w-5" /> تأكيد
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide('reject')}
          className={`${blocked ? 'flex-1' : ''} px-5 flex items-center justify-center gap-2 bg-white border border-ink-faint hover:bg-paper-bubble disabled:opacity-50 text-ink-soft font-black py-3 rounded-2xl transition-all`}
        >
          <XMarkIcon className="h-5 w-5" /> إلغاء
        </button>
      </div>
    </div>
  );
}
