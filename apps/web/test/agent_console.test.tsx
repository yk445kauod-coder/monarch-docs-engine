import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement, type ReactElement } from 'react';
import { PendingActionCard, isBlockedAction, type PendingActionView } from '../components/PendingActionCard';
import { AgentConsole } from '../components/AgentConsole';

const okAction: PendingActionView = {
  id: 'p1',
  tool: 'doc.send',
  summary: 'إرسال المستند QT-1 إلى شركة النور؟',
  findings: [{ code: 'NO_VALIDITY', level: 'warn', message: 'مفيش صلاحية' }],
  status: 'pending',
};

const blockedAction: PendingActionView = {
  id: 'p2',
  tool: 'doc.send',
  summary: 'إرسال المستند QT-2؟',
  findings: [{ code: 'TOTAL_MISMATCH', level: 'error', message: 'الإجمالي غلط' }],
  status: 'pending',
};

const render = (el: ReactElement) => renderToStaticMarkup(el);

describe('PendingActionCard', () => {
  it('shows the code-rendered summary and both buttons for a review action', () => {
    const html = render(createElement(PendingActionCard, { action: okAction, onDecide: () => {} }));
    expect(html).toContain('إرسال المستند QT-1 إلى شركة النور؟');
    expect(html).toContain('تأكيد');
    expect(html).toContain('إلغاء');
    expect(html).toContain('مفيش صلاحية');
  });

  it('hides the confirm button for a blocked action', () => {
    const html = render(createElement(PendingActionCard, { action: blockedAction, onDecide: () => {} }));
    expect(html).toContain('الإجمالي غلط');
    expect(html).not.toContain('تأكيد');
    expect(html).toContain('إلغاء');
  });

  it('classifies blocked from error findings', () => {
    expect(isBlockedAction(okAction)).toBe(false);
    expect(isBlockedAction(blockedAction)).toBe(true);
  });
});

describe('AgentConsole', () => {
  it('renders a composer as the landing view', () => {
    const html = render(createElement(AgentConsole, { onOpenDocument: () => {} }));
    expect(html).toContain('Monarch');
    expect(html).toContain('textarea');
  });

  it('welcomes a first-time user with tappable starter prompts', () => {
    const html = render(createElement(AgentConsole, { onOpenDocument: () => {} }));
    expect(html).toContain('أنا Monarch');
    expect(html).toContain('اعمل عرض سعر لصيانة 3 مكيفات لشركة النور');
  });
});
