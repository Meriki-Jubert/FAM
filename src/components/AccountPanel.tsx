import { KeyRound, LogOut, Server } from 'lucide-react';
import { useState } from 'react';
import { formatRoleLabel, formatTimestamp } from '../lib/format';
import type { ThemeMode, User } from '../types';
import { AndroidDownloadCard } from './AndroidDownloadCard';
import { ChangePasswordView } from './ChangePasswordView';
import { NotificationSettingsCard } from './NotificationSettingsCard';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle } from './ThemeToggle';
import type { NotificationTargetTab } from '../lib/androidNotifications';

interface AccountPanelProps {
  user: User;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onLogout: () => Promise<void>;
  serverUrl?: string | null;
  onChangeServer?: () => void;
  onNavigateNotification?: (tab: NotificationTargetTab, studentId?: string | null) => void;
}

export function AccountPanel({
  user,
  themeMode,
  onThemeChange,
  onChangePassword,
  onLogout,
  serverUrl,
  onChangeServer,
  onNavigateNotification,
}: AccountPanelProps) {
  const [showPasswordForm, setShowPasswordForm] = useState(false);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Account & Preferences
        </h1>
        <dl className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 text-sm dark:border-slate-800 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Display name</dt>
            <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
              {user.displayName}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Username</dt>
            <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
              @{user.username}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Role</dt>
            <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
              {formatRoleLabel(user.role)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Last sign-in</dt>
            <dd className="mt-1 font-mono text-slate-900 tabular-nums dark:text-slate-100">
              {formatTimestamp(user.lastLoginAt)}
            </dd>
          </div>
        </dl>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Appearance
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Follow your device setting automatically or pick light or dark mode.
        </p>
        <div className="mt-4">
          <ThemeToggle mode={themeMode} onChange={onThemeChange} />
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Password & Security
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Updating your password signs out all other active sessions for this account.
            </p>
          </div>
          {!showPasswordForm && (
            <button
              type="button"
              onClick={() => setShowPasswordForm(true)}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              Change password
            </button>
          )}
        </div>

        {showPasswordForm && (
          <div className="mt-6 border-t border-slate-100 pt-6 dark:border-slate-800">
            <ChangePasswordView
              user={user}
              forced={false}
              onChangePassword={onChangePassword}
              onCancel={() => setShowPasswordForm(false)}
            />
          </div>
        )}
      </section>

      {onChangeServer && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
                <Server className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                FAMS Server Connection
              </h2>
              <p className="mt-1 truncate font-mono text-xs text-slate-600 dark:text-slate-400">
                {serverUrl || 'Not configured'}
              </p>
            </div>
            <button
              type="button"
              onClick={onChangeServer}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              Change server
            </button>
          </div>
        </section>
      )}

      <NotificationSettingsCard user={user} onNavigate={onNavigateNotification} />

      <AndroidDownloadCard />

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex-1">
          <PWAInstallButton variant="card" />
        </div>
        <button
          type="button"
          onClick={() => void onLogout()}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-red-200 bg-white px-5 text-sm font-medium text-red-700 transition-colors hover:bg-red-50 dark:border-red-900/60 dark:bg-slate-900 dark:text-red-400 dark:hover:bg-red-950/40"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          Sign out
        </button>
      </div>
    </div>
  );
}
