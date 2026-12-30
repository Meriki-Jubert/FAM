import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  Home,
  RefreshCw,
  ShieldCheck,
  Volume2,
  Wifi,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchAppNotificationFeed,
  fetchAppNotificationPreferences,
  getNativeNotificationStatus,
  markAppNotificationsRead,
  openNativeBatterySettings,
  openNativeExactAlarmSettings,
  openNativeNotificationSettings,
  pushNativeNotificationPreferences,
  requestNativeNotificationPermissions,
  saveAppNotificationPreferences,
  sendNativeTestNotification,
  triggerNativeNotificationSync,
  type AppNotificationFeedItem,
  type AppNotificationPreferences,
  type NativeNotificationStatus,
  type NotificationTargetTab,
} from '../lib/androidNotifications';
import { formatTimestamp } from '../lib/format';
import { subscribeLiveEvent, subscribeLiveReconnect } from '../lib/liveEvents';
import { isNativeAndroid } from '../lib/platform';
import type { User } from '../types';

interface NotificationSettingsCardProps {
  user: User;
  onNavigate?: (tab: NotificationTargetTab, studentId?: string | null) => void;
}

const DEFAULT_PREFS: AppNotificationPreferences = {
  studyAlarmsEnabled: true,
  resultsEnabled: true,
  parentActivityEnabled: true,
  achievementsEnabled: true,
  deadlinesEnabled: true,
  systemEnabled: true,
  quietHoursEnabled: true,
  quietStart: '22:00',
  quietEnd: '06:00',
  alarmSoundMode: 'notification',
  dailyStudySummaryEnabled: true,
  instantModeEnabled: false,
  autoReturnTimeEnabled: false,
  updatedAt: null,
};

/**
 * Android-app-only notification settings, permission guide, battery help,
 * optional Instant Mode, and overflow inbox (so alerts beyond 5/day are kept).
 * Never renders on the website.
 */
export function NotificationSettingsCard({ user, onNavigate }: NotificationSettingsCardProps) {
  const [nativeStatus, setNativeStatus] = useState<NativeNotificationStatus | null>(null);
  const [prefs, setPrefs] = useState<AppNotificationPreferences>(DEFAULT_PREFS);
  const [inbox, setInbox] = useState<AppNotificationFeedItem[]>([]);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [dailyUsed, setDailyUsed] = useState(0);
  const [dailyLimit, setDailyLimit] = useState(5);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showInbox, setShowInbox] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [status, serverPrefs, feed] = await Promise.all([
        getNativeNotificationStatus(),
        fetchAppNotificationPreferences().catch(() => DEFAULT_PREFS),
        fetchAppNotificationFeed().catch(() => null),
      ]);
      setNativeStatus(status);
      setPrefs(serverPrefs);
      await pushNativeNotificationPreferences(serverPrefs);
      if (feed) {
        setInbox(feed.items);
        setLastSyncAt(feed.lastSyncAt || status?.lastSyncAt || null);
        setDailyUsed(feed.deliveredCountToday);
        setDailyLimit(feed.dailyLimit);
      } else if (status?.lastSyncAt) {
        setLastSyncAt(status.lastSyncAt);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isNativeAndroid()) return;
    void loadAll();
    const unsubNotif = subscribeLiveEvent('app_notification:created', () => {
      void loadAll();
    });
    const unsubReconnect = subscribeLiveReconnect(() => {
      void loadAll();
    });
    return () => {
      unsubNotif();
      unsubReconnect();
    };
  }, [loadAll]);

  if (!isNativeAndroid()) {
    return null;
  }

  const updatePref = async (patch: Partial<Omit<AppNotificationPreferences, 'updatedAt'>>) => {
    setSaving(true);
    setNotice(null);
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    try {
      const saved = await saveAppNotificationPreferences(patch);
      setPrefs(saved);
      setNotice('Notification settings saved.');
    } catch {
      setPrefs(prefs);
      setNotice('Could not save settings right now. Try again on home Wi-Fi.');
    } finally {
      setSaving(false);
    }
  };

  const handleRequestPermission = async () => {
    const granted = await requestNativeNotificationPermissions();
    const updated = await getNativeNotificationStatus();
    setNativeStatus(updated);
    setNotice(
      granted
        ? 'Notification permission granted.'
        : 'Notifications are currently blocked. Open Android settings below to allow FAMS alerts.',
    );
  };

  const handleSendTest = async () => {
    await sendNativeTestNotification();
    setNotice('Test notification sent.');
  };

  const handleSyncNow = async () => {
    await triggerNativeNotificationSync();
    await loadAll();
    setNotice('Sync requested.');
  };

  const handleMarkAllRead = async () => {
    await markAppNotificationsRead({ markAllRead: true }).catch(() => undefined);
    setInbox((prev) => prev.map((item) => ({ ...item, isRead: true })));
  };

  const unreadCount = inbox.filter((i) => !i.isRead).length;

  const categoryRows: Array<{
    key: keyof Pick<
      AppNotificationPreferences,
      | 'studyAlarmsEnabled'
      | 'resultsEnabled'
      | 'parentActivityEnabled'
      | 'achievementsEnabled'
      | 'deadlinesEnabled'
      | 'systemEnabled'
    >;
    label: string;
    description: string;
  }> = [
    { key: 'studyAlarmsEnabled', label: 'Study alarms', description: '10-min heads-up, start alerts, timer check-ins (works offline)' },
    { key: 'resultsEnabled', label: 'Results', description: 'New results, verification, edits, and GPA updates (hidden on lock screen)' },
    { key: 'parentActivityEnabled', label: 'Parent activity', description: 'Comments, replies, study sessions, and summaries' },
    { key: 'achievementsEnabled', label: 'Achievements', description: 'Streaks, badges, weekly champions, family goals, and Wrapped' },
    { key: 'deadlinesEnabled', label: 'Deadlines', description: 'Exams, assignments, CA reminders, resits, and morning planner' },
    { key: 'systemEnabled', label: 'System', description: 'App updates, backups, storage, AI status, and sign-in notices' },
  ];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
            <Bell className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
            Android Notifications
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Local self-hosted alerts for this phone only. Times use Africa/Douala.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSyncNow()}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Sync now
          </button>
          <button
            type="button"
            onClick={() => void handleSendTest()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0F2942] px-3 text-xs font-medium text-white hover:bg-[#163a5c] dark:bg-blue-600 dark:hover:bg-blue-500"
          >
            Send test notification
          </button>
        </div>
      </div>

      {notice && (
        <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/30 dark:text-blue-200">
          {notice}
        </div>
      )}

      {/* Sync summary */}
      <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl bg-slate-50 p-3.5 text-xs dark:bg-slate-950/60 sm:grid-cols-2">
        <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <Clock className="h-4 w-4 text-slate-500" aria-hidden="true" />
          <span>
            Last sync:{' '}
            <strong className="font-mono">
              {lastSyncAt ? formatTimestamp(lastSyncAt) : 'Not synced yet'}
            </strong>
          </span>
        </div>
        <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <ShieldCheck className="h-4 w-4 text-slate-500" aria-hidden="true" />
          <span>
            Today’s alerts: <strong className="font-mono">{dailyUsed}/{dailyLimit}</strong>{' '}
            (extra alerts stay in inbox)
          </span>
        </div>
      </div>

      {/* Permissions guidance (Android 13+ notifications & Android 12+ exact alarms) */}
      {nativeStatus && (
        <div className="mt-4 space-y-2.5">
          {!nativeStatus.notificationsGranted ? (
            <div className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2">
                <BellOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Notifications are turned off for FAMS. Without permission, study alarms and family updates cannot appear.
                </span>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => void handleRequestPermission()}
                  className="rounded-lg bg-amber-700 px-3 py-1.5 font-medium text-white hover:bg-amber-800"
                >
                  Allow
                </button>
                <button
                  type="button"
                  onClick={() => void openNativeNotificationSettings()}
                  className="rounded-lg border border-amber-400 px-3 py-1.5 font-medium hover:bg-amber-100 dark:hover:bg-amber-900/40"
                >
                  Settings
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Notifications permission is enabled.
            </div>
          )}

          {nativeStatus.sdkInt >= 31 && !nativeStatus.exactAlarmsAllowed && (
            <div className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Exact alarms are off. Study reminders may ring a few minutes late unless you enable Alarms & reminders.
                </span>
              </div>
              <button
                type="button"
                onClick={() => void openNativeExactAlarmSettings()}
                className="shrink-0 rounded-lg border border-amber-400 px-3 py-1.5 font-medium hover:bg-amber-100 dark:hover:bg-amber-900/40"
              >
                Enable exact alarms
              </button>
            </div>
          )}

          {!nativeStatus.ignoringBatteryOptimizations && (
            <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2">
                <BatteryCharging className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                <span>
                  Some phones pause background sync or delay alarms. Set FAMS battery usage to Unrestricted if alerts arrive late.
                </span>
              </div>
              <button
                type="button"
                onClick={() => void openNativeBatterySettings()}
                className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-900 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                Battery help
              </button>
            </div>
          )}
        </div>
      )}

      {/* Categories */}
      <div className="mt-5 divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
        {categoryRows.map((row) => (
          <label
            key={row.key}
            className="flex cursor-pointer items-center justify-between gap-4 py-3"
          >
            <div>
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{row.label}</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{row.description}</div>
            </div>
            <input
              type="checkbox"
              checked={prefs[row.key]}
              disabled={saving}
              onChange={(e) => void updatePref({ [row.key]: e.target.checked })}
              className="h-5 w-5 rounded border-slate-300 accent-[#0F2942]"
            />
          </label>
        ))}
      </div>

      {/* Quiet hours */}
      <div className="mt-4 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
        <label className="flex cursor-pointer items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Quiet hours</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Silences non-alarm notifications at night (default 22:00 – 06:00 Africa/Douala).
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs.quietHoursEnabled}
            disabled={saving}
            onChange={(e) => void updatePref({ quietHoursEnabled: e.target.checked })}
            className="h-5 w-5 rounded border-slate-300 accent-[#0F2942]"
          />
        </label>
        {prefs.quietHoursEnabled && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              From
              <input
                type="time"
                value={prefs.quietStart}
                onChange={(e) => void updatePref({ quietStart: e.target.value })}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              To
              <input
                type="time"
                value={prefs.quietEnd}
                onChange={(e) => void updatePref({ quietEnd: e.target.value })}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
          </div>
        )}
      </div>

      {/* Alarm sound & Parent daily summary & Instant Mode */}
      <div className="mt-4 space-y-3">
        {user.role === 'student' && (
          <>
            <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Home className="h-4 w-4 text-slate-500" aria-hidden="true" />
                  Fill my return time automatically
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Off by default. Detects home only when your FAMS server is reachable on Wi-Fi (no GPS or location permission) after 2+ hours away during usual return hours. Never overwrites a manual entry, and parents never see it.
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.autoReturnTimeEnabled}
                disabled={saving}
                onChange={(e) => void updatePref({ autoReturnTimeEnabled: e.target.checked })}
                className="h-5 w-5 rounded border-slate-300 accent-[#0F2942]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Volume2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
                  Full alarm sound for study starts
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Off by default (normal notification sound). Turn on to ring like an alarm clock.
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.alarmSoundMode === 'alarm'}
                disabled={saving}
                onChange={(e) =>
                  void updatePref({ alarmSoundMode: e.target.checked ? 'alarm' : 'notification' })
                }
                className="h-5 w-5 rounded border-slate-300 accent-[#0F2942]"
              />
            </label>
          </>
        )}

        {user.role === 'parent' && (
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
            <div>
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Daily study summary
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Receive an evening recap of your child’s study time (in addition to max 1 start alert per hour).
              </div>
            </div>
            <input
              type="checkbox"
              checked={prefs.dailyStudySummaryEnabled}
              disabled={saving}
              onChange={(e) => void updatePref({ dailyStudySummaryEnabled: e.target.checked })}
              className="h-5 w-5 rounded border-slate-300 accent-[#0F2942]"
            />
          </label>
        )}

        <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <div>
            <div className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
              <Wifi className="h-4 w-4 text-slate-500" aria-hidden="true" />
              Instant mode (home Wi-Fi)
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Keeps a persistent connection for near-instant alerts on home Wi-Fi. Requires an ongoing notification and uses extra battery.
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs.instantModeEnabled}
            disabled={saving}
            onChange={(e) => void updatePref({ instantModeEnabled: e.target.checked })}
            className="h-5 w-5 rounded border-slate-300 accent-[#0F2942]"
          />
        </label>
      </div>

      {/* Overflow inbox */}
      <div className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowInbox((v) => !v)}
            className="text-sm font-medium text-[#0F2942] hover:underline dark:text-blue-400"
          >
            {showInbox ? 'Hide' : 'View'} in-app notification inbox ({unreadCount} unread)
          </button>
          {showInbox && unreadCount > 0 && (
            <button
              type="button"
              onClick={() => void handleMarkAllRead()}
              className="text-xs text-slate-600 hover:underline dark:text-slate-400"
            >
              Mark all read
            </button>
          )}
        </div>
        {showInbox && (
          <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
            {inbox.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">No notifications yet.</p>
            ) : (
              inbox.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (!item.isRead) {
                      void markAppNotificationsRead({ readIds: [item.id] }).catch(() => undefined);
                      setInbox((prev) =>
                        prev.map((x) => (x.id === item.id ? { ...x, isRead: true } : x)),
                      );
                    }
                    onNavigate?.(item.targetTab, item.relatedStudentId);
                  }}
                  className={`block w-full rounded-xl border p-3 text-left text-xs transition-colors ${
                    item.isRead
                      ? 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/40'
                      : 'border-blue-200 bg-blue-50/60 dark:border-blue-900/50 dark:bg-blue-950/20'
                  }`}
                >
                  <div className="font-medium text-slate-900 dark:text-slate-100">{item.title}</div>
                  <div className="mt-0.5 text-slate-600 dark:text-slate-400">{item.message}</div>
                  <div className="mt-1 font-mono text-[10px] text-slate-500">
                    {formatTimestamp(item.createdAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
}
