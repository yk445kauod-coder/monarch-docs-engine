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
  warn: 'text-amber-700 bg-amber-50 border-amber-200',
  info: 'text-slate-600 bg-slate-50 border-slate-200',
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
    <div className="rounded-3xl border-2 border-indigo-200 bg-indigo-50/60 p-5 space-y-4" dir="rtl">
      <div className="flex items-start gap-3">
        {blocked ? (
          <ShieldExclamationIcon className="h-6 w-6 text-red-500 shrink-0" />
        ) : (
          <ExclamationTriangleIcon className="h-6 w-6 text-amber-500 shrink-0" />
        )}
        <div className="space-y-1">
          <p className="font-black text-slate-900">{action.summary}</p>
          <p className="text-xs text-slate-500 font-bold">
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
            className="flex-1 flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black py-3 rounded-2xl transition-all"
          >
            <CheckIcon className="h-5 w-5" /> تأكيد
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide('reject')}
          className={`${blocked ? 'flex-1' : ''} px-5 flex items-center justify-center gap-2 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 text-slate-700 font-black py-3 rounded-2xl transition-all`}
        >
          <XMarkIcon className="h-5 w-5" /> إلغاء
        </button>
      </div>
    </div>
  );
}
