import {
  BookOpenCheck,
  CalendarClock,
  DatabaseBackup,
  FileText,
  GraduationCap,
  HelpCircle,
  History,
  Home,
  Link2,
  LogOut,
  Scale,
  ScrollText,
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
import { ThemeToggle } from './components/ThemeToggle';
import { ToolsPanel } from './components/tools/ToolsPanel';
import { WrappedPanel } from './components/wrapped/WrappedPanel';
import { useTheme } from './hooks/useTheme';
import { ApiError, apiRequest } from './lib/api';
import { formatRoleLabel } from './lib/format';
import type { DashboardData, User } from './types';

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
  | 'account';

interface NavItem {
  id: AppTab;
  label: string;
  Icon: typeof Home;
  activeGroup?: AppTab[];
}

export default function App() {
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [backendUnavailable, setBackendUnavailable] = useState(false);
  const [backendNotice, setBackendNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  const hydrateSession = useCallback(async () => {
    setAuthLoading(true);
    try {
      const res = await apiRequest<{ user: User }>('/api/auth/me');
      setUser(res.user);
      setBackendUnavailable(false);
      setBackendNotice(null);
    } catch (err) {
      setUser(null);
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
      const data = await apiRequest<DashboardData>('/api/dashboard');
      setDashboardData(data);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PASSWORD_CHANGE_REQUIRED') {
        setUser((prev) => (prev ? { ...prev, mustChangePassword: true } : prev));
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        return;
      }
      setDashboardError(err instanceof ApiError ? err.message : 'Unable to load dashboard.');
    } finally {
      setDashboardLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrateSession();
  }, [hydrateSession]);

  useEffect(() => {
    if (user && !user.mustChangePassword) {
      void loadDashboard();
    } else {
      setDashboardData(null);
    }
  }, [user, loadDashboard]);

  const handleLogin = async (username: string, password: string) => {
    const res = await apiRequest<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setBackendUnavailable(false);
    setBackendNotice(null);
    setActiveTab('home');
    setUser(res.user);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local auth state even if session already expired
    }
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

  const desktopNavItems: NavItem[] =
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

  const mobileNavItems: NavItem[] =
    user.role === 'admin'
      ? [
          { id: 'home', label: 'Overview', Icon: Home },
          {
            id: 'results',
            label: 'Study',
            Icon: FileText,
            activeGroup: ['academics', 'results', 'gpa', 'focus', 'league', 'planner', 'wrapped', 'tools', 'scales', 'ai-providers'],
          },
          { id: 'users', label: 'Users', Icon: Users, activeGroup: ['users', 'links'] },
          { id: 'audit', label: 'Audit', Icon: ScrollText, activeGroup: ['audit', 'backups'] },
          { id: 'account', label: 'Account', Icon: UserIcon },
        ]
      : user.role === 'parent'
        ? [
            { id: 'home', label: 'Overview', Icon: Home },
            { id: 'results', label: 'Results', Icon: FileText, activeGroup: ['academics', 'results', 'gpa'] },
            { id: 'focus', label: 'Study', Icon: Timer, activeGroup: ['focus', 'league', 'planner', 'wrapped', 'tools'] },
            { id: 'history', label: 'History', Icon: History },
            { id: 'account', label: 'Account', Icon: UserIcon },
          ]
        : [
            { id: 'home', label: 'Overview', Icon: Home },
            { id: 'results', label: 'Results', Icon: FileText, activeGroup: ['academics', 'results'] },
            { id: 'gpa', label: 'GPA', Icon: TrendingUp },
            { id: 'focus', label: 'Study', Icon: Timer, activeGroup: ['focus', 'league', 'planner', 'quiz', 'wrapped', 'tools', 'ai'] },
            { id: 'account', label: 'Account', Icon: UserIcon },
          ];

  const mobileGridClass =
    mobileNavItems.length === 5
      ? 'grid-cols-5'
      : mobileNavItems.length === 4
        ? 'grid-cols-4'
        : 'grid-cols-3';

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
              <NotificationsMenu onNavigate={(tab) => setActiveTab(tab)} />
              <PWAInstallButton variant="header" />
              <ThemeToggle mode={themeMode} onChange={setThemeMode} compact />
            </div>
          </header>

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
                  className="mb-5 grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 sm:grid-cols-9 lg:hidden dark:border-slate-800 dark:bg-slate-900"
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
                    user.role === 'student' ? 'grid-cols-4 sm:grid-cols-7' : 'grid-cols-5'
                  }`}
                  role="tablist"
                  aria-label="Study sections"
                >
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
                  {user.role === 'student' && (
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
                  {user.role === 'student' && (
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

            {user.role === 'admin' && (activeTab === 'audit' || activeTab === 'backups') && (
              <div
                className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 lg:hidden dark:border-slate-800 dark:bg-slate-900"
                role="tablist"
                aria-label="Audit and backup sections"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'audit'}
                  onClick={() => setActiveTab('audit')}
                  className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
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
                  className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors ${
                    activeTab === 'backups'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Backups
                </button>
              </div>
            )}

            {activeTab === 'home' && (
              <RoleDashboard
                data={dashboardData}
                loading={dashboardLoading}
                error={dashboardError}
                onRetry={() => void loadDashboard()}
                onNavigate={(tab) => setActiveTab(tab)}
              />
            )}

            {activeTab === 'academics' && (
              <AcademicsPanel
                currentUser={user}
                onOpenPlanner={() => setActiveTab('planner')}
                onOpenAiTutor={() => setActiveTab('ai')}
              />
            )}

            {activeTab === 'results' && <ResultsPanel currentUser={user} />}

            {activeTab === 'gpa' && <GpaPanel currentUser={user} />}

            {activeTab === 'focus' && <FocusPanel currentUser={user} />}

            {activeTab === 'league' && <LeaguePanel currentUser={user} />}

            {activeTab === 'planner' && (
              <PlannerPanel
                currentUser={user}
                onOpenFocus={() => setActiveTab('focus')}
                onOpenQuiz={() => setActiveTab('quiz')}
              />
            )}

            {activeTab === 'quiz' && user.role === 'student' && (
              <QuizRoomPanel
                onOpenPlanner={() => setActiveTab('planner')}
                onOpenTutor={() => setActiveTab('ai')}
              />
            )}

            {activeTab === 'wrapped' && (
              <WrappedPanel
                currentUser={user}
                onOpenAcademics={() => setActiveTab('academics')}
              />
            )}

            {activeTab === 'tools' && <ToolsPanel currentUser={user} />}

            {activeTab === 'ai' && user.role === 'student' && (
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

            {activeTab === 'account' && (
              <AccountPanel
                user={user}
                themeMode={themeMode}
                onThemeChange={setThemeMode}
                onChangePassword={handleChangePassword}
                onLogout={handleLogout}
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
      {user.role === 'parent' && <ParentAiBubble currentUser={user} />}
    </div>
  );
}
