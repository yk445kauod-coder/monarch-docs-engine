import React, { useState, useEffect, useCallback } from 'react';
import type { BrandInput, PlanRecord, SessionUser } from './services/apiClient';
import {
  me,
  logout as apiLogout,
  getToken,
  setToken,
  listBrands,
  listNotifications,
  listPlans,
} from './services/apiClient';
import ChannelsPanel from './components/ChannelsPanel';
import ScoutPanel from './components/ScoutPanel';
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
import DesignStudio from './components/DesignStudio';
import DocumentViewer from './components/DocumentViewer';

/**
 * Monarch's shell.
 *
 * The AI employee is the front door, so the app is a set of destinations around
 * a conversation rather than a form editor. A document opened from the agent,
 * the library or the archive takes over the body in `DocumentViewer`; the
 * design system and templates live in `DesignStudio`.
 */
export default function App() {
  const [session, setSession] = useState<SessionUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [isSetup, setIsSetup] = useState(false);
  const [section, setSection] = useState<AppSection>('agent');
  const [currentDocId, setCurrentDocId] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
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

  /** Load the org's brand kit and the plan catalogue once authenticated. */
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    (async () => {
      try {
        const [brands, planList] = await Promise.all([listBrands(), listPlans()]);
        if (cancelled) return;
        if (brands.brands.length > 0) setIsSetup(true);
        setPlans(planList.plans);
      } catch {
        // A failed preload is not fatal: the user can still create documents.
      }
    })();
    return () => { cancelled = true; };
  }, [session]);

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
    return () => { cancelled = true; };
  }, [session]);

  const refreshUsage = useCallback(async () => {
    try {
      setSession(await me());
    } catch {
      // The badge simply stays at its last value.
    }
  }, []);

  const handleOnboardingComplete = (brand: BrandInput) => {
    setIsSetup(true);
    if (brand.name) void refreshUsage();
  };

  const handleLogout = async () => {
    try { await apiLogout(); } catch { /* clearing the token is enough */ }
    setToken(null);
    setSession(null);
    setCurrentDocId(null);
  };

  /** The org's current plan row, used to gate channel features in the UI. */
  const currentPlan = plans.find((p) => p.id === session?.plan) ?? session?.planDetail ?? null;

  if (!authChecked) {
    return <div className="grid min-h-screen place-items-center bg-ink font-bold text-white" dir="rtl">جارٍ التحميل…</div>;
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
    setCurrentDocId(null);
  };

  // A document takeover: the viewer replaces the section body, so a phone shows
  // one thing at a time. Back clears the selection and returns to `section`.
  if (currentDocId) {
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
        <DocumentViewer
          documentId={currentDocId}
          onBack={() => setCurrentDocId(null)}
          onChanged={() => void refreshUsage()}
        />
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
      {section === 'agent' && <AgentConsole onOpenDocument={setCurrentDocId} />}
      {section === 'documents' && (
        <DocumentsLibrary scope="active" onOpen={(doc) => setCurrentDocId(doc.id)} onCreate={() => navigate('agent')} />
      )}
      {section === 'archive' && <DocumentsLibrary scope="archived" onOpen={(doc) => setCurrentDocId(doc.id)} />}
      {section === 'channels' && (
        <div className="h-full overflow-y-auto custom-scroll">
          <ChannelsPanel plan={currentPlan} onUpgrade={() => navigate('billing')} />
        </div>
      )}
      {section === 'billing' && (
        <div className="h-full overflow-y-auto custom-scroll">
          <BillingPanel currentPlan={session.plan ?? 'free'} onPlanChanged={() => void refreshUsage()} />
        </div>
      )}
      {section === 'templates' && <DesignStudio />}
      {section === 'scout' && <div className="h-full overflow-y-auto custom-scroll"><ScoutPanel /></div>}
      {section === 'brand' && (
        <div className="h-full overflow-y-auto custom-scroll">
          <OnboardingWizard session={session} onComplete={handleOnboardingComplete} onSkip={() => navigate('agent')} />
        </div>
      )}
      {section === 'contact' && <div className="h-full overflow-y-auto custom-scroll"><ContactPanel /></div>}
      {section === 'admin' && session.isPlatformAdmin && (
        <div className="h-full overflow-y-auto custom-scroll"><AdminPanel /></div>
      )}
      {(section === 'account' || section === 'memory' || section === 'privacy' || section === 'personalization') && (
        <div className="h-full overflow-y-auto custom-scroll">
          <SettingsPanel section={section} session={session} onLogout={() => void handleLogout()} onReopenBrand={() => navigate('brand')} />
        </div>
      )}
    </AppShell>
  );
}
