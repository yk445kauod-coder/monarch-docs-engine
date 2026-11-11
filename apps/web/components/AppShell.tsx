import React, { useState } from 'react';
import {
  SparklesIcon,
  FolderIcon,
  ArchiveBoxIcon,
  ShareIcon,
  CreditCardIcon,
  Cog6ToothIcon,
  ChatBubbleLeftRightIcon,
  ShieldCheckIcon,
  XMarkIcon,
  Bars3Icon,
  SwatchIcon,
  BellIcon,
  GlobeAltIcon,
} from '@heroicons/react/24/outline';

export type AppSection =
  | 'agent'
  | 'documents'
  | 'archive'
  | 'scout'
  | 'channels'
  | 'billing'
  | 'brand'
  | 'templates'
  | 'account'
  | 'memory'
  | 'privacy'
  | 'personalization'
  | 'contact'
  | 'admin';

interface NavItem {
  id: AppSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
  /** Section heading rendered before this item in the sidebar. */
  group?: string;
}

const NAV: NavItem[] = [
  { id: 'agent', label: 'المحادثة', icon: SparklesIcon, group: 'الشغل' },
  { id: 'documents', label: 'المستندات', icon: FolderIcon },
  { id: 'archive', label: 'الأرشيف', icon: ArchiveBoxIcon },
  { id: 'templates', label: 'القوالب', icon: SwatchIcon },
  { id: 'scout', label: 'فحص الموقع', icon: GlobeAltIcon },
  { id: 'channels', label: 'القنوات', icon: ShareIcon },
  { id: 'brand', label: 'هوية الشركة', icon: SparklesIcon, group: 'الإعدادات' },
  { id: 'personalization', label: 'التخصيص', icon: SwatchIcon },
  { id: 'memory', label: 'الذاكرة', icon: ChatBubbleLeftRightIcon },
  { id: 'billing', label: 'الاشتراك', icon: CreditCardIcon },
  { id: 'privacy', label: 'الخصوصية', icon: ShieldCheckIcon },
  { id: 'account', label: 'الحساب', icon: Cog6ToothIcon },
  { id: 'contact', label: 'تواصل معنا', icon: ChatBubbleLeftRightIcon },
  { id: 'admin', label: 'إدارة المنصة', icon: ShieldCheckIcon, adminOnly: true },
];

/** The four destinations that get a permanent slot on a phone. */
const MOBILE_NAV: AppSection[] = ['agent', 'documents', 'archive', 'billing'];

export function AppShell({
  section,
  onNavigate,
  isAdmin,
  orgName,
  planName,
  usage,
  unread,
  onOpenNotifications,
  notifications,
  children,
}: {
  section: AppSection;
  onNavigate: (s: AppSection) => void;
  isAdmin?: boolean;
  orgName?: string;
  planName?: string;
  usage?: { used: number; limit: number | null };
  unread?: number;
  onOpenNotifications?: () => void;
  notifications?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [drawer, setDrawer] = useState(false);
  const items = NAV.filter((n) => !n.adminOnly || isAdmin);

  const go = (s: AppSection) => {
    onNavigate(s);
    setDrawer(false);
  };

  const NavButton = ({ item }: { item: NavItem }) => {
    const active = section === item.id;
    const Icon = item.icon;
    return (
      <>
        {item.group && (
          <p className="px-3 pb-1 pt-4 text-[10px] font-bold uppercase tracking-widest text-ink-faint first:pt-1">
            {item.group}
          </p>
        )}
        <button
          type="button"
          onClick={() => go(item.id)}
          aria-current={active ? 'page' : undefined}
          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-right text-[14px] font-semibold transition-colors ${
            active ? 'bg-clay text-white shadow-[0_10px_24px_-14px_rgba(201,100,66,.7)]' : 'text-ink-muted hover:bg-paper-bubble'
          }`}
        >
          <Icon className={`h-5 w-5 shrink-0 ${active ? 'text-white' : 'text-ink-faint'}`} />
          <span className="truncate">{item.label}</span>
        </button>
      </>
    );
  };

  return (
    <div className="flex h-[100dvh] bg-paper text-ink" dir="rtl">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex w-[264px] shrink-0 flex-col border-l border-[#E5E0D6] bg-paper-rail/60">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="grid size-9 place-items-center rounded-xl bg-clay text-white">
            <SparklesIcon className="h-5 w-5" />
          </span>
          <div className="leading-tight">
            <p className="font-serif text-lg text-ink">Monarch</p>
            <p className="truncate text-[11px] text-ink-faint">{orgName ?? 'مساحة العمل'}</p>
          </div>
        </div>
        <nav className="flex-grow space-y-1 overflow-y-auto custom-scroll px-3 pb-4">
          {items.map((item) => (
            <NavButton key={item.id} item={item} />
          ))}
        </nav>
        <div className="border-t border-[#E5E0D6] px-5 py-4">
          <p className="text-[11px] font-bold uppercase tracking-widest text-ink-faint">الباقة</p>
          <p className="mt-0.5 text-[13px] font-semibold text-ink">{planName ?? 'مجانية'}</p>
          {usage && (
            <p className="mt-0.5 text-[11px] text-ink-faint">
              {usage.used}
              {usage.limit != null ? `/${usage.limit}` : ''} مستند هذا الشهر
            </p>
          )}
        </div>
      </aside>

      {/* Mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 right-0 flex w-[80%] max-w-xs flex-col bg-paper-rail shadow-2xl">
            <div className="flex items-center justify-between px-4 py-4">
              <div className="flex items-center gap-2.5">
                <span className="grid size-9 place-items-center rounded-xl bg-clay text-white">
                  <SparklesIcon className="h-5 w-5" />
                </span>
                <div className="leading-tight">
                  <p className="font-serif text-lg text-ink">Monarch</p>
                  <p className="truncate text-[11px] text-ink-faint">{orgName ?? 'مساحة العمل'}</p>
                </div>
              </div>
              <button type="button" onClick={() => setDrawer(false)} aria-label="إغلاق" className="rounded-lg p-2 text-ink-muted hover:bg-paper-bubble">
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-grow space-y-1 overflow-y-auto px-3 pb-6">
              {items.map((item) => (
                <NavButton key={item.id} item={item} />
              ))}
            </nav>
          </div>
        </div>
      )}

      {/* Content column */}
      <div className="flex min-w-0 flex-grow flex-col">
        {/* Mobile top bar */}
        <header className="flex shrink-0 items-center justify-between border-b border-[#E5E0D6] bg-paper-rail/70 px-3 py-2.5 backdrop-blur lg:hidden">
          <button type="button" onClick={() => setDrawer(true)} aria-label="القائمة" className="rounded-lg p-2 text-ink-muted hover:bg-paper-bubble">
            <Bars3Icon className="h-5 w-5" />
          </button>
          <span className="flex items-center gap-2 font-serif text-[15px] text-ink">
            <SparklesIcon className="h-4 w-4 text-clay" /> Monarch
          </span>
          {notifications ?? (
            <button type="button" onClick={onOpenNotifications} aria-label="الإشعارات" className="relative rounded-lg p-2 text-ink-muted hover:bg-paper-bubble">
              <BellIcon className="h-5 w-5" />
              {unread ? (
                <span className="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-clay text-[9px] font-bold text-white">
                  {unread > 9 ? '9+' : unread}
                </span>
              ) : null}
            </button>
          )}
        </header>

        <main className="min-h-0 flex-grow overflow-hidden pb-[env(safe-area-inset-bottom)]">{children}</main>

        {/* Mobile bottom nav */}
        <nav className="flex shrink-0 items-stretch border-t border-[#E5E0D6] bg-paper-rail/90 backdrop-blur lg:hidden">
          {MOBILE_NAV.map((id) => {
            const item = NAV.find((n) => n.id === id)!;
            const Icon = item.icon;
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => go(id)}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-bold transition-colors ${
                  active ? 'text-clay' : 'text-ink-faint'
                }`}
              >
                <Icon className="h-5 w-5" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

export default AppShell;
