import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  listNotifications,
  markNotificationsRead,
  registerDevice,
  type NotificationRecord,
} from '../services/apiClient';
import { BellIcon, BellAlertIcon } from '@heroicons/react/24/outline';

/**
 * The in-app notification bell.
 *
 * The feed is authoritative: it is read from the API, so it works with or
 * without push. Push registration is opportunistic — if the host page has
 * exposed a device token (from a service worker or a native shell) on
 * `window.monarchDeviceToken`, we register it; otherwise the bell still works.
 */
declare global {
  interface Window {
    monarchDeviceToken?: string;
    monarchDevicePlatform?: 'web' | 'android' | 'ios' | 'desktop';
  }
}

export default function NotificationsBell({ onUnreadChange }: { onUnreadChange?: (n: number) => void }) {
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await listNotifications();
      setItems(res.notifications);
      setUnread(res.unread);
      onUnreadChange?.(res.unread);
    } catch {
      // A failed poll is not worth surfacing; the bell just stays as it was.
    }
  }, [onUnreadChange]);

  useEffect(() => {
    void refresh();
    // Register this device for push when the host provides a token.
    const token = window.monarchDeviceToken;
    if (token) {
      void registerDevice({ token, platform: window.monarchDevicePlatform ?? 'web', label: navigator.userAgent.slice(0, 60) }).catch(
        () => undefined,
      );
    }
    const timer = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const openFeed = async () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      setUnread(0);
      onUnreadChange?.(0);
      try {
        await markNotificationsRead();
        setItems((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
      } catch {
        void refresh();
      }
    }
  };

  const Icon = unread > 0 ? BellAlertIcon : BellIcon;

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => void openFeed()}
        className="relative p-2 rounded-full hover:bg-white/10 transition-all"
        title="الإشعارات"
      >
        <Icon className={`h-5 w-5 ${unread > 0 ? 'text-amber-400' : 'text-white'}`} />
        {unread > 0 && (
          <span className="absolute -top-0.5 -left-0.5 min-w-4 h-4 px-1 rounded-full bg-amber-400 text-slate-900 text-[9px] font-black flex items-center justify-center">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 mt-2 w-80 max-h-96 overflow-y-auto bg-white rounded-2xl shadow-2xl border border-slate-200 z-50" dir="rtl">
          {items.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">لا توجد إشعارات بعد</div>
          ) : (
            items.map((n) => (
              <div
                key={n.id}
                className={`px-4 py-3 border-b border-slate-100 last:border-0 ${n.readAt ? '' : 'bg-indigo-50/50'}`}
              >
                <div className="text-xs font-black text-slate-900">{n.title}</div>
                {n.body && <div className="text-[11px] text-slate-500 mt-0.5">{n.body}</div>}
                <div className="text-[9px] text-slate-400 mt-1">
                  {new Date(n.createdAt).toLocaleString('ar-EG')}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
