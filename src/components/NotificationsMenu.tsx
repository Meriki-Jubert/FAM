import {
  Bell,
  CheckCheck,
  CheckCircle2,
  FileText,
  MessageSquare,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../lib/api';
import { formatTimestamp } from '../lib/format';
import { subscribeLiveEvent, subscribeLiveReconnect } from '../lib/liveEvents';
import type { NotificationDTO, NotificationEventType, NotificationTargetTab } from '../types';

interface NotificationsMenuProps {
  onNavigate: (tab: NotificationTargetTab) => void;
}

const FALLBACK_POLL_INTERVAL_MS = 180_000;

function NotificationIcon({ type }: { type: NotificationEventType }) {
  switch (type) {
    case 'result_new':
      return <FileText className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />;
    case 'result_verified':
      return (
        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      );
    case 'comment_new':
      return (
        <MessageSquare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
      );
    case 'gpa_change':
      return <TrendingUp className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />;
    case 'weekly_target_hit':
      return <Target className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />;
    case 'weekly_target_missed':
      return <Target className="h-4 w-4 text-rose-600 dark:text-rose-400" aria-hidden="true" />;
  }
}

export function NotificationsMenu({ onNavigate }: NotificationsMenuProps) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadNotifications = useCallback(async (quiet = false) => {
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const data = await apiRequest<{ notifications: NotificationDTO[]; unreadCount: number }>(
        '/api/notifications?limit=30',
      );
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
      setError(null);
    } catch (err) {
      if (!quiet) {
        setError(err instanceof ApiError ? err.message : 'Unable to load notifications.');
      }
    } finally {
      if (!quiet) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadNotifications(true);
    const unsubEvent = subscribeLiveEvent('notification:created', () => {
      void loadNotifications(true);
    });
    const unsubReconnect = subscribeLiveReconnect(() => {
      void loadNotifications(true);
    });
    const timer = window.setInterval(() => {
      void loadNotifications(true);
    }, FALLBACK_POLL_INTERVAL_MS);
    return () => {
      unsubEvent();
      unsubReconnect();
      window.clearInterval(timer);
    };
  }, [loadNotifications]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      void loadNotifications(false);
    }
  };

  const handleNotificationClick = async (item: NotificationDTO) => {
    if (!item.isRead) {
      setNotifications((prev) =>
        prev.map((n) =>
          n.id === item.id ? { ...n, isRead: true, readAt: new Date().toISOString() } : n,
        ),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
      try {
        await apiRequest(`/api/notifications/${item.id}/read`, { method: 'POST' });
      } catch {
        void loadNotifications(true);
      }
    }
    setOpen(false);
    if (item.targetTab) {
      onNavigate(item.targetTab);
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0 || markingAll) return;
    setMarkingAll(true);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      setNotifications((prev) =>
        prev.map((n) => (n.isRead ? n : { ...n, isRead: true, readAt: new Date().toISOString() })),
      );
      setUnreadCount(0);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to mark notifications as read.');
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={handleToggle}
        aria-label={
          unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-badge"
            className="absolute -right-1 -top-1 inline-flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-[18px] text-white tabular-nums"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="fixed inset-x-3 top-16 z-50 flex max-h-[75dvh] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-96 dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Notifications
              </h2>
              <p className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {unreadCount === 0 ? 'All caught up' : `${unreadCount} unread`}
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  disabled={markingAll}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[#0F2942] hover:bg-slate-100 disabled:opacity-50 dark:text-blue-400 dark:hover:bg-slate-800"
                >
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close notifications"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading && notifications.length === 0 ? (
              <p className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                Loading notifications...
              </p>
            ) : error ? (
              <div className="p-4 text-sm text-red-700 dark:text-red-300">
                <p>{error}</p>
                <button
                  type="button"
                  onClick={() => void loadNotifications(false)}
                  className="mt-2 text-xs font-semibold underline"
                >
                  Retry
                </button>
              </div>
            ) : notifications.length === 0 ? (
              <div className="p-8 text-center">
                <Bell className="mx-auto h-7 w-7 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-300">
                  No notifications yet
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Updates for results, comments, big GPA shifts, and weekly study goals appear here.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {notifications.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => void handleNotificationClick(item)}
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 ${
                        item.isRead ? '' : 'bg-blue-50/60 dark:bg-blue-950/25'
                      }`}
                    >
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-800 dark:ring-slate-700">
                        <NotificationIcon type={item.eventType} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span
                            className={`text-xs font-semibold leading-snug ${
                              item.isRead
                                ? 'text-slate-800 dark:text-slate-200'
                                : 'text-slate-950 dark:text-white'
                            }`}
                          >
                            {item.title}
                          </span>
                          {!item.isRead && (
                            <span
                              className="mt-1 h-2 w-2 shrink-0 rounded-full bg-blue-600 dark:bg-blue-400"
                              aria-label="Unread"
                            />
                          )}
                        </span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                          {item.message}
                        </span>
                        <span className="mt-1 block font-mono text-[10px] text-slate-500 tabular-nums dark:text-slate-500">
                          {formatTimestamp(item.createdAt)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
