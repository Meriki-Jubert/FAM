import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  PlannerDayPlanDTO,
  PlannerPlanItemDTO,
  PlannerSettingsDTO,
} from '../types';
import { apiRequest } from './api';
import { getMobileToken, getServerUrl, isNativeAndroid } from './platform';

export type NotificationTargetTab =
  | 'home'
  | 'academics'
  | 'results'
  | 'gpa'
  | 'focus'
  | 'league'
  | 'planner'
  | 'wrapped'
  | 'tools'
  | 'ai-providers'
  | 'audit'
  | 'backups'
  | 'releases'
  | 'account';

export interface AppNotificationPreferences {
  studyAlarmsEnabled: boolean;
  resultsEnabled: boolean;
  parentActivityEnabled: boolean;
  achievementsEnabled: boolean;
  deadlinesEnabled: boolean;
  systemEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  alarmSoundMode: 'notification' | 'alarm';
  dailyStudySummaryEnabled: boolean;
  instantModeEnabled: boolean;
  autoReturnTimeEnabled: boolean;
  updatedAt: string | null;
}

export interface AppNotificationFeedItem {
  id: string;
  source: 'app' | 'legacy';
  eventType: string;
  channel: 'study_alarms' | 'results' | 'parent_activity' | 'achievements' | 'deadlines' | 'system';
  groupKey: string | null;
  title: string;
  message: string;
  lockScreenTitle: string;
  lockScreenMessage: string;
  targetTab: NotificationTargetTab;
  relatedStudentId: string | null;
  relatedResultId: string | null;
  isRead: boolean;
  deliveredAt: string | null;
  createdAt: string;
}

export interface NativeNotificationStatus {
  sdkInt: number;
  notificationsGranted: boolean;
  permissionState: 'granted' | 'denied';
  exactAlarmsAllowed: boolean;
  ignoringBatteryOptimizations: boolean;
  lastSyncAt: string;
  instantModeEnabled: boolean;
}

export interface NativeNavigationPayload {
  type?: 'tap' | 'action';
  action?: 'start_timer' | 'skip_block' | 'timer_pause' | 'timer_resume' | 'timer_stop';
  targetTab?: string;
  studentId?: string;
  resultId?: string;
  itemId?: string;
  courseCode?: string;
  courseName?: string;
}

export interface ScheduledStudyAlarm {
  alarmId: string;
  kind: 'heads_up' | 'start';
  itemId: string;
  courseCode: string;
  courseName: string;
  title: string;
  message: string;
  triggerAtMs: number;
  targetTab: 'planner' | 'focus';
}

interface FamsNotificationsNativePlugin {
  configureAuth(options: { serverUrl: string; mobileToken: string; userId: string; userRole?: string }): Promise<void>;
  clearAll(): Promise<void>;
  getStatus(): Promise<NativeNotificationStatus>;
  requestPermissions(): Promise<{ granted: boolean }>;
  openNotificationSettings(): Promise<void>;
  openExactAlarmSettings(): Promise<void>;
  openBatterySettings(): Promise<void>;
  setPreferences(options: { preferences: Partial<AppNotificationPreferences> }): Promise<void>;
  setRoutineSettings(options: { settings: Pick<PlannerSettingsDTO, 'usualLeaveTime' | 'usualReturnTime' | 'bedtime' | 'weekdaySchoolHours'> }): Promise<void>;
  scheduleStudyAlarms(options: { alarms: ScheduledStudyAlarm[] }): Promise<{ scheduledCount?: number }>;
  updateTimerNotification(options: {
    sessionId: string;
    courseCode: string;
    courseName: string;
    status: 'running' | 'paused';
    elapsedSeconds: number;
    breakEndsAtMs?: number;
  }): Promise<void>;
  stopTimerNotification(): Promise<void>;
  syncNow(): Promise<void>;
  setInstantMode(options: { enabled: boolean }): Promise<void>;
  sendTestNotification(options: { title: string; message: string }): Promise<void>;
  consumePendingNavigation(): Promise<NativeNavigationPayload>;
  addListener(
    eventName: 'notificationTap',
    listener: (payload: NativeNavigationPayload) => void,
  ): Promise<PluginListenerHandle>;
}

const FamsNotifications = registerPlugin<FamsNotificationsNativePlugin>('FamsNotifications');

const DOUALA_UTC_OFFSET_MS = 60 * 60 * 1000; // Africa/Douala is UTC+1 year-round (no DST)
const HEADS_UP_MINUTES = 10;

function parseHhmmToMinutes(value: string | null | undefined): number {
  if (!value) return -1;
  const m = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
  return h * 60 + min;
}

/**
 * Converts a YYYY-MM-DD + HH:MM local timestamp in Africa/Douala to UTC epoch ms.
 */
export function doualaLocalToUtcMs(dateKey: string, hhmm: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  const mins = parseHhmmToMinutes(hhmm);
  if (!d || mins < 0) return Number.NaN;
  const y = Number(d[1]);
  const m = Number(d[2]);
  const day = Number(d[3]);
  const h = Math.floor(mins / 60);
  const min = mins % 60;
  return Date.UTC(y, m - 1, day, h, min, 0, 0) - DOUALA_UTC_OFFSET_MS;
}

function getDoualaWeekdayForDateKey(dateKey: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!d) return 1;
  return new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]))).getUTCDay();
}

function isDuringSchoolHours(
  item: PlannerPlanItemDTO,
  day: PlannerDayPlanDTO,
  settings: PlannerSettingsDTO | null,
): boolean {
  if (!day.isSchoolDay || !settings) return false;
  const startMin = parseHhmmToMinutes(item.startTime);
  const endMin = parseHhmmToMinutes(item.endTime);
  if (startMin < 0 || endMin < 0) return false;

  const weekdayKey = String(getDoualaWeekdayForDateKey(day.planDate));
  const dayRule = settings.weekdaySchoolHours?.[weekdayKey];
  let schoolStart = parseHhmmToMinutes(settings.usualLeaveTime);
  let schoolEnd = parseHhmmToMinutes(settings.usualReturnTime);
  if (dayRule) {
    if (dayRule.enabled === false) return false;
    const ruleStart = parseHhmmToMinutes(dayRule.startTime);
    const ruleEnd = parseHhmmToMinutes(dayRule.endTime);
    if (ruleStart >= 0 && ruleEnd > ruleStart) {
      schoolStart = ruleStart;
      schoolEnd = ruleEnd;
    }
  }
  if (schoolStart < 0 || schoolEnd <= schoolStart) return false;
  // Block overlaps school window if start < schoolEnd && end > schoolStart
  return startMin < schoolEnd && endMin > schoolStart;
}

function isAfterBedtime(item: PlannerPlanItemDTO, settings: PlannerSettingsDTO | null): boolean {
  const startMin = parseHhmmToMinutes(item.startTime);
  if (startMin < 0) return false;
  const bedtimeMin = parseHhmmToMinutes(settings?.bedtime ?? '22:00');
  const wakeMin = parseHhmmToMinutes(settings?.wakeTime ?? '06:30');
  if (bedtimeMin < 0) return false;
  if (wakeMin >= 0 && wakeMin < bedtimeMin) {
    // Disallow late night (>= bedtime) or pre-wake (< wakeMin)
    return startMin >= bedtimeMin || startMin < wakeMin;
  }
  return startMin >= bedtimeMin;
}

/**
 * Pure scheduler builder for today's and tomorrow's planner blocks.
 * - Includes only pending (planned) and accepted study blocks.
 * - Excludes dismissed/postponed/completed items, school hours, and after bedtime.
 * - Schedules a 10-min heads-up + start alarm for every valid future block.
 */
export function buildStudyAlarmSchedule(
  days: PlannerDayPlanDTO[],
  settings: PlannerSettingsDTO | null,
  nowMs: number = Date.now(),
): ScheduledStudyAlarm[] {
  const alarms: ScheduledStudyAlarm[] = [];
  for (const day of days) {
    for (const item of day.items) {
      if (item.itemType !== 'study') continue;
      if (item.status !== 'pending' && item.status !== 'accepted') continue;
      if (isDuringSchoolHours(item, day, settings)) continue;
      if (isAfterBedtime(item, settings)) continue;

      const startMs = doualaLocalToUtcMs(day.planDate, item.startTime);
      if (!Number.isFinite(startMs)) continue;

      const label = item.courseCode ? `${item.courseCode} · ${item.title}` : item.title;
      const headsUpMs = startMs - HEADS_UP_MINUTES * 60 * 1000;
      if (headsUpMs > nowMs + 5_000) {
        alarms.push({
          alarmId: `heads_up:${item.id}:${day.planDate}:${item.startTime}`,
          kind: 'heads_up',
          itemId: item.id,
          courseCode: item.courseCode ?? '',
          courseName: item.courseName ?? item.title,
          title: `Starting in 10 min · ${item.courseCode || 'Study'}`,
          message: `${label} starts at ${item.startTime}.`,
          triggerAtMs: headsUpMs,
          targetTab: 'planner',
        });
      }

      if (startMs > nowMs + 5_000) {
        alarms.push({
          alarmId: `start:${item.id}:${day.planDate}:${item.startTime}`,
          kind: 'start',
          itemId: item.id,
          courseCode: item.courseCode ?? '',
          courseName: item.courseName ?? item.title,
          title: `Time to study · ${item.courseCode || 'Study block'}`,
          message: `${label} (${item.durationMinutes} min). Ready to begin?`,
          triggerAtMs: startMs,
          targetTab: 'focus',
        });
      }
    }
  }
  return alarms.sort((a, b) => a.triggerAtMs - b.triggerAtMs);
}

// ---------------------------------------------------------------------------
// Native Bridge Helpers (all safe no-ops on the web app)
// ---------------------------------------------------------------------------

export async function configureNativeNotificationsAuth(userId: string, userRole?: string): Promise<void> {
  if (!isNativeAndroid()) return;
  const serverUrl = getServerUrl();
  const mobileToken = getMobileToken();
  if (!serverUrl || !mobileToken || !userId) return;
  try {
    await FamsNotifications.configureAuth({ serverUrl, mobileToken, userId, userRole });
  } catch {
    // Non-fatal
  }
}

export async function clearAllNativeNotifications(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await FamsNotifications.clearAll();
  } catch {
    // Non-fatal
  }
}

export async function getNativeNotificationStatus(): Promise<NativeNotificationStatus | null> {
  if (!isNativeAndroid()) return null;
  try {
    return await FamsNotifications.getStatus();
  } catch {
    return null;
  }
}

export async function requestNativeNotificationPermissions(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await FamsNotifications.requestPermissions();
    return Boolean(res.granted);
  } catch {
    return false;
  }
}

export async function openNativeNotificationSettings(): Promise<void> {
  if (!isNativeAndroid()) return;
  await FamsNotifications.openNotificationSettings().catch(() => undefined);
}

export async function openNativeExactAlarmSettings(): Promise<void> {
  if (!isNativeAndroid()) return;
  await FamsNotifications.openExactAlarmSettings().catch(() => undefined);
}

export async function openNativeBatterySettings(): Promise<void> {
  if (!isNativeAndroid()) return;
  await FamsNotifications.openBatterySettings().catch(() => undefined);
}

export async function pushNativeNotificationPreferences(
  preferences: Partial<AppNotificationPreferences>,
): Promise<void> {
  if (!isNativeAndroid()) return;
  await FamsNotifications.setPreferences({ preferences }).catch(() => undefined);
  if (typeof preferences.instantModeEnabled === 'boolean') {
    await FamsNotifications.setInstantMode({ enabled: preferences.instantModeEnabled }).catch(() => undefined);
  }
}

export async function syncNativeRoutineSettings(
  settings: PlannerSettingsDTO | null,
): Promise<void> {
  if (!isNativeAndroid() || !settings) return;
  try {
    await FamsNotifications.setRoutineSettings({
      settings: {
        usualLeaveTime: settings.usualLeaveTime,
        usualReturnTime: settings.usualReturnTime,
        bedtime: settings.bedtime,
        weekdaySchoolHours: settings.weekdaySchoolHours,
      },
    });
  } catch {
    // Non-fatal
  }
}

export async function syncNativeStudyAlarms(
  days: PlannerDayPlanDTO[],
  settings: PlannerSettingsDTO | null,
): Promise<void> {
  if (!isNativeAndroid()) return;
  await syncNativeRoutineSettings(settings);
  const alarms = buildStudyAlarmSchedule(days, settings, Date.now());
  try {
    await FamsNotifications.scheduleStudyAlarms({ alarms });
  } catch {
    // Non-fatal
  }
}

export async function syncNativeStudyAlarmsFromServer(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    const res = await apiRequest<{
      days: PlannerDayPlanDTO[];
      settings: PlannerSettingsDTO | null;
    }>('/api/app/notifications/study-schedule');
    await syncNativeStudyAlarms(res.days ?? [], res.settings ?? null);
  } catch {
    // Offline or unreachable — keep existing scheduled alarms intact
  }
}

export async function syncNativeTimerNotification(input: {
  sessionId: string;
  courseCode: string;
  courseName: string;
  status: 'running' | 'paused';
  elapsedSeconds: number;
  breakEndsAtMs?: number;
} | null): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    if (!input) {
      await FamsNotifications.stopTimerNotification();
    } else {
      await FamsNotifications.updateTimerNotification(input);
    }
  } catch {
    // Non-fatal
  }
}

export async function triggerNativeNotificationSync(): Promise<void> {
  if (!isNativeAndroid()) return;
  await FamsNotifications.syncNow().catch(() => undefined);
}

export async function sendNativeTestNotification(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await apiRequest('/api/app/notifications/test', { method: 'POST' }).catch(() => undefined);
    await FamsNotifications.sendTestNotification({
      title: 'FAMS notifications are working',
      message: 'Local Android alerts and channels are set up on this phone.',
    });
  } catch {
    // Non-fatal
  }
}

export async function consumePendingNativeNavigation(): Promise<NativeNavigationPayload | null> {
  if (!isNativeAndroid()) return null;
  try {
    const payload = await FamsNotifications.consumePendingNavigation();
    if (!payload || (!payload.targetTab && !payload.action)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function listenToNativeNotificationTaps(
  onTap: (payload: NativeNavigationPayload) => void,
): Promise<(() => void) | null> {
  if (!isNativeAndroid()) return null;
  try {
    const handle = await FamsNotifications.addListener('notificationTap', onTap);
    return () => {
      void handle.remove();
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// API Helpers (Android settings & overflow inbox)
// ---------------------------------------------------------------------------

export async function fetchAppNotificationPreferences(): Promise<AppNotificationPreferences> {
  const res = await apiRequest<{ preferences: AppNotificationPreferences }>(
    '/api/app/notifications/preferences',
  );
  return res.preferences;
}

export async function saveAppNotificationPreferences(
  patch: Partial<Omit<AppNotificationPreferences, 'updatedAt'>>,
): Promise<AppNotificationPreferences> {
  const res = await apiRequest<{ preferences: AppNotificationPreferences }>(
    '/api/app/notifications/preferences',
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    },
  );
  await pushNativeNotificationPreferences(res.preferences);
  return res.preferences;
}

export async function fetchAppNotificationFeed(): Promise<{
  lastSyncAt: string | null;
  deliveredCountToday: number;
  dailyLimit: number;
  unreadCount: number;
  items: AppNotificationFeedItem[];
}> {
  return apiRequest('/api/app/notifications/feed?limit=50');
}

export async function markAppNotificationsRead(input: {
  readIds?: string[];
  markAllRead?: boolean;
}): Promise<void> {
  await apiRequest('/api/app/notifications/ack', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// Local storage helper to hand off selected child studentId from notification tap to panels
const PENDING_CHILD_KEY = 'fams.notif.pending_student_id';

export function setPendingNotificationStudentId(studentId: string | null): void {
  try {
    if (studentId) {
      sessionStorage.setItem(PENDING_CHILD_KEY, studentId);
    } else {
      sessionStorage.removeItem(PENDING_CHILD_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function consumePendingNotificationStudentId(): string | null {
  try {
    const val = sessionStorage.getItem(PENDING_CHILD_KEY);
    if (val) sessionStorage.removeItem(PENDING_CHILD_KEY);
    return val;
  } catch {
    return null;
  }
}
