import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Square,
  Target,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import {
  consumePendingNotificationStudentId,
  syncNativeTimerNotification,
} from '../../lib/androidNotifications';
import { formatDurationHms, formatDurationShort, formatTimestamp } from '../../lib/format';
import { subscribeLiveEvent, subscribeLiveReconnect } from '../../lib/liveEvents';
import { setCachedEntry } from '../../lib/offlineStore';
import {
  cachedApiGet,
  generateClientOpId,
  isNetworkOrOfflineError,
  onOfflineSyncCompleted,
  queueOfflineAction,
} from '../../lib/offlineSync';
import { getActiveViewYear } from '../../lib/yearContext';
import type {
  FocusCourseOption,
  FocusSessionDTO,
  StudentFocusReport,
  StudentLiveStatus,
  StudentSummary,
  User,
} from '../../types';

interface FocusPanelProps {
  currentUser: User;
}

const MAX_SESSION_SECONDS = 3 * 60 * 60;

type GoalTimeUnit = 'hours' | 'minutes';

function defaultUnitForMinutes(minutes: number): GoalTimeUnit {
  return minutes >= 60 ? 'hours' : 'minutes';
}

function formatGoalValueForUnit(minutes: number, unit: GoalTimeUnit): string {
  if (!Number.isFinite(minutes) || minutes < 0) return '';
  if (unit === 'hours') {
    return String(Number((minutes / 60).toFixed(2)));
  }
  return String(Math.round(minutes));
}

function parseGoalInputToMinutes(value: string, unit: GoalTimeUnit): number {
  const num = Number.parseFloat(value);
  if (!Number.isFinite(num)) return Number.NaN;
  return unit === 'hours' ? Math.round(num * 60) : Math.round(num);
}

export function FocusPanel({ currentUser }: FocusPanelProps) {
  const isStudent = currentUser.role === 'student';

  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [liveStatuses, setLiveStatuses] = useState<StudentLiveStatus[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [data, setData] = useState<StudentFocusReport | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [tickNowMs, setTickNowMs] = useState(() => Date.now());

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [cachedNoticeAt, setCachedNoticeAt] = useState<string | null>(null);

  // Course selection & add new course
  const [selectedCourseKey, setSelectedCourseKey] = useState('');
  const [showAddCourse, setShowAddCourse] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newCredits, setNewCredits] = useState('3');
  const [addingCourse, setAddingCourse] = useState(false);

  // Goals editor (student only)
  const [editingGoals, setEditingGoals] = useState(false);
  const [dailyGoalInput, setDailyGoalInput] = useState('2');
  const [dailyGoalUnit, setDailyGoalUnit] = useState<GoalTimeUnit>('hours');
  const [weeklyGoalInput, setWeeklyGoalInput] = useState('10');
  const [weeklyGoalUnit, setWeeklyGoalUnit] = useState<GoalTimeUnit>('hours');
  const [savingGoals, setSavingGoals] = useState(false);

  // Inline delete confirmation (no window.confirm)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingExcludeCode, setTogglingExcludeCode] = useState<string | null>(null);

  const triggeredRefreshRef = useRef<string>('');

  const loadFocus = useCallback(
    async (studentIdOverride?: string, silent = false) => {
      if (!silent) setLoading(true);
      if (!silent) setError(null);
      try {
        const params = new URLSearchParams();
        const sid = studentIdOverride ?? selectedStudentId;
        if (!isStudent && sid) {
          params.set('studentId', sid);
        }
        const qs = params.toString();
        const apiPath = `/api/focus${qs ? `?${qs}` : ''}`;
        const { data: res, fromCache, updatedAt } = await cachedApiGet<{
          students: StudentSummary[];
          liveStatuses: StudentLiveStatus[];
          data: StudentFocusReport | null;
        }>(apiPath, { cacheKey: apiPath });

        setStudents(res.students);
        setLiveStatuses(res.liveStatuses ?? []);
        setData(res.data);
        setCachedNoticeAt(fromCache ? updatedAt : null);
        if (!isStudent && !sid && res.students.length > 0) {
          const pendingId = consumePendingNotificationStudentId();
          const validPending = pendingId && res.students.some((s) => s.id === pendingId);
          setSelectedStudentId(validPending ? pendingId : res.students[0].id);
        }
        if (res.data) {
          const offset = new Date(res.data.serverNow).getTime() - Date.now();
          setClockOffsetMs(offset);
          setTickNowMs(Date.now() + offset);
          if (!editingGoals) {
            const dMin = res.data.goals.dailyTargetMinutes;
            const wMin = res.data.goals.weeklyTargetMinutes;
            const dUnit = defaultUnitForMinutes(dMin);
            const wUnit = defaultUnitForMinutes(wMin);
            setDailyGoalUnit(dUnit);
            setDailyGoalInput(formatGoalValueForUnit(dMin, dUnit));
            setWeeklyGoalUnit(wUnit);
            setWeeklyGoalInput(formatGoalValueForUnit(wMin, wUnit));
          }
          if (res.data.courses.length > 0) {
            setSelectedCourseKey((prev) =>
              prev && res.data!.courses.some((c) => c.courseCode === prev)
                ? prev
                : res.data!.courses[0].courseCode,
            );
          }
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof ApiError ? err.message : 'Unable to load focus timer.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isStudent, selectedStudentId, editingGoals],
  );

  useEffect(() => {
    void loadFocus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-sync live on server events, returning to tab, unlocking phone, or finishing offline queue replay
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadFocus(undefined, true);
      }
    };
    const unsubscribeSync = onOfflineSyncCompleted(() => {
      void loadFocus(undefined, true);
    });
    const unsubscribeLive = subscribeLiveEvent('focus:updated', () => {
      void loadFocus(undefined, true);
    });
    const unsubscribeReconnect = subscribeLiveReconnect(() => {
      void loadFocus(undefined, true);
    });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribeSync();
      unsubscribeLive();
      unsubscribeReconnect();
    };
  }, [loadFocus]);

  // 1-second server-synced ticker while any timer is running
  const hasAnyRunning =
    data?.activeSession?.status === 'running' ||
    (!isStudent && liveStatuses.some((s) => s.status === 'studying'));

  useEffect(() => {
    if (!hasAnyRunning) return;
    const id = setInterval(() => {
      setTickNowMs(Date.now() + clockOffsetMs);
    }, 1000);
    return () => clearInterval(id);
  }, [hasAnyRunning, clockOffsetMs]);

  // Periodic background refresh (30s for parent/admin live status, 60s for running student)
  useEffect(() => {
    if (!isStudent) {
      const id = setInterval(() => void loadFocus(undefined, true), 30_000);
      return () => clearInterval(id);
    }
    if (data?.activeSession?.status === 'running') {
      const id = setInterval(() => void loadFocus(undefined, true), 60_000);
      return () => clearInterval(id);
    }
    return undefined;
  }, [isStudent, data?.activeSession?.status, loadFocus]);

  const activeSession = data?.activeSession ?? null;

  // Keep Android ongoing timer notification synced while studying/paused (no-op on web)
  useEffect(() => {
    if (!isStudent) return;
    if (!activeSession || (activeSession.status !== 'running' && activeSession.status !== 'paused')) {
      void syncNativeTimerNotification(null);
      return;
    }
    void syncNativeTimerNotification({
      sessionId: activeSession.id,
      courseCode: activeSession.courseCode,
      courseName: activeSession.courseName,
      status: activeSession.status,
      elapsedSeconds: activeSession.liveElapsedSeconds ?? activeSession.accumulatedSeconds,
    });
  }, [isStudent, activeSession?.id, activeSession?.status, activeSession?.courseCode, activeSession?.accumulatedSeconds]);

  // Automatically ask server to reconcile when crossing check-in prompt, deadline, or 3h cap
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'running') {
      triggeredRefreshRef.current = '';
      return;
    }
    const checkpoints = [
      { key: `prompt:${activeSession.nextCheckinAt}`, ts: activeSession.nextCheckinAt },
      { key: `deadline:${activeSession.checkinDeadlineAt}`, ts: activeSession.checkinDeadlineAt },
      { key: `cap:${activeSession.capAt}`, ts: activeSession.capAt },
    ];
    for (const cp of checkpoints) {
      if (!cp.ts) continue;
      const ms = new Date(cp.ts).getTime();
      if (Number.isFinite(ms) && tickNowMs >= ms && !triggeredRefreshRef.current.includes(cp.key)) {
        triggeredRefreshRef.current = `${triggeredRefreshRef.current}|${cp.key}`;
        void loadFocus(undefined, true);
        break;
      }
    }
  }, [activeSession, tickNowMs, loadFocus]);

  const liveElapsedSeconds = useMemo(() => {
    if (!activeSession) return 0;
    if (activeSession.status !== 'running' || !activeSession.lastResumedAt) {
      return activeSession.accumulatedSeconds;
    }
    const resumedMs = new Date(activeSession.lastResumedAt).getTime();
    const extra = Math.max(0, Math.floor((tickNowMs - resumedMs) / 1000));
    return Math.min(MAX_SESSION_SECONDS, activeSession.accumulatedSeconds + extra);
  }, [activeSession, tickNowMs]);

  const liveCheckinRemainingSec = useMemo(() => {
    if (!activeSession?.checkinPending || !activeSession.checkinDeadlineAt) return null;
    const deadlineMs = new Date(activeSession.checkinDeadlineAt).getTime();
    return Math.max(0, Math.ceil((deadlineMs - tickNowMs) / 1000));
  }, [activeSession, tickNowMs]);

  // Add live delta to Today / Week / Month totals for smooth progress bars
  const activeDeltaSeconds = useMemo(() => {
    if (!activeSession) return 0;
    return Math.max(0, liveElapsedSeconds - activeSession.liveElapsedSeconds);
  }, [activeSession, liveElapsedSeconds]);

  const displayTodaySec = (data?.report.todaySeconds ?? 0) + activeDeltaSeconds;
  const displayWeekSec = (data?.report.weekSeconds ?? 0) + activeDeltaSeconds;
  const displayMonthSec = (data?.report.monthSeconds ?? 0) + activeDeltaSeconds;

  const dailyTargetSec = (data?.goals.dailyTargetMinutes ?? 120) * 60;
  const weeklyTargetSec = (data?.goals.weeklyTargetMinutes ?? 600) * 60;
  const dailyPct = Math.min(100, Math.round((displayTodaySec / Math.max(1, dailyTargetSec)) * 100));
  const weeklyPct = Math.min(100, Math.round((displayWeekSec / Math.max(1, weeklyTargetSec)) * 100));

  const selectedCourse: FocusCourseOption | null = useMemo(() => {
    if (!data) return null;
    return data.courses.find((c) => c.courseCode === selectedCourseKey) ?? null;
  }, [data, selectedCourseKey]);

  const resultCourses = useMemo(
    () => (data?.courses ?? []).filter((c) => c.source === 'result'),
    [data],
  );
  const customCourses = useMemo(
    () => (data?.courses ?? []).filter((c) => c.source === 'custom'),
    [data],
  );

  const handleSelectStudent = (nextId: string) => {
    setSelectedStudentId(nextId);
    setFeedback(null);
    void loadFocus(nextId);
  };

  const handleAddCourse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAddingCourse(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ course: FocusCourseOption }>('/api/focus/courses', {
        method: 'POST',
        body: JSON.stringify({
          courseCode: newCode.trim().toUpperCase(),
          courseName: newName.trim(),
          creditValue: Number(newCredits) || 0,
        }),
      });
      setNewCode('');
      setNewName('');
      setNewCredits('3');
      setShowAddCourse(false);
      setSelectedCourseKey(res.course.courseCode);
      setFeedback(`Added ${res.course.courseCode} — ${res.course.courseName}.`);
      await loadFocus(undefined, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add course.');
    } finally {
      setAddingCourse(false);
    }
  };

  const persistLocalFocusCache = async (nextReport: StudentFocusReport) => {
    const yearScope = getActiveViewYear() ?? 'current';
    await setCachedEntry(currentUser.id, yearScope, '/api/focus', {
      students,
      liveStatuses,
      data: nextReport,
    });
  };

  const handleStart = async () => {
    if (!selectedCourse) {
      setError('Select or add a course before starting the focus timer.');
      return;
    }
    setActionBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest<{ session: FocusSessionDTO }>('/api/focus/sessions/start', {
        method: 'POST',
        body: JSON.stringify({
          courseCode: selectedCourse.courseCode,
          courseName: selectedCourse.courseName,
          creditValue: selectedCourse.creditValue,
          source: selectedCourse.source,
        }),
      });
      await loadFocus(undefined, true);
    } catch (err) {
      if (isStudent && data && isNetworkOrOfflineError(err)) {
        const clientOpId = generateClientOpId();
        const localSessionId = `offline-${clientOpId}`;
        const nowIso = new Date().toISOString();
        const capIso = new Date(Date.now() + MAX_SESSION_SECONDS * 1000).toISOString();
        const localSession: FocusSessionDTO = {
          id: localSessionId,
          studentId: currentUser.id,
          courseCode: selectedCourse.courseCode,
          courseName: selectedCourse.courseName,
          creditValue: selectedCourse.creditValue,
          source: selectedCourse.source,
          status: 'running',
          startedAt: nowIso,
          lastResumedAt: nowIso,
          accumulatedSeconds: 0,
          durationSeconds: 0,
          liveElapsedSeconds: 0,
          checkinPending: false,
          checkinPromptedAt: null,
          checkinDeadlineAt: null,
          nextCheckinAt: null,
          capAt: capIso,
          pauseReason: null,
          endedAt: null,
          endReason: null,
        };
        const nextReport: StudentFocusReport = {
          ...data,
          serverNow: nowIso,
          activeSession: localSession,
        };
        setData(nextReport);
        setClockOffsetMs(0);
        setTickNowMs(Date.now());
        setCachedNoticeAt(nowIso);
        await persistLocalFocusCache(nextReport);
        await queueOfflineAction({
          userId: currentUser.id,
          clientOpId,
          kind: 'focus_start',
          label: `Start Focus · ${selectedCourse.courseCode}`,
          payload: {
            localSessionId,
            courseCode: selectedCourse.courseCode,
            courseName: selectedCourse.courseName,
            creditValue: selectedCourse.creditValue,
            source: selectedCourse.source,
            startedAt: nowIso,
          },
        });
        setFeedback(`Started ${selectedCourse.courseCode} offline. Elapsed time will sync when back online.`);
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not start timer.');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleTimerAction = async (action: 'pause' | 'resume' | 'stop' | 'checkin') => {
    if (!activeSession) return;
    setActionBusy(true);
    setError(null);
    setFeedback(null);

    const applyLocalOfflineTimerAction = async () => {
      if (!data) return;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const elapsedNow = liveElapsedSeconds;
      let nextActive: FocusSessionDTO | null = activeSession;
      let nextReportData = data.report;

      if (action === 'pause') {
        nextActive = {
          ...activeSession,
          status: 'paused',
          accumulatedSeconds: elapsedNow,
          liveElapsedSeconds: elapsedNow,
          lastResumedAt: null,
          checkinPending: false,
          pauseReason: 'manual',
        };
      } else if (action === 'resume') {
        nextActive = {
          ...activeSession,
          status: 'running',
          lastResumedAt: nowIso,
          checkinPending: false,
          pauseReason: null,
        };
      } else if (action === 'checkin') {
        nextActive = {
          ...activeSession,
          checkinPending: false,
        };
      } else if (action === 'stop') {
        const addedSec = Math.max(0, elapsedNow - activeSession.liveElapsedSeconds);
        nextActive = null;
        nextReportData = {
          ...data.report,
          todaySeconds: data.report.todaySeconds + addedSec,
          weekSeconds: data.report.weekSeconds + addedSec,
          monthSeconds: data.report.monthSeconds + addedSec,
        };
      }

      const nextReport: StudentFocusReport = {
        ...data,
        serverNow: nowIso,
        activeSession: nextActive,
        report: nextReportData,
      };
      setData(nextReport);
      setCachedNoticeAt(nowIso);
      await persistLocalFocusCache(nextReport);

      const kindMap = {
        pause: 'focus_pause',
        resume: 'focus_resume',
        stop: 'focus_stop',
        checkin: 'focus_checkin',
      } as const;
      const labelMap = {
        pause: `Pause Focus · ${activeSession.courseCode}`,
        resume: `Resume Focus · ${activeSession.courseCode}`,
        stop: `Complete Focus · ${activeSession.courseCode} (${formatDurationShort(elapsedNow)})`,
        checkin: `Focus Check-in · ${activeSession.courseCode}`,
      } as const;

      await queueOfflineAction({
        userId: currentUser.id,
        kind: kindMap[action],
        label: labelMap[action],
        payload: {
          sessionId: activeSession.id,
          actionAt: nowIso,
          elapsedSeconds: elapsedNow,
        },
      });
      setFeedback(
        action === 'stop'
          ? 'Session saved offline and queued to sync when back online.'
          : 'Updated offline. Will sync automatically when connected.',
      );
    };

    if (activeSession.id.startsWith('offline-') && isStudent) {
      await applyLocalOfflineTimerAction();
      setActionBusy(false);
      return;
    }

    try {
      const res = await apiRequest<{
        timedOut?: boolean;
        autoStopped?: boolean;
        autoEvent?: 'auto_3h' | 'checkin_timeout' | null;
      }>(`/api/focus/sessions/${activeSession.id}/${action}`, {
        method: 'POST',
      });
      if (action === 'checkin') {
        setFeedback(
          res.timedOut
            ? 'Check-in expired — session was paused at the 45-minute prompt.'
            : 'Confirmed! Keep going.',
        );
      } else if (action === 'stop') {
        setFeedback(
          res.autoStopped
            ? 'Session reached the 3-hour limit and was stopped automatically.'
            : 'Study session saved.',
        );
      }
      await loadFocus(undefined, true);
    } catch (err) {
      if (isStudent && data && isNetworkOrOfflineError(err)) {
        await applyLocalOfflineTimerAction();
      } else {
        setError(err instanceof ApiError ? err.message : `Could not ${action} timer.`);
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleGoalUnitChange = (target: 'daily' | 'weekly', nextUnit: GoalTimeUnit) => {
    if (target === 'daily') {
      if (nextUnit === dailyGoalUnit) return;
      const mins = parseGoalInputToMinutes(dailyGoalInput, dailyGoalUnit);
      setDailyGoalUnit(nextUnit);
      if (Number.isFinite(mins)) {
        setDailyGoalInput(formatGoalValueForUnit(mins, nextUnit));
      }
      return;
    }
    if (nextUnit === weeklyGoalUnit) return;
    const mins = parseGoalInputToMinutes(weeklyGoalInput, weeklyGoalUnit);
    setWeeklyGoalUnit(nextUnit);
    if (Number.isFinite(mins)) {
      setWeeklyGoalInput(formatGoalValueForUnit(mins, nextUnit));
    }
  };

  const resetGoalInputsFromData = (dailyMin: number, weeklyMin: number) => {
    const dUnit = defaultUnitForMinutes(dailyMin);
    const wUnit = defaultUnitForMinutes(weeklyMin);
    setDailyGoalUnit(dUnit);
    setDailyGoalInput(formatGoalValueForUnit(dailyMin, dUnit));
    setWeeklyGoalUnit(wUnit);
    setWeeklyGoalInput(formatGoalValueForUnit(weeklyMin, wUnit));
  };

  const handleSaveGoals = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const daily = parseGoalInputToMinutes(dailyGoalInput, dailyGoalUnit);
    const weekly = parseGoalInputToMinutes(weeklyGoalInput, weeklyGoalUnit);
    if (!Number.isFinite(daily) || daily < 10 || daily > 720) {
      setError('Daily target must be between 10 min and 12h.');
      return;
    }
    if (!Number.isFinite(weekly) || weekly < 30 || weekly > 5040) {
      setError('Weekly target must be between 30 min and 84h.');
      return;
    }
    setSavingGoals(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/focus/goals', {
        method: 'PUT',
        body: JSON.stringify({ dailyTargetMinutes: daily, weeklyTargetMinutes: weekly }),
      });
      setEditingGoals(false);
      setFeedback(
        `Updated study targets (${formatDurationShort(daily * 60)} daily, ${formatDurationShort(weekly * 60)} weekly).`,
      );
      await loadFocus(undefined, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update study targets.');
    } finally {
      setSavingGoals(false);
    }
  };

  const dailyPreviewMin = parseGoalInputToMinutes(dailyGoalInput, dailyGoalUnit);
  const weeklyPreviewMin = parseGoalInputToMinutes(weeklyGoalInput, weeklyGoalUnit);

  const handleDeleteSession = async (sessionId: string) => {
    setDeletingId(sessionId);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/focus/sessions/${sessionId}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setFeedback('Session deleted and recorded in the audit log.');
      await loadFocus(undefined, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete session.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleToggleExcludeCourse = async (courseCode: string, excluded: boolean) => {
    setTogglingExcludeCode(courseCode);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/focus/courses/${encodeURIComponent(courseCode)}/exclude`, {
        method: 'PUT',
        body: JSON.stringify({ excluded }),
      });
      setFeedback(
        excluded
          ? `Excluded ${courseCode} from weekly study suggestions.`
          : `Included ${courseCode} back in weekly study suggestions.`,
      );
      await loadFocus(undefined, true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update course exclusion.');
    } finally {
      setTogglingExcludeCode(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Focus Timer &amp; Study Hours
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Server-timed sessions per course · Weeks start Monday (Africa/Douala).
            {!isStudent ? ' Read-only view.' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadFocus()}
          disabled={loading}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 self-start rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 sm:self-auto dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {cachedNoticeAt && (
        <p className="text-xs text-amber-800 dark:text-amber-300">
          Saved offline snapshot · Last updated {formatTimestamp(cachedNoticeAt)}
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200"
        >
          {feedback}
        </div>
      )}

      {/* Parent / Admin: Live "Who is studying now" panel */}
      {!isStudent && (
        <section aria-label="Live study status" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Who is studying now
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Auto-updates every 30s
            </span>
          </div>
          {liveStatuses.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No students are available to view yet.
              {currentUser.role === 'parent'
                ? ' Ask the administrator to link a student account to your profile.'
                : ' Create a student account under Users first.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {liveStatuses.map((ls) => {
                const selected = ls.studentId === selectedStudentId;
                const serverDelta =
                  ls.status === 'studying' && data
                    ? Math.max(0, Math.floor((tickNowMs - new Date(data.serverNow).getTime()) / 1000))
                    : 0;
                const liveSec = Math.min(MAX_SESSION_SECONDS, ls.elapsedSeconds + serverDelta);

                return (
                  <button
                    key={ls.studentId}
                    type="button"
                    onClick={() => handleSelectStudent(ls.studentId)}
                    className={`flex flex-col rounded-2xl border p-4 text-left transition-colors ${
                      selected
                        ? 'border-[#0F2942] bg-slate-50 dark:border-blue-500 dark:bg-slate-800/70'
                        : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {ls.displayName}
                        </p>
                        <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          @{ls.username}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-xs font-semibold ${
                          ls.status === 'studying'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : ls.status === 'paused'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {ls.status === 'studying'
                          ? 'Studying now'
                          : ls.status === 'paused'
                            ? 'Paused'
                            : 'Idle'}
                      </span>
                    </div>
                    {ls.status !== 'idle' && ls.courseCode ? (
                      <p className="mt-2 font-mono text-xs text-slate-700 tabular-nums dark:text-slate-300">
                        {ls.courseCode} · {formatDurationHms(liveSec)}
                        {ls.pauseReason === 'checkin_timeout' ? ' (no check-in)' : ''}
                      </p>
                    ) : (
                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                        Not studying right now
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {loading && !data ? (
        <div className="space-y-4" aria-busy="true">
          <div className="h-44 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
            ))}
          </div>
        </div>
      ) : data ? (
        <>
          {/* Student Interactive Timer Card */}
          {isStudent && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              {data.lastNotice && (
                <div
                  role="status"
                  className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{data.lastNotice.message}</span>
                </div>
              )}

              {/* "Still studying?" anti-cheat prompt */}
              {activeSession?.checkinPending && (
                <div
                  role="alertdialog"
                  aria-label="Still studying check-in"
                  className="mb-5 flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-amber-700 dark:bg-amber-950/60"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                        Still studying?
                      </p>
                      <p className="text-xs text-amber-900 dark:text-amber-200">
                        Confirm within{' '}
                        <span className="font-mono font-semibold tabular-nums">
                          {liveCheckinRemainingSec !== null
                            ? formatDurationHms(liveCheckinRemainingSec).slice(3)
                            : '05:00'}
                        </span>{' '}
                        or the timer pauses and counts only up to the 45-minute prompt.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleTimerAction('checkin')}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-amber-700 px-4 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-60 dark:bg-amber-400 dark:text-slate-950"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Yes, still studying
                  </button>
                </div>
              )}

              <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <Clock className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {activeSession
                        ? activeSession.status === 'running'
                          ? `Studying · ${activeSession.courseCode}`
                          : `Paused · ${activeSession.courseCode}`
                        : 'Ready to focus'}
                    </span>
                  </div>
                  <p className="font-mono text-5xl font-bold tracking-tight text-[#0F2942] tabular-nums sm:text-6xl dark:text-blue-400">
                    {formatDurationHms(liveElapsedSeconds)}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {activeSession ? (
                      <>
                        {activeSession.courseName} · Started {formatTimestamp(activeSession.startedAt)} · Auto-stops at 3h
                      </>
                    ) : (
                      'Check-in every 45 min (5 min window) · Auto-stops at 3h · No manual entry.'
                    )}
                  </p>
                </div>

                {/* Controls */}
                <div className="flex flex-col gap-3 sm:min-w-[300px]">
                  {!activeSession ? (
                    <>
                      <div className="flex items-end gap-2">
                        <div className="min-w-0 flex-1">
                          <label
                            htmlFor="focus-course-select"
                            className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                          >
                            Course
                          </label>
                          <select
                            id="focus-course-select"
                            value={selectedCourseKey}
                            onChange={(e) => setSelectedCourseKey(e.target.value)}
                            className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          >
                            {data.courses.length === 0 && (
                              <option value="">No courses yet — add one</option>
                            )}
                            {resultCourses.length > 0 && (
                              <optgroup label="From results">
                                {resultCourses.map((c) => (
                                  <option key={c.courseCode} value={c.courseCode}>
                                    {c.courseCode} — {c.courseName}
                                    {c.grade ? ` (${c.grade})` : ''}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {customCourses.length > 0 && (
                              <optgroup label="Added courses (current semester)">
                                {customCourses.map((c) => (
                                  <option key={c.courseCode} value={c.courseCode}>
                                    {c.courseCode} — {c.courseName}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowAddCourse((v) => !v)}
                          aria-label="Add course"
                          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={actionBusy || !selectedCourse}
                        onClick={() => void handleStart()}
                        className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                      >
                        <Play className="h-4 w-4" aria-hidden="true" />
                        Start focus timer
                      </button>
                    </>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {activeSession.status === 'running' ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleTimerAction('pause')}
                          className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
                        >
                          <Pause className="h-4 w-4" aria-hidden="true" />
                          Pause
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleTimerAction('resume')}
                          className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                        >
                          <Play className="h-4 w-4" aria-hidden="true" />
                          Resume
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleTimerAction('stop')}
                        className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-60 dark:bg-red-600 dark:hover:bg-red-500"
                      >
                        <Square className="h-4 w-4" aria-hidden="true" />
                        Stop &amp; save
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Inline Add Course Form (current semester) */}
              {!activeSession && showAddCourse && (
                <form
                  onSubmit={(e) => void handleAddCourse(e)}
                  className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="sm:col-span-3">
                    <label
                      htmlFor="fc-code"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Course code
                    </label>
                    <input
                      id="fc-code"
                      type="text"
                      required
                      maxLength={32}
                      value={newCode}
                      onChange={(e) => setNewCode(e.target.value)}
                      placeholder="e.g. CSC301"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm uppercase text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label
                      htmlFor="fc-name"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Course name
                    </label>
                    <input
                      id="fc-name"
                      type="text"
                      required
                      maxLength={160}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="e.g. Operating Systems"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="fc-cr"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Credits
                    </label>
                    <input
                      id="fc-cr"
                      type="number"
                      min="0"
                      max="50"
                      step="0.5"
                      value={newCredits}
                      onChange={(e) => setNewCredits(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="flex items-end sm:col-span-2">
                    <button
                      type="submit"
                      disabled={addingCourse}
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[#0F2942] px-3 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                    >
                      {addingCourse ? 'Adding...' : 'Add'}
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}

          {/* Period Summary Cards (Today / Week / Month) */}
          <section
            aria-label="Study time totals"
            className="grid grid-cols-1 gap-4 sm:grid-cols-3"
          >
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Today ({data.report.dayLabel})
              </p>
              <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                {formatDurationShort(displayTodaySec)}
              </p>
              <div className="mt-3 space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-[#0F2942] transition-all dark:bg-blue-400"
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
                <p className="flex justify-between font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                  <span>{dailyPct}% of daily target</span>
                  <span>Goal: {formatDurationShort(dailyTargetSec)}</span>
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                This week (Mon–Sun)
              </p>
              <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                {formatDurationShort(displayWeekSec)}
              </p>
              <div className="mt-3 space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-emerald-600 transition-all dark:bg-emerald-400"
                    style={{ width: `${weeklyPct}%` }}
                  />
                </div>
                <p className="flex justify-between font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                  <span>{weeklyPct}% of weekly target</span>
                  <span>Goal: {formatDurationShort(weeklyTargetSec)}</span>
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                This month ({data.report.monthLabel})
              </p>
              <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                {formatDurationShort(displayMonthSec)}
              </p>
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                {data.report.courses.length} course{data.report.courses.length === 1 ? '' : 's'} studied
                {data.deletedSessionCount > 0
                  ? ` · ${data.deletedSessionCount} deleted (logged)`
                  : ''}
              </p>
            </div>
          </section>

          {/* Student Target Editor */}
          {isStudent && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Target className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Study Targets
                  </h2>
                </div>
                {!editingGoals && (
                  <button
                    type="button"
                    onClick={() => setEditingGoals(true)}
                    className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Edit targets
                  </button>
                )}
              </div>
              {editingGoals ? (
                <form
                  onSubmit={(e) => void handleSaveGoals(e)}
                  className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
                >
                  <div>
                    <label
                      htmlFor="fg-daily"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Daily target
                    </label>
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        id="fg-daily"
                        type="number"
                        min={dailyGoalUnit === 'hours' ? 0.16 : 10}
                        max={dailyGoalUnit === 'hours' ? 12 : 720}
                        step={dailyGoalUnit === 'hours' ? 'any' : 1}
                        required
                        value={dailyGoalInput}
                        onChange={(e) => setDailyGoalInput(e.target.value)}
                        className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                      <select
                        aria-label="Daily target unit"
                        value={dailyGoalUnit}
                        onChange={(e) =>
                          handleGoalUnitChange('daily', e.target.value as GoalTimeUnit)
                        }
                        className="min-h-[44px] shrink-0 rounded-xl border border-slate-300 bg-white px-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      >
                        <option value="hours">Hours</option>
                        <option value="minutes">Minutes</option>
                      </select>
                    </div>
                    {Number.isFinite(dailyPreviewMin) && dailyPreviewMin > 0 && (
                      <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        {dailyGoalUnit === 'hours'
                          ? `= ${formatDurationShort(dailyPreviewMin * 60)} (${dailyPreviewMin} min)`
                          : `= ${formatDurationShort(dailyPreviewMin * 60)}`}
                      </p>
                    )}
                  </div>
                  <div>
                    <label
                      htmlFor="fg-weekly"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Weekly target
                    </label>
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        id="fg-weekly"
                        type="number"
                        min={weeklyGoalUnit === 'hours' ? 0.5 : 30}
                        max={weeklyGoalUnit === 'hours' ? 84 : 5040}
                        step={weeklyGoalUnit === 'hours' ? 'any' : 1}
                        required
                        value={weeklyGoalInput}
                        onChange={(e) => setWeeklyGoalInput(e.target.value)}
                        className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                      <select
                        aria-label="Weekly target unit"
                        value={weeklyGoalUnit}
                        onChange={(e) =>
                          handleGoalUnitChange('weekly', e.target.value as GoalTimeUnit)
                        }
                        className="min-h-[44px] shrink-0 rounded-xl border border-slate-300 bg-white px-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      >
                        <option value="hours">Hours</option>
                        <option value="minutes">Minutes</option>
                      </select>
                    </div>
                    {Number.isFinite(weeklyPreviewMin) && weeklyPreviewMin > 0 && (
                      <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        {weeklyGoalUnit === 'hours'
                          ? `= ${formatDurationShort(weeklyPreviewMin * 60)} (${weeklyPreviewMin} min)`
                          : `= ${formatDurationShort(weeklyPreviewMin * 60)}`}
                      </p>
                    )}
                  </div>
                  <div className="flex items-start gap-2 sm:pt-[22px]">
                    <button
                      type="submit"
                      disabled={savingGoals}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                    >
                      <Save className="h-4 w-4" aria-hidden="true" />
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingGoals(false);
                        resetGoalInputsFromData(
                          data.goals.dailyTargetMinutes,
                          data.goals.weeklyTargetMinutes,
                        );
                      }}
                      className="min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-300"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                  Daily goal: {formatDurationShort(dailyTargetSec)} · Weekly goal:{' '}
                  {formatDurationShort(weeklyTargetSec)} (used to suggest weekly hours per course).
                </p>
              )}
            </section>
          )}

          {/* Hours per Course + Suggested Weekly Hours */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Hours per Course */}
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Hours per Course
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Week: {data.report.weekLabel} · Month: {data.report.monthLabel} · {data.timezone}
                </p>
              </div>
              {data.report.courses.length === 0 ? (
                <p className="p-5 text-sm text-slate-500 dark:text-slate-400">
                  No study sessions recorded yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-100 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                        <th className="px-5 py-3">Course</th>
                        <th className="px-3 py-3 text-right">Today</th>
                        <th className="px-3 py-3 text-right">Week</th>
                        <th className="px-5 py-3 text-right">Month</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {data.report.courses.map((c) => (
                        <tr key={c.courseCode}>
                          <td className="px-5 py-3">
                            <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {c.courseCode}
                            </p>
                            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                              {c.courseName}
                            </p>
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                            {formatDurationShort(c.todaySeconds)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {formatDurationShort(c.weekSeconds)}
                          </td>
                          <td className="px-5 py-3 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                            {formatDurationShort(c.monthSeconds)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Suggested Weekly Hours per Course */}
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Suggested Weekly Hours
                  </h2>
                  <span className="font-mono text-xs font-medium text-slate-600 tabular-nums dark:text-slate-300">
                    Suggested: {data.suggestionSummary.totalSuggestedHours}h. Your target:{' '}
                    {data.suggestionSummary.targetWeeklyHours}h
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Credits × grade factor (F=1.0, D/D+=0.75, C/C+=0.5, B &amp; above=0.25, ungraded=0.5) · Cap:{' '}
                  {data.suggestionSummary.maxWeeklyHours}h/wk.
                </p>

                {data.suggestionSummary.belowTarget && (
                  <div
                    role="alert"
                    className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Your weekly target ({data.suggestionSummary.targetWeeklyHours}h) is{' '}
                      {Math.round(
                        (data.suggestionSummary.totalSuggestedHours -
                          data.suggestionSummary.targetWeeklyHours) *
                          100,
                      ) / 100}
                      h lower than the suggested {data.suggestionSummary.totalSuggestedHours}h.
                    </span>
                  </div>
                )}

                {data.suggestionSummary.wasCapped && (
                  <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                    Raw total was {data.suggestionSummary.rawTotalHours}h — capped at{' '}
                    {data.suggestionSummary.maxWeeklyHours}h/wk (strong courses trimmed first, failed
                    last).
                  </p>
                )}
              </div>

              {data.suggestions.length === 0 ? (
                <p className="p-5 text-sm text-slate-500 dark:text-slate-400">
                  Add a course or verify results to see suggested weekly study hours.
                </p>
              ) : (
                <div className="max-h-96 overflow-y-auto">
                  {(() => {
                    const includedList = data.suggestions.filter((s) => !s.excluded);
                    const excludedList = data.suggestions.filter((s) => s.excluded);
                    return (
                      <>
                        {includedList.length === 0 ? (
                          <p className="p-5 text-sm text-slate-500 dark:text-slate-400">
                            All courses are currently excluded from suggestions.
                          </p>
                        ) : (
                          <div className="divide-y divide-slate-100 dark:divide-slate-800">
                            {includedList.map((s) => (
                              <div key={s.courseCode} className="px-5 py-3.5">
                                <div className="flex items-baseline justify-between gap-2">
                                  <p className="min-w-0 truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    <span className="font-mono">{s.courseCode}</span> · {s.courseName}
                                  </p>
                                  <span
                                    className={`shrink-0 font-mono text-sm font-bold tabular-nums ${
                                      s.isWeak
                                        ? 'text-amber-700 dark:text-amber-400'
                                        : 'text-[#0F2942] dark:text-blue-400'
                                    }`}
                                  >
                                    {s.suggestedHours}h / wk
                                  </span>
                                </div>
                                <p className="mt-0.5 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                                  {s.reason}
                                </p>
                                <div className="mt-1.5 flex items-center justify-between gap-2">
                                  <p className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                                    Logged this week: {s.currentWeekHours.toFixed(1)}h
                                  </p>
                                  {isStudent && (
                                    <button
                                      type="button"
                                      disabled={togglingExcludeCode === s.courseCode}
                                      onClick={() =>
                                        void handleToggleExcludeCourse(s.courseCode, true)
                                      }
                                      className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                                    >
                                      {togglingExcludeCode === s.courseCode
                                        ? 'Saving...'
                                        : 'Exclude'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {excludedList.length > 0 && (
                          <div className="border-t border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40">
                            <p className="px-5 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              Excluded courses ({excludedList.length})
                            </p>
                            <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                              {excludedList.map((s) => (
                                <div
                                  key={s.courseCode}
                                  className="flex items-center justify-between gap-3 px-5 py-2.5"
                                >
                                  <p className="min-w-0 truncate text-xs text-slate-500 line-through dark:text-slate-400">
                                    <span className="font-mono">{s.courseCode}</span> · {s.courseName}
                                  </p>
                                  {isStudent ? (
                                    <button
                                      type="button"
                                      disabled={togglingExcludeCode === s.courseCode}
                                      onClick={() =>
                                        void handleToggleExcludeCourse(s.courseCode, false)
                                      }
                                      className="shrink-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                                    >
                                      {togglingExcludeCode === s.courseCode
                                        ? 'Saving...'
                                        : 'Include'}
                                    </button>
                                  ) : (
                                    <span className="shrink-0 text-[11px] text-slate-400">
                                      Excluded
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </section>
          </div>

          {/* Recent Sessions History */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Recent Sessions ({data.recentSessions.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Deleting a session removes it from totals and records an entry in the audit log.
              </p>
            </div>
            {data.recentSessions.length === 0 ? (
              <p className="p-5 text-sm text-slate-500 dark:text-slate-400">
                No focus sessions logged yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.recentSessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        <span className="font-mono">{s.courseCode}</span> · {s.courseName}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {formatTimestamp(s.startedAt)} ·{' '}
                        <span className="capitalize">{s.status}</span>
                        {s.endReason === 'auto_3h' ? ' (auto-stopped at 3h)' : ''}
                        {s.pauseReason === 'checkin_timeout' ? ' (auto-paused: no check-in)' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                        {formatDurationShort(s.liveElapsedSeconds)}
                      </span>
                      {isStudent && (
                        confirmDeleteId === s.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={deletingId === s.id}
                              onClick={() => void handleDeleteSession(s.id)}
                              className="min-h-[36px] rounded-lg bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                            >
                              {deletingId === s.id ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs text-slate-700 dark:border-slate-700 dark:text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(s.id)}
                            aria-label={`Delete ${s.courseCode} session`}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700 dark:text-slate-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
