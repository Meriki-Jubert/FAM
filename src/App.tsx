import {
  BookOpenCheck,
  CalendarClock,
  DatabaseBackup,
  Eye,
  FileText,
  GraduationCap,
  HelpCircle,
  History,
  Home,
  Link2,
  LogOut,
  RotateCcw,
  Scale,
  ScrollText,
  Smartphone,
  Sparkles,
  Timer,
  TrendingUp,
  Trophy,
  User as UserIcon,
  Users,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AccountPanel } from './components/AccountPanel';
import { AcademicsPanel } from './components/academics/AcademicsPanel';
import { AiProvidersPanel } from './components/admin/AiProvidersPanel';
import { AppReleasesPanel } from './components/admin/AppReleasesPanel';
import { AuditLogPanel } from './components/admin/AuditLogPanel';
import { BackupPanel } from './components/admin/BackupPanel';
import { GradingScalesPanel } from './components/admin/GradingScalesPanel';
import { LinksPanel } from './components/admin/LinksPanel';
import { UsersPanel } from './components/admin/UsersPanel';
import { AiCompanionPanel } from './components/ai/AiCompanionPanel';
import { ParentAiBubble } from './components/ai/ParentAiBubble';
import { ChangePasswordView } from './components/ChangePasswordView';
import { FocusPanel } from './components/focus/FocusPanel';
import { GpaPanel } from './components/gpa/GpaPanel';
import { LeaguePanel } from './components/league/LeaguePanel';
import { LoginView } from './components/LoginView';
import { NotificationsMenu } from './components/NotificationsMenu';
import { OfflineBanner } from './components/OfflineBanner';
import { PlannerPanel } from './components/planner/PlannerPanel';
import { PWAInstallButton } from './components/PWAInstallButton';
import { QuizRoomPanel } from './components/quiz/QuizRoomPanel';
import { ResultAuditLogPanel } from './components/results/ResultAuditLogPanel';
import { ResultsPanel } from './components/results/ResultsPanel';
import { RoleDashboard } from './components/RoleDashboard';
import { ServerSetupView } from './components/ServerSetupView';
import { ThemeToggle } from './components/ThemeToggle';
import { ToolsPanel } from './components/tools/ToolsPanel';
import { WrappedPanel } from './components/wrapped/WrappedPanel';
import { useTheme } from './hooks/useTheme';
import { ApiError, apiRequest } from './lib/api';
import {
  clearAllNativeNotifications,
  configureNativeNotificationsAuth,
  consumePendingNativeNavigation,
  listenToNativeNotificationTaps,
  setPendingNotificationStudentId,
  syncNativeStudyAlarmsFromServer,
  triggerNativeNotificationSync,
  type NativeNavigationPayload,
  type NotificationTargetTab,
} from './lib/androidNotifications';
import { formatRoleLabel } from './lib/format';
import {
  startLiveEvents,
  stopLiveEvents,
  subscribeLiveEvent,
  subscribeLiveReconnect,
} from './lib/liveEvents';
import {
  cachedApiGet,
  initOfflineNetworkListeners,
  setOfflineActiveUser,
  wipeUserOfflineData,
} from './lib/offlineSync';
import {
  hydratePlatformConfig,
  isNativePlatform,
  setMobileToken,
} from './lib/platform';
import { setActiveViewYear } from './lib/yearContext';
import type { DashboardData, SelectableAcademicYearDTO, StudentSummary, User } from './types';

type AppTab =
  | 'home'
  | 'academics'
  | 'results'
  | 'gpa'
  | 'focus'
  | 'league'
  | 'planner'
  | 'quiz'
  | 'wrapped'
  | 'tools'
  | 'ai'
  | 'ai-providers'
  | 'history'
  | 'scales'
  | 'users'
  | 'links'
  | 'audit'
  | 'backups'
  | 'releases'
  | 'account';

interface NavItem {
  id: AppTab;
  label: string;
  Icon: typeof Home;
  activeGroup?: AppTab[];
}

const LIVE_TABS_HIDDEN_IN_PAST_YEAR = new Set<AppTab>(['planner', 'quiz', 'ai', 'focus']);

function fallbackAcademicYear(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const start = m >= 9 ? y : y - 1;
  return `${start}/${start + 1}`;
}

function buildFallbackSelectableYears(currentYr: string): SelectableAcademicYearDTO[] {
  const m = /^(\d{4})/.exec(currentYr);
  const currentStart = m ? Number.parseInt(m[1], 10) : new Date().getUTCFullYear();
  const out: SelectableAcademicYearDTO[] = [];
  for (let yr = currentStart; yr >= 2015; yr -= 1) {
    out.push({
      academicYear: `${yr}/${yr + 1}`,
      startYear: yr,
      hasRecords: yr === currentStart,
      isCurrent: yr === currentStart,
      programLevel: null,
      department: null,
      source: yr === currentStart ? 'current' : 'none',
    });
  }
  return out;
}

export default function App() {
  const { mode: themeMode, setMode: setThemeMode, isDark: isDarkTheme } = useTheme();
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [backendUnavailable, setBackendUnavailable] = useState(false);
  const [backendNotice, setBackendNotice] = useState<string | null>(null);
  const [nativeMode, setNativeMode] = useState(() => isNativePlatform());
  const [configuredServerUrl, setConfiguredServerUrl] = useState<string | null>(null);
  const [showServerSetup, setShowServerSetup] = useState(false);

  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [wrappedInitialMode, setWrappedInitialMode] = useState<'semester' | 'yearly'>('semester');
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  const [currentAcademicYear, setCurrentAcademicYear] = useState<string>(fallbackAcademicYear);
  const [selectableYears, setSelectableYears] = useState<SelectableAcademicYearDTO[]>(() =>
    buildFallbackSelectableYears(fallbackAcademicYear()),
  );
  const [selectedViewYear, setSelectedViewYear] = useState<string>('');

  const isPastYearView = Boolean(
    selectedViewYear && currentAcademicYear && selectedViewYear !== currentAcademicYear,
  );

  const hydrateSession = useCallback(async () => {
    setAuthLoading(true);
    try {
      const platform = await hydratePlatformConfig();
      setNativeMode(platform.isNative);
      setConfiguredServerUrl(platform.serverUrl);

      if (platform.isNative && !platform.serverUrl) {
        setShowServerSetup(true);
        setUser(null);
        setOfflineActiveUser(null);
        setBackendUnavailable(false);
        setBackendNotice(null);
        return;
      }

      setShowServerSetup(false);
      const res = await apiRequest<{ user: User }>('/api/auth/me');
      setUser(res.user);
      setOfflineActiveUser(res.user.id);
      setBackendUnavailable(false);
      setBackendNotice(null);
    } catch (err) {
      setUser(null);
      setOfflineActiveUser(null);
      setActiveViewYear(null);
      if (err instanceof ApiError && err.status === 0) {
        setBackendUnavailable(true);
        setBackendNotice(err.message);
      } else {
        setBackendUnavailable(false);
        setBackendNotice(null);
      }
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    setDashboardLoading(true);
    setDashboardError(null);
    try {
      const { data } = await cachedApiGet<DashboardData>('/api/dashboard');
      setDashboardData(data);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PASSWORD_CHANGE_REQUIRED') {
        setUser((prev) => (prev ? { ...prev, mustChangePassword: true } : prev));
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        setOfflineActiveUser(null);
        return;
      }
      setDashboardError(err instanceof ApiError ? err.message : 'Unable to load dashboard.');
    } finally {
      setDashboardLoading(false);
    }
  }, []);

  const loadSelectableYears = useCallback(async () => {
    if (!user || user.mustChangePassword) return;
    try {
      let targetStudentId = user.role === 'student' ? user.id : '';
      if (!targetStudentId) {
        const { data: listRes } = await cachedApiGet<{ students: StudentSummary[] }>(
          '/api/academics/students',
        );
        targetStudentId = listRes.students[0]?.id ?? '';
      }
      if (!targetStudentId) {
        const fallbackYr = fallbackAcademicYear();
        setCurrentAcademicYear(fallbackYr);
        setSelectableYears(buildFallbackSelectableYears(fallbackYr));
        setSelectedViewYear((prev) => prev || fallbackYr);
        return;
      }
      const { data: yearsRes } = await cachedApiGet<{
        currentAcademicYear: string;
        years: SelectableAcademicYearDTO[];
      }>(`/api/academics/students/${targetStudentId}/years`);
      setCurrentAcademicYear(yearsRes.currentAcademicYear);
      setSelectableYears(
        yearsRes.years.length > 0
          ? yearsRes.years
          : buildFallbackSelectableYears(yearsRes.currentAcademicYear),
      );
      setSelectedViewYear((prev) => {
        if (prev && yearsRes.years.some((y) => y.academicYear === prev)) {
          return prev;
        }
        return yearsRes.currentAcademicYear;
      });
    } catch {
      // Keep fallback year list if academics year endpoint is temporarily unavailable
    }
  }, [user]);

  useEffect(() => {
    const cleanupOffline = initOfflineNetworkListeners();
    void hydrateSession();
    return () => cleanupOffline();
  }, [hydrateSession]);

  // Configure native Android back button and status bar appearance
  useEffect(() => {
    if (!nativeMode) return;
    let removeBack: (() => void) | null = null;

    void import('@capacitor/app')
      .then(async ({ App: CapApp }) => {
        const handle = await CapApp.addListener('backButton', ({ canGoBack }) => {
          const openDialog = document.querySelector('[role="dialog"]');
          if (openDialog) {
            const closeBtn = openDialog.querySelector<HTMLButtonElement>(
              'button[aria-label*="Close"], button[aria-label*="Cancel"]',
            );
            closeBtn?.click();
            return;
          }
          if (activeTab !== 'home' && user) {
            setActiveTab('home');
            return;
          }
          if (canGoBack) {
            window.history.back();
          } else {
            void CapApp.minimizeApp();
          }
        });
        removeBack = () => void handle.remove();
      })
      .catch(() => undefined);

    return () => {
      removeBack?.();
    };
  }, [nativeMode, activeTab, user]);

  useEffect(() => {
    if (!nativeMode) return;
    void import('@capacitor/status-bar')
      .then(async ({ StatusBar, Style }) => {
        await StatusBar.setStyle({ style: isDarkTheme ? Style.Dark : Style.Light });
        await StatusBar.setBackgroundColor({ color: isDarkTheme ? '#0B1220' : '#FFFFFF' });
      })
      .catch(() => undefined);
  }, [nativeMode, isDarkTheme]);

  useEffect(() => {
    if (user && !user.mustChangePassword) {
      setOfflineActiveUser(user.id);
      startLiveEvents(user.id);
      void loadDashboard();
      void loadSelectableYears();
      if (nativeMode) {
        void configureNativeNotificationsAuth(user.id, user.role);
        void triggerNativeNotificationSync();
        if (user.role === 'student') {
          void syncNativeStudyAlarmsFromServer();
        }
      }
      const unsubDash = subscribeLiveEvent('dashboard:updated', () => {
        void loadDashboard();
      });
      const unsubFocus = subscribeLiveEvent('focus:updated', () => {
        void loadDashboard();
      });
      const unsubResults = subscribeLiveEvent('results:updated', () => {
        void loadDashboard();
      });
      const unsubAppNotif = subscribeLiveEvent('app_notification:created', () => {
        if (nativeMode) {
          void triggerNativeNotificationSync();
        }
      });
      const unsubReconnect = subscribeLiveReconnect(() => {
        void loadDashboard();
        if (nativeMode) {
          void triggerNativeNotificationSync();
        }
      });
      return () => {
        unsubDash();
        unsubFocus();
        unsubResults();
        unsubAppNotif();
        unsubReconnect();
      };
    } else {
      stopLiveEvents();
      setDashboardData(null);
      setActiveViewYear(null);
      setSelectedViewYear('');
      if (!user) {
        setOfflineActiveUser(null);
      }
      return undefined;
    }
  }, [user, nativeMode, loadDashboard, loadSelectableYears]);

  // Handle Android notification tap deep-links & actions (only inside native app)
  useEffect(() => {
    if (!nativeMode || !user || user.mustChangePassword) return;
    const applyNav = (payload: NativeNavigationPayload | null) => {
      if (!payload) return;
      if (payload.studentId) {
        setPendingNotificationStudentId(payload.studentId);
      }
      if (payload.targetTab) {
        setActiveTab(payload.targetTab as AppTab);
      }
      if (payload.action === 'start_timer') {
        setActiveTab('focus');
      } else if (payload.action === 'skip_block') {
        setActiveTab('planner');
      }
    };

    void consumePendingNativeNavigation().then(applyNav);
    let removeListener: (() => void) | null = null;
    void listenToNativeNotificationTaps(applyNav).then((unsub) => {
      removeListener = unsub;
    });
    const onOnline = () => {
      void triggerNativeNotificationSync();
    };
    window.addEventListener('online', onOnline);
    return () => {
      removeListener?.();
      window.removeEventListener('online', onOnline);
    };
  }, [nativeMode, user]);

  useEffect(() => {
    setActiveViewYear(isPastYearView ? selectedViewYear : null);
  }, [isPastYearView, selectedViewYear]);

  useEffect(() => {
    if (isPastYearView && LIVE_TABS_HIDDEN_IN_PAST_YEAR.has(activeTab)) {
      setActiveTab('home');
    }
  }, [isPastYearView, activeTab]);

  const handleSelectViewYear = (nextYear: string) => {
    const isPast = Boolean(nextYear && currentAcademicYear && nextYear !== currentAcademicYear);
    setActiveViewYear(isPast ? nextYear : null);
    setSelectedViewYear(nextYear);
    setWrappedInitialMode('semester');
    if (isPast && LIVE_TABS_HIDDEN_IN_PAST_YEAR.has(activeTab)) {
      setActiveTab('home');
    }
    void loadDashboard();
  };

  const handleLogin = async (username: string, password: string) => {
    setActiveViewYear(null);
    const res = await apiRequest<{ user: User; mobileToken?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username,
        password,
        clientType: nativeMode ? 'capacitor' : 'web',
      }),
    });
    if (nativeMode && res.mobileToken) {
      await setMobileToken(res.mobileToken);
    }
    setBackendUnavailable(false);
    setBackendNotice(null);
    setSelectedViewYear('');
    setActiveTab('home');
    setOfflineActiveUser(res.user.id);
    setUser(res.user);
  };

  const handleLogout = async () => {
    const previousUserId = user?.id ?? null;
    stopLiveEvents();
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local auth state even if session already expired
    }
    if (nativeMode) {
      await clearAllNativeNotifications();
      await setMobileToken(null);
    }
    if (previousUserId) {
      await wipeUserOfflineData(previousUserId);
    }
    setOfflineActiveUser(null);
    setActiveViewYear(null);
    setSelectedViewYear('');
    setUser(null);
    setDashboardData(null);
    setActiveTab('home');
  };

  const handleChangePassword = async (currentPassword: string, newPassword: string) => {
    const res = await apiRequest<{ user: User }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setUser(res.user);
  };

  if (authLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50 dark:bg-[#0B1220]">
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Loading FAMS...</p>
      </div>
    );
  }

  if (showServerSetup) {
    return (
      <ServerSetupView
        initialUrl={configuredServerUrl}
        onConnected={(nextUrl) => {
          setConfiguredServerUrl(nextUrl);
          setShowServerSetup(false);
          void hydrateSession();
        }}
        onCancel={configuredServerUrl ? () => setShowServerSetup(false) : undefined}
        themeMode={themeMode}
        onThemeChange={setThemeMode}
      />
    );
  }

  if (!user) {
    return (
      <>
        <OfflineBanner />
        <LoginView
          onLogin={handleLogin}
          backendUnavailable={backendUnavailable}
          backendNotice={backendNotice}
          themeMode={themeMode}
          onThemeChange={setThemeMode}
          serverUrl={configuredServerUrl}
          onChangeServer={nativeMode ? () => setShowServerSetup(true) : undefined}
        />
      </>
    );
  }

  if (user.mustChangePassword) {
    return (
      <>
        <OfflineBanner />
        <ChangePasswordView
          user={user}
          forced
          onChangePassword={handleChangePassword}
          onLogout={handleLogout}
        />
      </>
    );
  }

  const rawDesktopNavItems: NavItem[] =
    user.role === 'admin'
      ? [
          { id: 'home', label: 'Overview', Icon: Home },
          { id: 'academics', label: 'Academics', Icon: GraduationCap },
          { id: 'results', label: 'Results', Icon: FileText },
          { id: 'gpa', label: 'GPA', Icon: TrendingUp },
          { id: 'focus', label: 'Focus', Icon: Timer },
          { id: 'league', label: 'League', Icon: Trophy },
          { id: 'planner', label: 'Planner', Icon: CalendarClock },
          { id: 'wrapped', label: 'Wrapped', Icon: BookOpenCheck },
          { id: 'tools', label: 'Tools', Icon: Wrench },
          { id: 'ai-providers', label: 'AI Providers', Icon: Sparkles },
          { id: 'scales', label: 'Scales', Icon: Scale },
          { id: 'users', label: 'Users', Icon: Users },
          { id: 'links', label: 'Links', Icon: Link2 },
          { id: 'audit', label: 'Audit', Icon: ScrollText },
          { id: 'backups', label: 'Backups', Icon: DatabaseBackup },
          { id: 'releases', label: 'Android App', Icon: Smartphone },
          { id: 'account', label: 'Account', Icon: UserIcon },
        ]
      : user.role === 'parent'
        ? [
            { id: 'home', label: 'Overview', Icon: Home },
            { id: 'academics', label: 'Academics', Icon: GraduationCap },
            { id: 'results', label: 'Results', Icon: FileText },
            { id: 'gpa', label: 'GPA', Icon: TrendingUp },
            { id: 'focus', label: 'Focus', Icon: Timer },
            { id: 'league', label: 'League', Icon: Trophy },
            { id: 'planner', label: 'Planner', Icon: CalendarClock },
            { id: 'wrapped', label: 'Wrapped', Icon: BookOpenCheck },
            { id: 'tools', label: 'Tools', Icon: Wrench },
            { id: 'history', label: 'History', Icon: History },
            { id: 'account', label: 'Account', Icon: UserIcon },
          ]
        : [
            { id: 'home', label: 'Overview', Icon: Home },
            { id: 'academics', label: 'Academics', Icon: GraduationCap },
            { id: 'results', label: 'Results', Icon: FileText },
            { id: 'gpa', label: 'GPA', Icon: TrendingUp },
            { id: 'focus', label: 'Focus', Icon: Timer },
            { id: 'league', label: 'League', Icon: Trophy },
            { id: 'planner', label: 'Planner', Icon: CalendarClock },
            { id: 'quiz', label: 'Quiz Room', Icon: HelpCircle },
            { id: 'wrapped', label: 'Wrapped', Icon: BookOpenCheck },
            { id: 'tools', label: 'Tools', Icon: Wrench },
            { id: 'ai', label: 'AI Tutor', Icon: Sparkles },
            { id: 'account', label: 'Account', Icon: UserIcon },
          ];

  const desktopNavItems: NavItem[] = isPastYearView
    ? rawDesktopNavItems.filter((item) => !LIVE_TABS_HIDDEN_IN_PAST_YEAR.has(item.id))
    : rawDesktopNavItems;

  const mobileNavItems: NavItem[] =
    user.role === 'admin'
      ? [
          { id: 'home', label: 'Overview', Icon: Home },
          {
            id: 'results',
            label: 'Study',
            Icon: FileText,
            activeGroup: isPastYearView
              ? ['academics', 'results', 'gpa', 'league', 'wrapped', 'tools', 'scales', 'ai-providers']
              : ['academics', 'results', 'gpa', 'focus', 'league', 'planner', 'wrapped', 'tools', 'scales', 'ai-providers'],
          },
          { id: 'users', label: 'Users', Icon: Users, activeGroup: ['users', 'links'] },
          { id: 'audit', label: 'Audit', Icon: ScrollText, activeGroup: ['audit', 'backups', 'releases'] },
          { id: 'account', label: 'Account', Icon: UserIcon },
        ]
      : user.role === 'parent'
        ? [
            { id: 'home', label: 'Overview', Icon: Home },
            { id: 'results', label: 'Results', Icon: FileText, activeGroup: ['academics', 'results', 'gpa'] },
            {
              id: isPastYearView ? 'league' : 'focus',
              label: isPastYearView ? 'Archive' : 'Study',
              Icon: isPastYearView ? Trophy : Timer,
              activeGroup: isPastYearView
                ? ['league', 'wrapped', 'tools']
                : ['focus', 'league', 'planner', 'wrapped', 'tools'],
            },
            { id: 'history', label: 'History', Icon: History },
            { id: 'account', label: 'Account', Icon: UserIcon },
          ]
        : [
            { id: 'home', label: 'Overview', Icon: Home },
            { id: 'results', label: 'Results', Icon: FileText, activeGroup: ['academics', 'results'] },
            { id: 'gpa', label: 'GPA', Icon: TrendingUp },
            {
              id: isPastYearView ? 'league' : 'focus',
              label: isPastYearView ? 'Archive' : 'Study',
              Icon: isPastYearView ? Trophy : Timer,
              activeGroup: isPastYearView
                ? ['league', 'wrapped', 'tools']
                : ['focus', 'league', 'planner', 'quiz', 'wrapped', 'tools', 'ai'],
            },
            { id: 'account', label: 'Account', Icon: UserIcon },
          ];

  const mobileGridClass =
    mobileNavItems.length === 5
      ? 'grid-cols-5'
      : mobileNavItems.length === 4
        ? 'grid-cols-4'
        : 'grid-cols-3';

  const effectiveViewYear = selectedViewYear || currentAcademicYear;

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-900 dark:bg-[#0B1220] dark:text-slate-100">
      <OfflineBanner />

      <div className="flex flex-1">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-64 lg:shrink-0 lg:flex-col lg:self-start lg:border-r lg:border-slate-200 lg:bg-white lg:dark:border-slate-800 lg:dark:bg-slate-900">
          <div className="flex h-16 items-center border-b border-slate-100 px-6 dark:border-slate-800">
            <span className="text-lg font-bold tracking-tight text-[#0F2942] dark:text-slate-100">
              FAMS
            </span>
          </div>

          <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto p-4" aria-label="Main navigation">
            {desktopNavItems.map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          <div className="border-t border-slate-100 p-4 dark:border-slate-800">
            <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              {user.displayName}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {formatRoleLabel(user.role)} · @{user.username}
            </p>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="mt-3 flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Compact Top Bar (<= 56px mobile) */}
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/90 px-4 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90 sm:px-6 lg:h-16">
            <div className="flex min-w-0 items-center gap-3">
              <span className="text-base font-bold tracking-tight text-[#0F2942] whitespace-nowrap shrink-0 lg:hidden dark:text-slate-100">
                FAMS
              </span>
              <span className="hidden truncate text-sm font-medium text-slate-600 lg:inline dark:text-slate-400">
                {desktopNavItems.find((item) => item.id === activeTab)?.label ?? 'Overview'}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="global-academic-year-select" className="sr-only">
                Academic year view
              </label>
              <select
                id="global-academic-year-select"
                aria-label="Academic year view"
                value={effectiveViewYear}
                onChange={(e) => handleSelectViewYear(e.target.value)}
                className="min-h-[36px] w-auto min-w-[168px] shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 pr-7 font-mono text-xs font-medium text-slate-800 whitespace-nowrap tabular-nums sm:min-w-[186px] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {selectableYears.map((yr) => (
                  <option key={yr.academicYear} value={yr.academicYear}>
                    {yr.academicYear}
                    {yr.isCurrent ? ' (Current)' : yr.hasRecords ? ' · Data' : ''}
                  </option>
                ))}
              </select>
              <NotificationsMenu onNavigate={(tab) => setActiveTab(tab)} />
              <PWAInstallButton variant="header" />
              <ThemeToggle mode={themeMode} onChange={setThemeMode} compact />
            </div>
          </header>

          {isPastYearView && (
            <div
              role="status"
              className="border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-950 sm:px-6 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-100"
            >
              <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs sm:text-sm">
                  <Eye className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
                  <span className="font-semibold font-mono tabular-nums">
                    Viewing {selectedViewYear} — read only
                  </span>
                  <span className="hidden text-xs text-amber-800 sm:inline dark:text-amber-200/80">
                    Showing archived academics, grades, GPA, League, and Wrapped up to this academic year.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setWrappedInitialMode('yearly');
                      setActiveTab('wrapped');
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-100 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-100 dark:hover:bg-slate-800"
                  >
                    <BookOpenCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Yearly Wrapped
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectViewYear(currentAcademicYear)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-100 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-100 dark:hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Back to current year
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Main Workspace */}
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-6 sm:px-6 lg:pb-10 lg:pt-8">
            {/* Compact Mobile Sub-Tabs for Admin & Parent */}
            {user.role === 'admin' &&
              (activeTab === 'results' ||
                activeTab === 'gpa' ||
                activeTab === 'focus' ||
                activeTab === 'league' ||
                activeTab === 'planner' ||
                activeTab === 'wrapped' ||
                activeTab === 'tools' ||
                activeTab === 'scales' ||
                activeTab === 'ai-providers') && (
                <div
                  className={`mb-5 grid gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 lg:hidden dark:border-slate-800 dark:bg-slate-900 ${
                    isPastYearView ? 'grid-cols-3 sm:grid-cols-7' : 'grid-cols-3 sm:grid-cols-9'
                  }`}
                  role="tablist"
                  aria-label="Study and results sections"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'results'}
                    onClick={() => setActiveTab('results')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'results'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Results
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'gpa'}
                    onClick={() => setActiveTab('gpa')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'gpa'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    GPA
                  </button>
                  {!isPastYearView && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'focus'}
                      onClick={() => setActiveTab('focus')}
                      className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                        activeTab === 'focus'
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Focus
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'league'}
                    onClick={() => setActiveTab('league')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'league'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    League
                  </button>
                  {!isPastYearView && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'planner'}
                      onClick={() => setActiveTab('planner')}
                      className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                        activeTab === 'planner'
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Planner
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'wrapped'}
                    onClick={() => setActiveTab('wrapped')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'wrapped'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Wrapped
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'tools'}
                    onClick={() => setActiveTab('tools')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'tools'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Tools
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'scales'}
                    onClick={() => setActiveTab('scales')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'scales'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Scales
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'ai-providers'}
                    onClick={() => setActiveTab('ai-providers')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors ${
                      activeTab === 'ai-providers'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    AI
                  </button>
                </div>
              )}

            {(user.role === 'parent' || user.role === 'student') &&
              (activeTab === 'focus' ||
                activeTab === 'league' ||
                activeTab === 'planner' ||
                activeTab === 'quiz' ||
                activeTab === 'wrapped' ||
                activeTab === 'tools' ||
                (user.role === 'student' && activeTab === 'ai')) && (
                <div
                  className={`mb-5 grid gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 lg:hidden dark:border-slate-800 dark:bg-slate-900 ${
                    isPastYearView
                      ? 'grid-cols-3'
                      : user.role === 'student'
                        ? 'grid-cols-4 sm:grid-cols-7'
                        : 'grid-cols-5'
                  }`}
                  role="tablist"
                  aria-label="Study sections"
                >
                  {!isPastYearView && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'focus'}
                      onClick={() => setActiveTab('focus')}
                      className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                        activeTab === 'focus'
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Focus
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'league'}
                    onClick={() => setActiveTab('league')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                      activeTab === 'league'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    League
                  </button>
                  {!isPastYearView && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'planner'}
                      onClick={() => setActiveTab('planner')}
                      className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                        activeTab === 'planner'
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Planner
                    </button>
                  )}
                  {!isPastYearView && user.role === 'student' && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'quiz'}
                      onClick={() => setActiveTab('quiz')}
                      className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                        activeTab === 'quiz'
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Quiz
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'wrapped'}
                    onClick={() => setActiveTab('wrapped')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                      activeTab === 'wrapped'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Wrapped
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'tools'}
                    onClick={() => setActiveTab('tools')}
                    className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                      activeTab === 'tools'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Tools
                  </button>
                  {!isPastYearView && user.role === 'student' && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'ai'}
                      onClick={() => setActiveTab('ai')}
                      className={`min-h-[40px] rounded-lg text-[11px] font-medium transition-colors sm:text-sm ${
                        activeTab === 'ai'
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      AI
                    </button>
                  )}
                </div>
              )}

            {user.role === 'parent' && (activeTab === 'results' || activeTab === 'gpa') && (
              <div
                className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 lg:hidden dark:border-slate-800 dark:bg-slate-900"
                role="tablist"
                aria-label="Results and GPA"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'results'}
                  onClick={() => setActiveTab('results')}
                  className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeTab === 'results'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Results
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'gpa'}
                  onClick={() => setActiveTab('gpa')}
                  className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeTab === 'gpa'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  GPA
                </button>
              </div>
            )}

            {user.role === 'admin' && (activeTab === 'users' || activeTab === 'links') && (
              <div
                className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 lg:hidden dark:border-slate-800 dark:bg-slate-900"
                role="tablist"
                aria-label="User management sections"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'users'}
                  onClick={() => setActiveTab('users')}
                  className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeTab === 'users'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Users
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'links'}
                  onClick={() => setActiveTab('links')}
                  className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeTab === 'links'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Family Links
                </button>
              </div>
            )}

            {user.role === 'admin' && (activeTab === 'audit' || activeTab === 'backups' || activeTab === 'releases') && (
              <div
                className="mb-5 grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 lg:hidden dark:border-slate-800 dark:bg-slate-900"
                role="tablist"
                aria-label="Audit, backup, and release sections"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'audit'}
                  onClick={() => setActiveTab('audit')}
                  className={`min-h-[40px] rounded-lg text-xs font-medium transition-colors sm:text-sm ${
                    activeTab === 'audit'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Audit Log
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'backups'}
                  onClick={() => setActiveTab('backups')}
                  className={`min-h-[40px] rounded-lg text-xs font-medium transition-colors sm:text-sm ${
                    activeTab === 'backups'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Backups
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'releases'}
                  onClick={() => setActiveTab('releases')}
                  className={`min-h-[40px] rounded-lg text-xs font-medium transition-colors sm:text-sm ${
                    activeTab === 'releases'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Android App
                </button>
              </div>
            )}

            {activeTab === 'home' && (
              <RoleDashboard
                key={`home-${effectiveViewYear || 'current'}`}
                data={dashboardData}
                loading={dashboardLoading}
                error={dashboardError}
                isPastYearView={isPastYearView}
                viewYear={effectiveViewYear}
                onRetry={() => void loadDashboard()}
                onNavigate={(tab) => setActiveTab(tab)}
              />
            )}

            {activeTab === 'academics' && (
              <AcademicsPanel
                key={`academics-${effectiveViewYear || 'current'}`}
                currentUser={user}
                isPastYearView={isPastYearView}
                viewYear={effectiveViewYear}
                onYearsUpdated={() => void loadSelectableYears()}
                onOpenPlanner={() => setActiveTab('planner')}
                onOpenAiTutor={() => setActiveTab('ai')}
              />
            )}

            {activeTab === 'results' && (
              <ResultsPanel
                key={`results-${effectiveViewYear || 'current'}`}
                currentUser={user}
                isPastYearView={isPastYearView}
                viewYear={effectiveViewYear}
                onYearsUpdated={() => void loadSelectableYears()}
              />
            )}

            {activeTab === 'gpa' && (
              <GpaPanel
                key={`gpa-${effectiveViewYear || 'current'}`}
                currentUser={user}
                isPastYearView={isPastYearView}
                viewYear={effectiveViewYear}
                onYearsUpdated={() => void loadSelectableYears()}
              />
            )}

            {activeTab === 'focus' && !isPastYearView && <FocusPanel currentUser={user} />}

            {activeTab === 'league' && (
              <LeaguePanel
                key={`league-${effectiveViewYear || 'current'}`}
                currentUser={user}
                isPastYearView={isPastYearView}
                viewYear={effectiveViewYear}
              />
            )}

            {activeTab === 'planner' && !isPastYearView && (
              <PlannerPanel
                currentUser={user}
                onOpenFocus={() => setActiveTab('focus')}
                onOpenQuiz={() => setActiveTab('quiz')}
              />
            )}

            {activeTab === 'quiz' && !isPastYearView && user.role === 'student' && (
              <QuizRoomPanel
                onOpenPlanner={() => setActiveTab('planner')}
                onOpenTutor={() => setActiveTab('ai')}
              />
            )}

            {activeTab === 'wrapped' && (
              <WrappedPanel
                key={`wrapped-${effectiveViewYear || 'current'}-${wrappedInitialMode}`}
                currentUser={user}
                isPastYearView={isPastYearView}
                viewYear={effectiveViewYear}
                initialMode={wrappedInitialMode}
                onOpenAcademics={() => setActiveTab('academics')}
              />
            )}

            {activeTab === 'tools' && (
              <ToolsPanel
                key={`tools-${effectiveViewYear || 'current'}`}
                currentUser={user}
                isPastYearView={isPastYearView}
              />
            )}

            {activeTab === 'ai' && !isPastYearView && user.role === 'student' && (
              <AiCompanionPanel currentUser={user} />
            )}

            {activeTab === 'ai-providers' && user.role === 'admin' && <AiProvidersPanel />}

            {activeTab === 'history' && user.role === 'parent' && (
              <ResultAuditLogPanel currentUser={user} />
            )}

            {activeTab === 'scales' && user.role === 'admin' && <GradingScalesPanel />}

            {activeTab === 'users' && user.role === 'admin' && (
              <UsersPanel currentUser={user} onDataChanged={() => void loadDashboard()} />
            )}

            {activeTab === 'links' && user.role === 'admin' && (
              <LinksPanel onDataChanged={() => void loadDashboard()} />
            )}

            {activeTab === 'audit' && user.role === 'admin' && <AuditLogPanel />}

            {activeTab === 'backups' && user.role === 'admin' && (
              <BackupPanel onDataChanged={() => void loadDashboard()} />
            )}

            {activeTab === 'releases' && user.role === 'admin' && <AppReleasesPanel />}

            {activeTab === 'account' && (
              <AccountPanel
                user={user}
                themeMode={themeMode}
                onThemeChange={setThemeMode}
                onChangePassword={handleChangePassword}
                onLogout={handleLogout}
                serverUrl={configuredServerUrl}
                onChangeServer={nativeMode ? () => setShowServerSetup(true) : undefined}
                onNavigateNotification={(tab: NotificationTargetTab, studentId?: string | null) => {
                  if (studentId) {
                    setPendingNotificationStudentId(studentId);
                  }
                  setActiveTab(tab as AppTab);
                }}
              />
            )}
          </main>
        </div>
      </div>

      {/* Fixed Mobile Bottom Navigation (<= 5 tabs) */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 pb-safe backdrop-blur-md lg:hidden dark:border-slate-800 dark:bg-slate-900/95"
      >
        <div className={`grid h-16 items-center ${mobileGridClass}`}>
          {mobileNavItems.map(({ id, label, Icon, activeGroup }) => {
            const active = activeGroup ? activeGroup.includes(activeTab) : activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex min-h-[48px] flex-col items-center justify-center gap-1 transition-colors ${
                  active
                    ? 'text-[#0F2942] dark:text-blue-400'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span className="text-[11px] font-medium leading-none">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
      {/* Floating Parent AI Helper Bubble — mounted outside tabs so chat stays open with history */}
      {user.role === 'parent' && !isPastYearView && <ParentAiBubble currentUser={user} />}
    </div>
  );
}
