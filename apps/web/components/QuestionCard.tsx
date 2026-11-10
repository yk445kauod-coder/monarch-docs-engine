import React, { useState } from 'react';
import { CheckIcon, PencilSquareIcon } from '@heroicons/react/24/outline';
import type { AgentQuestion } from '../services/apiClient';

/**
 * A clarifying question from the agent, rendered the way a person would ask it:
 * a short header, the question, a few ready-made answers, and an escape hatch to
 * type something else. The chosen text is sent back as an ordinary user message,
 * so the transcript stays the single record of the conversation.
 */
export function QuestionCard({
  question,
  onAnswer,
  busy,
}: {
  question: AgentQuestion;
  onAnswer: (answer: string) => void;
  busy?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState('');
  const [typing, setTyping] = useState(question.options.length === 0);

  const toggle = (label: string) => {
    if (question.multiSelect) {
      setSelected((prev) => (prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label]));
    } else {
      setSelected([label]);
    }
  };

  const submit = () => {
    const answer = typing ? custom.trim() : selected.join('، ');
    if (!answer || busy) return;
    onAnswer(answer);
  };

  const canSubmit = typing ? custom.trim().length > 0 : selected.length > 0;

  return (
    <div className="rounded-2xl border border-[#E5E0D6] bg-paper-card p-4 shadow-[0_1px_2px_rgba(26,26,24,.05)]">
      {question.header && (
        <p className="mb-1 text-[11px] font-bold uppercase tracking-widest text-clay">{question.header}</p>
      )}
      <p className="mb-3 font-serif text-[17px] leading-relaxed text-ink">{question.question}</p>

      {question.options.length > 0 && !typing && (
        <div className="mb-3 flex flex-col gap-2">
          {question.options.map((opt) => {
            const active = selected.includes(opt.label);
            return (
              <button
                key={opt.label}
                type="button"
                onClick={() => toggle(opt.label)}
                disabled={busy}
                className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 text-right transition-colors ${
                  active
                    ? 'border-clay bg-clay/[0.08]'
                    : 'border-[#E5E0D6] bg-white hover:border-clay/50 hover:bg-clay/[0.03]'
                }`}
              >
                <span
                  className={`mt-0.5 grid size-5 shrink-0 place-items-center border ${
                    question.multiSelect ? 'rounded-md' : 'rounded-full'
                  } ${active ? 'border-clay bg-clay text-white' : 'border-[#c9c2b2] text-transparent'}`}
                >
                  <CheckIcon className="h-3.5 w-3.5" />
                </span>
                <span className="leading-tight">
                  <span className="block text-[14px] font-semibold text-ink">{opt.label}</span>
                  {opt.description && <span className="mt-0.5 block text-[12px] text-ink-faint">{opt.description}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {typing && (
        <textarea
          autoFocus
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          placeholder="اكتب ردك…"
          className="mb-3 w-full resize-none rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-3 text-[15px] text-ink outline-none focus:border-clay/60"
        />
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit || busy}
          className="rounded-xl bg-clay px-4 py-2.5 text-[13px] font-bold text-white transition-colors hover:bg-clay-dark disabled:opacity-40"
        >
          {busy ? 'جارٍ…' : 'تأكيد'}
        </button>
        {question.options.length > 0 && (
          <button
            type="button"
            onClick={() => setTyping((t) => !t)}
            className="flex items-center gap-1.5 rounded-xl px-3 py-2.5 text-[13px] font-semibold text-ink-muted transition-colors hover:bg-paper-bubble"
          >
            <PencilSquareIcon className="h-4 w-4" />
            {typing ? 'اختر من الخيارات' : 'رد آخر'}
          </button>
        )}
      </div>
    </div>
  );
}

export default QuestionCard;
