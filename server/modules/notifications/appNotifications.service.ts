import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { getDoualaWeekBounds } from '../focus/doualaTime.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import { emitLiveEventToUsers } from '../realtime/liveEvents.js';
import { listParentsForStudent } from '../users/users.service.js';
import {
  DEFAULT_APP_NOTIFICATION_PREFERENCES,
  MAX_NON_ALARM_PER_DAY,
  buildAdminAiProvidersFailing,
  buildAdminBackupFailed,
  buildAdminBackupMissing2Days,
  buildAdminRepeatedFailedLogins,
  buildAdminStorageLow,
  buildAdminToolPendingApproval,
  buildAppCommentNotification,
  buildAppGpaChangeForParent,
  buildAppNewResultForParent,
  buildAppVerifiedResultForParent,
  buildAppVersionAvailable,
  buildBadgeEarnedForStudent,
  buildCaReminderForStudent,
  buildCourseFailedForParent,
  buildDailyStudySummaryForParent,
  buildDeadlineReminderForStudent,
  buildFamilyGoalReached,
  buildGentleNoStudy3DaysForParent,
  buildNoCoursesNewSemesterForStudent,
  buildPlannerReadyMorningForStudent,
  buildResitOrCarryOverUpcoming,
  buildResitPassedForParent,
  buildResultEditedAfterVerifyForParent,
  buildResultUnverified2dForStudent,
  buildStreakAtRiskForStudent,
  buildStreakMilestoneForStudent,
  buildStudyFinishedForParent,
  buildStudyStartedForParent,
  buildTestNotification,
  buildWeeklyChampionForStudent,
  buildWeeklySummaryForParent,
  buildWeeklyTargetNearlyReached,
  buildWrappedUnlockedForStudent,
  getDoualaClockParts,
  isEventAllowedForRecipient,
  normalizeHhmm,
  planNotificationDeliveryBatch,
  redactMarksAndGpa,
  type AppNotificationChannel,
  type AppNotificationDraft,
  type AppNotificationPreferencesDTO,
  type AppNotificationRole,
  type AppNotificationTargetTab,
  type DeliveryPlanResult,
  type FeedNotificationItem,
} from './appNotificationRules.js';

// ---------------------------------------------------------------------------
// Optional Instant Mode: strictly per-user in-memory SSE listener registry
// ---------------------------------------------------------------------------

type StreamListener = () => void;
const streamListenersByUser = new Map<string, Set<StreamListener>>();

export function subscribeUserNotificationStream(userId: string, listener: StreamListener): () => void {
  let set = streamListenersByUser.get(userId);
  if (!set) {
    set = new Set();
    streamListenersByUser.set(userId, set);
  }
  set.add(listener);
  return () => {
    const current = streamListenersByUser.get(userId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      streamListenersByUser.delete(userId);
    }
  };
}

export function emitUserNotificationHint(userId: string): void {
  const listeners = streamListenersByUser.get(userId);
  if (!listeners) return;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore broken listener
    }
  }
}

// ---------------------------------------------------------------------------
// DB Helpers & Core Persistence
// ---------------------------------------------------------------------------

async function getUserRole(pool: pg.Pool, userId: string): Promise<AppNotificationRole | null> {
  const res = await pool.query<{ role: AppNotificationRole }>(
    'SELECT role FROM users WHERE id = $1 AND is_active = TRUE LIMIT 1',
    [userId],
  );
  return res.rows[0]?.role ?? null;
}

async function listActiveAdminIds(pool: pg.Pool): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE",
  );
  return res.rows.map((r) => r.id);
}

async function listAllActiveUserIds(pool: pg.Pool): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE is_active = TRUE',
  );
  return res.rows.map((r) => r.id);
}

export async function createAppNotificationIfAbsent(
  pool: pg.Pool,
  recipientUserId: string,
  draft: AppNotificationDraft,
  knownRole?: AppNotificationRole,
): Promise<string | null> {
  const role = knownRole ?? (await getUserRole(pool, recipientUserId));
  if (!role || !isEventAllowedForRecipient(draft.eventType, role)) {
    return null;
  }

  const id = crypto.randomUUID();
  const res = await pool.query<{ id: string }>(
    `INSERT INTO app_notification_events (
       id, recipient_user_id, event_type, channel, dedupe_key, group_key,
       title, message, lock_screen_title, lock_screen_message,
       target_tab, related_student_id, related_result_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (recipient_user_id, dedupe_key) DO NOTHING
     RETURNING id`,
    [
      id,
      recipientUserId,
      draft.eventType,
      draft.channel,
      draft.dedupeKey,
      draft.groupKey,
      draft.title.slice(0, 200),
      draft.message.slice(0, 500),
      draft.lockScreenTitle.slice(0, 160),
      draft.lockScreenMessage.slice(0, 240),
      draft.targetTab,
      draft.relatedStudentId,
      draft.relatedResultId,
    ],
  );
  const insertedId = res.rows[0]?.id ?? null;
  if (insertedId) {
    emitUserNotificationHint(recipientUserId);
    emitLiveEventToUsers([recipientUserId], {
      type: 'app_notification:created',
      payload: {
        id: insertedId,
        eventType: draft.eventType,
        channel: draft.channel,
        relatedStudentId: draft.relatedStudentId,
        relatedResultId: draft.relatedResultId,
      },
    });
  }
  return insertedId;
}

async function notifyAppRecipients(
  pool: pg.Pool,
  recipientIds: string[],
  draft: AppNotificationDraft,
  knownRole?: AppNotificationRole,
): Promise<number> {
  const uniqueIds = Array.from(new Set(recipientIds));
  let count = 0;
  for (const uid of uniqueIds) {
    const id = await createAppNotificationIfAbsent(pool, uid, draft, knownRole);
    if (id) count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Preferences CRUD
// ---------------------------------------------------------------------------

interface PrefsRow {
  study_alarms_enabled: boolean;
  results_enabled: boolean;
  parent_activity_enabled: boolean;
  achievements_enabled: boolean;
  deadlines_enabled: boolean;
  system_enabled: boolean;
  quiet_hours_enabled: boolean;
  quiet_start: string;
  quiet_end: string;
  alarm_sound_mode: 'notification' | 'alarm';
  daily_study_summary_enabled: boolean;
  instant_mode_enabled: boolean;
  auto_return_time_enabled: boolean;
  updated_at: Date;
}

function mapPrefs(row: PrefsRow | undefined): AppNotificationPreferencesDTO {
  if (!row) return { ...DEFAULT_APP_NOTIFICATION_PREFERENCES };
  return {
    studyAlarmsEnabled: row.study_alarms_enabled,
    resultsEnabled: row.results_enabled,
    parentActivityEnabled: row.parent_activity_enabled,
    achievementsEnabled: row.achievements_enabled,
    deadlinesEnabled: row.deadlines_enabled,
    systemEnabled: row.system_enabled,
    quietHoursEnabled: row.quiet_hours_enabled,
    quietStart: row.quiet_start.trim(),
    quietEnd: row.quiet_end.trim(),
    alarmSoundMode: row.alarm_sound_mode === 'alarm' ? 'alarm' : 'notification',
    dailyStudySummaryEnabled: row.daily_study_summary_enabled,
    instantModeEnabled: row.instant_mode_enabled,
    autoReturnTimeEnabled: Boolean(row.auto_return_time_enabled),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function getAppNotificationPreferences(
  pool: pg.Pool,
  userId: string,
): Promise<AppNotificationPreferencesDTO> {
  const res = await pool.query<PrefsRow>(
    `SELECT study_alarms_enabled, results_enabled, parent_activity_enabled,
            achievements_enabled, deadlines_enabled, system_enabled,
            quiet_hours_enabled, quiet_start, quiet_end,
            alarm_sound_mode, daily_study_summary_enabled, instant_mode_enabled,
            auto_return_time_enabled, updated_at
     FROM app_notification_preferences
     WHERE user_id = $1
     LIMIT 1`,
    [userId],
  );
  return mapPrefs(res.rows[0]);
}

export async function updateAppNotificationPreferences(
  pool: pg.Pool,
  userId: string,
  patch: Partial<Omit<AppNotificationPreferencesDTO, 'updatedAt'>>,
): Promise<AppNotificationPreferencesDTO> {
  const current = await getAppNotificationPreferences(pool, userId);
  const normalizedStart = patch.quietStart ? normalizeHhmm(patch.quietStart) : null;
  const normalizedEnd = patch.quietEnd ? normalizeHhmm(patch.quietEnd) : null;
  const nextQuietStart = normalizedStart ?? current.quietStart;
  const nextQuietEnd = normalizedEnd ?? current.quietEnd;

  const next = {
    studyAlarmsEnabled: patch.studyAlarmsEnabled ?? current.studyAlarmsEnabled,
    resultsEnabled: patch.resultsEnabled ?? current.resultsEnabled,
    parentActivityEnabled: patch.parentActivityEnabled ?? current.parentActivityEnabled,
    achievementsEnabled: patch.achievementsEnabled ?? current.achievementsEnabled,
    deadlinesEnabled: patch.deadlinesEnabled ?? current.deadlinesEnabled,
    systemEnabled: patch.systemEnabled ?? current.systemEnabled,
    quietHoursEnabled: patch.quietHoursEnabled ?? current.quietHoursEnabled,
    quietStart: nextQuietStart,
    quietEnd: nextQuietEnd,
    alarmSoundMode:
      patch.alarmSoundMode === 'alarm' || patch.alarmSoundMode === 'notification'
        ? patch.alarmSoundMode
        : current.alarmSoundMode,
    dailyStudySummaryEnabled: patch.dailyStudySummaryEnabled ?? current.dailyStudySummaryEnabled,
    instantModeEnabled: patch.instantModeEnabled ?? current.instantModeEnabled,
    autoReturnTimeEnabled: patch.autoReturnTimeEnabled ?? current.autoReturnTimeEnabled,
  };

  const res = await pool.query<PrefsRow>(
    `INSERT INTO app_notification_preferences (
       user_id, study_alarms_enabled, results_enabled, parent_activity_enabled,
       achievements_enabled, deadlines_enabled, system_enabled,
       quiet_hours_enabled, quiet_start, quiet_end,
       alarm_sound_mode, daily_study_summary_enabled, instant_mode_enabled,
       auto_return_time_enabled, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       study_alarms_enabled = EXCLUDED.study_alarms_enabled,
       results_enabled = EXCLUDED.results_enabled,
       parent_activity_enabled = EXCLUDED.parent_activity_enabled,
       achievements_enabled = EXCLUDED.achievements_enabled,
       deadlines_enabled = EXCLUDED.deadlines_enabled,
       system_enabled = EXCLUDED.system_enabled,
       quiet_hours_enabled = EXCLUDED.quiet_hours_enabled,
       quiet_start = EXCLUDED.quiet_start,
       quiet_end = EXCLUDED.quiet_end,
       alarm_sound_mode = EXCLUDED.alarm_sound_mode,
       daily_study_summary_enabled = EXCLUDED.daily_study_summary_enabled,
       instant_mode_enabled = EXCLUDED.instant_mode_enabled,
       auto_return_time_enabled = EXCLUDED.auto_return_time_enabled,
       updated_at = NOW()
     RETURNING study_alarms_enabled, results_enabled, parent_activity_enabled,
               achievements_enabled, deadlines_enabled, system_enabled,
               quiet_hours_enabled, quiet_start, quiet_end,
               alarm_sound_mode, daily_study_summary_enabled, instant_mode_enabled,
               auto_return_time_enabled, updated_at`,
    [
      userId,
      next.studyAlarmsEnabled,
      next.resultsEnabled,
      next.parentActivityEnabled,
      next.achievementsEnabled,
      next.deadlinesEnabled,
      next.systemEnabled,
      next.quietHoursEnabled,
      next.quietStart,
      next.quietEnd,
      next.alarmSoundMode,
      next.dailyStudySummaryEnabled,
      next.instantModeEnabled,
      next.autoReturnTimeEnabled,
    ],
  );
  return mapPrefs(res.rows[0]);
}

// ---------------------------------------------------------------------------
// Feed Query (App-only: combines app_notification_events + safe legacy view)
// ---------------------------------------------------------------------------

interface AppEventRow {
  id: string;
  event_type: string;
  channel: AppNotificationChannel;
  group_key: string | null;
  title: string;
  message: string;
  lock_screen_title: string;
  lock_screen_message: string;
  target_tab: AppNotificationTargetTab;
  related_student_id: string | null;
  related_result_id: string | null;
  is_read: boolean;
  delivered_at: Date | null;
  created_at: Date;
}

interface LegacyRow {
  id: string;
  event_type: string;
  dedupe_key: string;
  title: string;
  message: string;
  target_tab: string | null;
  related_student_id: string | null;
  related_result_id: string | null;
  is_read: boolean;
  created_at: Date;
}

function legacyChannelForType(eventType: string): AppNotificationChannel {
  if (eventType === 'comment_new') return 'parent_activity';
  if (eventType === 'weekly_target_hit' || eventType === 'weekly_target_missed') return 'achievements';
  return 'results';
}

export interface AppNotificationFeedResponse {
  serverNow: string;
  preferences: AppNotificationPreferencesDTO;
  lastSyncAt: string | null;
  deliveredCountToday: number;
  dailyLimit: number;
  items: FeedNotificationItem[];
  deliveryPlan: DeliveryPlanResult;
  unreadCount: number;
}

export async function getAppNotificationFeedForUser(
  pool: pg.Pool,
  userId: string,
  options: { limit?: number; sinceIso?: string | null; markSync?: boolean } = {},
): Promise<AppNotificationFeedResponse> {
  const nowMs = Date.now();
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const clock = getDoualaClockParts(nowMs);
  const prefs = await getAppNotificationPreferences(pool, userId);

  const stateRes = await pool.query<{
    last_sync_at: Date | null;
    daily_date_key: string | null;
    daily_non_alarm_pushed: number;
  }>(
    `SELECT last_sync_at, daily_date_key, daily_non_alarm_pushed
     FROM app_notification_sync_state
     WHERE user_id = $1
     LIMIT 1`,
    [userId],
  );
  const stateRow = stateRes.rows[0];
  const alreadyPushedToday =
    stateRow && stateRow.daily_date_key?.trim() === clock.dateKey
      ? stateRow.daily_non_alarm_pushed
      : 0;

  const sinceDate =
    options.sinceIso && !Number.isNaN(Date.parse(options.sinceIso))
      ? new Date(options.sinceIso)
      : null;

  const appParams: unknown[] = [userId];
  let appSinceClause = '';
  if (sinceDate) {
    appParams.push(sinceDate.toISOString());
    appSinceClause = `AND created_at > $${appParams.length}`;
  }
  appParams.push(limit);

  const appRowsRes = await pool.query<AppEventRow>(
    `SELECT id, event_type, channel, group_key, title, message,
            lock_screen_title, lock_screen_message,
            target_tab, related_student_id, related_result_id,
            is_read, delivered_at, created_at
     FROM app_notification_events
     WHERE recipient_user_id = $1 ${appSinceClause}
     ORDER BY created_at DESC
     LIMIT $${appParams.length}`,
    appParams,
  );

  const appItems: FeedNotificationItem[] = appRowsRes.rows.map((r) => ({
    id: r.id,
    source: 'app',
    eventType: r.event_type,
    channel: r.channel,
    groupKey: r.group_key,
    title: r.title,
    message: r.message,
    lockScreenTitle: r.lock_screen_title,
    lockScreenMessage: r.lock_screen_message,
    targetTab: r.target_tab,
    relatedStudentId: r.related_student_id,
    relatedResultId: r.related_result_id,
    isRead: r.is_read,
    deliveredAt: r.delivered_at ? r.delivered_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  }));

  // Also include unread legacy notifications read-only so Android sees existing 6 types without
  // duplicating items that already exist with matching app: dedupe_key.
  const dedupeRes = await pool.query<{ dedupe_key: string }>(
    `SELECT dedupe_key FROM app_notification_events
     WHERE recipient_user_id = $1
     ORDER BY created_at DESC
     LIMIT 300`,
    [userId],
  );
  const existingKeys = new Set(dedupeRes.rows.map((r) => r.dedupe_key));

  const legacyParams: unknown[] = [userId];
  let legacySinceClause = '';
  if (sinceDate) {
    legacyParams.push(sinceDate.toISOString());
    legacySinceClause = `AND created_at > $${legacyParams.length}`;
  }
  legacyParams.push(Math.min(limit, 30));

  const legacyRes = await pool.query<LegacyRow>(
    `SELECT id, event_type, dedupe_key, title, message,
            target_tab, related_student_id, related_result_id, is_read, created_at
     FROM notifications
     WHERE recipient_user_id = $1 ${legacySinceClause}
     ORDER BY created_at DESC
     LIMIT $${legacyParams.length}`,
    legacyParams,
  );

  const legacyItems: FeedNotificationItem[] = [];
  for (const r of legacyRes.rows) {
    if (existingKeys.has(`app:${r.dedupe_key}`)) continue;
    legacyItems.push({
      id: `legacy:${r.id}`,
      source: 'legacy',
      eventType: r.event_type,
      channel: legacyChannelForType(r.event_type),
      groupKey: r.related_student_id ? `${r.event_type}:${r.related_student_id}` : r.event_type,
      title: r.title,
      message: r.message,
      lockScreenTitle: redactMarksAndGpa(r.title) || 'FAMS update',
      lockScreenMessage: 'Open FAMS to view details securely.',
      targetTab: (r.target_tab as AppNotificationTargetTab) || 'home',
      relatedStudentId: r.related_student_id,
      relatedResultId: r.related_result_id,
      isRead: r.is_read,
      deliveredAt: null,
      createdAt: r.created_at.toISOString(),
    });
  }

  const combined = [...appItems, ...legacyItems]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limit);

  const deliveryPlan = planNotificationDeliveryBatch(combined, {
    nowMs,
    preferences: prefs,
    alreadyPushedToday,
    dailyLimit: MAX_NON_ALARM_PER_DAY,
  });

  if (options.markSync !== false) {
    await pool.query(
      `INSERT INTO app_notification_sync_state (user_id, last_sync_at, daily_date_key, daily_non_alarm_pushed, updated_at)
       VALUES ($1, NOW(), $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         last_sync_at = NOW(),
         daily_date_key = CASE
           WHEN app_notification_sync_state.daily_date_key = EXCLUDED.daily_date_key
             THEN app_notification_sync_state.daily_date_key
           ELSE EXCLUDED.daily_date_key
         END,
         daily_non_alarm_pushed = CASE
           WHEN app_notification_sync_state.daily_date_key = EXCLUDED.daily_date_key
             THEN app_notification_sync_state.daily_non_alarm_pushed
           ELSE 0
         END,
         updated_at = NOW()`,
      [userId, clock.dateKey, alreadyPushedToday],
    );
  }

  const unreadRes = await pool.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
     FROM app_notification_events
     WHERE recipient_user_id = $1 AND is_read = FALSE`,
    [userId],
  );

  return {
    serverNow: new Date(nowMs).toISOString(),
    preferences: prefs,
    lastSyncAt: new Date(nowMs).toISOString(),
    deliveredCountToday: alreadyPushedToday,
    dailyLimit: MAX_NON_ALARM_PER_DAY,
    items: combined,
    deliveryPlan,
    unreadCount: Number(unreadRes.rows[0]?.cnt ?? 0),
  };
}

export async function ackAppNotifications(
  pool: pg.Pool,
  userId: string,
  input: {
    deliveredIds?: string[];
    readIds?: string[];
    markAllRead?: boolean;
    pushedNonAlarmCount?: number;
  },
): Promise<{ updated: number }> {
  const clock = getDoualaClockParts(Date.now());
  let updated = 0;

  const cleanAppIds = (ids: string[] | undefined): string[] =>
    (ids ?? []).filter((id) => !id.startsWith('legacy:') && /^[0-9a-f-]{36}$/i.test(id));

  const deliveredIds = cleanAppIds(input.deliveredIds);
  if (deliveredIds.length > 0) {
    const res = await pool.query(
      `UPDATE app_notification_events
       SET delivered_at = COALESCE(delivered_at, NOW())
       WHERE recipient_user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, deliveredIds],
    );
    updated += res.rowCount ?? 0;
  }

  const readIds = cleanAppIds(input.readIds);
  if (readIds.length > 0) {
    const res = await pool.query(
      `UPDATE app_notification_events
       SET is_read = TRUE, read_at = COALESCE(read_at, NOW()), delivered_at = COALESCE(delivered_at, NOW())
       WHERE recipient_user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, readIds],
    );
    updated += res.rowCount ?? 0;
  }

  if (input.markAllRead) {
    const res = await pool.query(
      `UPDATE app_notification_events
       SET is_read = TRUE, read_at = COALESCE(read_at, NOW()), delivered_at = COALESCE(delivered_at, NOW())
       WHERE recipient_user_id = $1 AND is_read = FALSE`,
      [userId],
    );
    updated += res.rowCount ?? 0;
  }

  const inc = Math.max(0, Math.min(20, Math.floor(input.pushedNonAlarmCount ?? 0)));
  if (inc > 0) {
    await pool.query(
      `INSERT INTO app_notification_sync_state (user_id, last_sync_at, daily_date_key, daily_non_alarm_pushed, updated_at)
       VALUES ($1, NOW(), $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         daily_date_key = EXCLUDED.daily_date_key,
         daily_non_alarm_pushed = CASE
           WHEN app_notification_sync_state.daily_date_key = EXCLUDED.daily_date_key
             THEN app_notification_sync_state.daily_non_alarm_pushed + EXCLUDED.daily_non_alarm_pushed
           ELSE EXCLUDED.daily_non_alarm_pushed
         END,
         updated_at = NOW()`,
      [userId, clock.dateKey, inc],
    );
  }

  return { updated };
}

export async function createTestAppNotification(pool: pg.Pool, userId: string): Promise<string | null> {
  const draft = buildTestNotification(Date.now());
  return createAppNotificationIfAbsent(pool, userId, draft);
}

// ---------------------------------------------------------------------------
// Live Event Hooks (called additively from routes; never break web flows)
// ---------------------------------------------------------------------------

export async function notifyAppStudyStarted(
  pool: pg.Pool,
  input: {
    studentId: string;
    studentName: string;
    courseCode: string;
    courseName: string;
  },
): Promise<number> {
  const parents = await listParentsForStudent(pool, input.studentId);
  if (parents.length === 0) return 0;
  const draft = buildStudyStartedForParent(input);
  return notifyAppRecipients(
    pool,
    parents.map((p) => p.id),
    draft,
    'parent',
  );
}

export async function notifyAppStudyFinished(
  pool: pg.Pool,
  input: {
    sessionId: string;
    studentId: string;
    studentName: string;
    courseCode: string;
    durationSeconds: number;
  },
): Promise<number> {
  if (input.durationSeconds < 60) return 0;
  const parents = await listParentsForStudent(pool, input.studentId);
  if (parents.length === 0) return 0;
  const draft = buildStudyFinishedForParent(input);
  return notifyAppRecipients(
    pool,
    parents.map((p) => p.id),
    draft,
    'parent',
  );
}

export async function notifyAppNewResult(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    studentName: string;
    academicYear: string;
    semester: string;
  },
): Promise<number> {
  const parents = await listParentsForStudent(pool, input.studentId);
  if (parents.length === 0) return 0;
  const draft = buildAppNewResultForParent(input);
  return notifyAppRecipients(
    pool,
    parents.map((p) => p.id),
    draft,
    'parent',
  );
}

export async function notifyAppVerifiedResult(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    studentName: string;
    academicYear: string;
    semester: string;
    verifiedAtIso: string;
    isResit?: boolean;
  },
): Promise<number> {
  const parents = await listParentsForStudent(pool, input.studentId);
  if (parents.length === 0) return 0;
  const parentIds = parents.map((p) => p.id);
  let total = 0;

  total += await notifyAppRecipients(
    pool,
    parentIds,
    buildAppVerifiedResultForParent({
      resultId: input.resultId,
      studentId: input.studentId,
      studentName: input.studentName,
      academicYear: input.academicYear,
      semester: input.semester,
      verificationStamp: input.verifiedAtIso,
    }),
    'parent',
  );

  // Check failed courses & passed resits on this result
  try {
    const gradesRes = await pool.query<{
      course_code: string;
      course_name: string;
      grade: string | null;
      mark: number | string | null;
    }>(
      `SELECT course_code, course_name, grade, mark
       FROM result_grades
       WHERE result_id = $1`,
      [input.resultId],
    );
    for (const g of gradesRes.rows) {
      const letter = (g.grade ?? '').trim().toUpperCase();
      const numericMark = g.mark !== null ? Number(g.mark) : null;
      const isFail = letter === 'F' || (numericMark !== null && Number.isFinite(numericMark) && numericMark < 50 && !letter);
      if (isFail) {
        total += await notifyAppRecipients(
          pool,
          parentIds,
          buildCourseFailedForParent({
            resultId: input.resultId,
            studentId: input.studentId,
            studentName: input.studentName,
            courseCode: g.course_code,
            courseName: g.course_name,
          }),
          'parent',
        );
      } else if (input.isResit && letter && letter !== 'F') {
        total += await notifyAppRecipients(
          pool,
          parentIds,
          buildResitPassedForParent({
            resultId: input.resultId,
            studentId: input.studentId,
            studentName: input.studentName,
            courseCode: g.course_code,
            courseName: g.course_name,
          }),
          'parent',
        );
      }
    }
  } catch {
    // Non-fatal
  }

  // Check GPA up/down (any shift >= 0.05)
  try {
    const gpaData = await getStudentGpaReport(pool, input.studentId);
    const report = gpaData.reports[0];
    if (report && report.semesters.length >= 2) {
      const sorted = [...report.semesters];
      const latest = sorted[sorted.length - 1];
      const prev = sorted[sorted.length - 2];
      if (latest.gpa !== null && prev.gpa !== null) {
        const delta = latest.gpa - prev.gpa;
        if (Math.abs(delta) >= 0.05) {
          const pts = Object.values(report.scale.gradePoints ?? {}).filter(
            (n) => typeof n === 'number' && Number.isFinite(n) && n > 0,
          );
          const maxGpa = pts.length > 0 ? Math.max(...pts) : 4;
          total += await notifyAppRecipients(
            pool,
            parentIds,
            buildAppGpaChangeForParent({
              resultId: input.resultId,
              studentId: input.studentId,
              studentName: input.studentName,
              direction: delta > 0 ? 'up' : 'down',
              prevGpa: prev.gpa,
              latestGpa: latest.gpa,
              maxGpa,
              latestSemesterLabel: latest.label,
            }),
            'parent',
          );
        }
      }
    }
  } catch {
    // Non-fatal
  }

  return total;
}

export async function notifyAppResultEditedAfterVerify(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    studentName: string;
    courseCode: string;
  },
): Promise<number> {
  const parents = await listParentsForStudent(pool, input.studentId);
  if (parents.length === 0) return 0;
  return notifyAppRecipients(
    pool,
    parents.map((p) => p.id),
    buildResultEditedAfterVerifyForParent({
      resultId: input.resultId,
      studentId: input.studentId,
      studentName: input.studentName,
      courseCode: input.courseCode,
      stamp: new Date().toISOString(),
    }),
    'parent',
  );
}

export async function notifyAppComment(
  pool: pg.Pool,
  input: {
    commentId: string;
    resultId: string;
    studentId: string;
    authorUserId: string;
    authorName: string;
    authorRole: 'parent' | 'student';
    academicYear: string;
    semester: string;
    body: string;
  },
): Promise<number> {
  const parents = await listParentsForStudent(pool, input.studentId);
  const recipientIds: string[] = [];
  if (input.authorRole === 'parent') {
    recipientIds.push(input.studentId);
    for (const p of parents) {
      if (p.id !== input.authorUserId) recipientIds.push(p.id);
    }
  } else {
    for (const p of parents) recipientIds.push(p.id);
  }
  if (recipientIds.length === 0) return 0;
  const draft = buildAppCommentNotification(input);
  return notifyAppRecipients(pool, recipientIds, draft);
}

export async function notifyAppToolPendingApproval(
  pool: pg.Pool,
  input: { toolId: string; toolName: string; versionNumber?: number },
): Promise<number> {
  const adminIds = await listActiveAdminIds(pool);
  if (adminIds.length === 0) return 0;
  return notifyAppRecipients(pool, adminIds, buildAdminToolPendingApproval(input), 'admin');
}

export async function notifyAppReleaseAvailable(
  pool: pg.Pool,
  input: { releaseId: string; versionName: string; versionCode: number },
): Promise<number> {
  const userIds = await listAllActiveUserIds(pool);
  if (userIds.length === 0) return 0;
  return notifyAppRecipients(pool, userIds, buildAppVersionAvailable(input));
}

export async function notifyAppBackupFailed(pool: pg.Pool, reason?: string): Promise<number> {
  const adminIds = await listActiveAdminIds(pool);
  if (adminIds.length === 0) return 0;
  const clock = getDoualaClockParts(Date.now());
  return notifyAppRecipients(pool, adminIds, buildAdminBackupFailed(clock.dateKey, reason), 'admin');
}

export async function notifyAppRepeatedFailedLogins(
  pool: pg.Pool,
  usernameHint?: string,
): Promise<number> {
  const countRes = await pool.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
     FROM audit_logs
     WHERE action = 'auth.login_failed'
       AND created_at >= NOW() - INTERVAL '60 minutes'`,
  );
  const attempts = Number(countRes.rows[0]?.cnt ?? 0);
  if (attempts < 5) return 0;

  const adminIds = await listActiveAdminIds(pool);
  if (adminIds.length === 0) return 0;
  const clock = getDoualaClockParts(Date.now());
  return notifyAppRecipients(
    pool,
    adminIds,
    buildAdminRepeatedFailedLogins({
      hourBucket: clock.hourBucket,
      attemptCount: attempts,
      usernameHint,
    }),
    'admin',
  );
}

// ---------------------------------------------------------------------------
// Periodic Background Sweeper (all scheduled/threshold events, idempotent)
// ---------------------------------------------------------------------------

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function getIsoWeekKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

async function computeCurrentStreakDays(
  pool: pg.Pool,
  studentId: string,
  todayKey: string,
): Promise<{ streakDays: number; studiedTodayMinutes: number }> {
  const res = await pool.query<{ day_key: string; mins: string }>(
    `SELECT TO_CHAR((started_at AT TIME ZONE 'Africa/Douala')::date, 'YYYY-MM-DD') AS day_key,
            ROUND(COALESCE(SUM(duration_seconds), 0) / 60.0)::text AS mins
     FROM focus_sessions
     WHERE student_id = $1 AND status = 'completed' AND deleted_at IS NULL
       AND started_at >= NOW() - INTERVAL '120 days'
     GROUP BY 1
     ORDER BY 1 DESC`,
    [studentId],
  );
  const activeDays = new Map<string, number>();
  for (const r of res.rows) {
    activeDays.set(r.day_key, Number(r.mins));
  }
  const studiedTodayMinutes = activeDays.get(todayKey) ?? 0;
  let cursor = studiedTodayMinutes > 0 ? todayKey : addDaysToDateKey(todayKey, -1);
  let streak = 0;
  while (activeDays.has(cursor) && (activeDays.get(cursor) ?? 0) > 0) {
    streak += 1;
    cursor = addDaysToDateKey(cursor, -1);
  }
  return { streakDays: streak, studiedTodayMinutes };
}

export async function sweepAppNotifications(
  pool: pg.Pool,
  options: { nowMs?: number; backupDir?: string; storageDir?: string } = {},
): Promise<{ created: number }> {
  const nowMs = options.nowMs ?? Date.now();
  const clock = getDoualaClockParts(nowMs);
  const weekKey = getIsoWeekKey(clock.dateKey);
  const weekBounds = getDoualaWeekBounds(nowMs);
  const weekStartIso = new Date(weekBounds.startMs).toISOString();
  const weekEndExclusiveIso = new Date(weekBounds.endMs).toISOString();
  const weekStartDate = getDoualaClockParts(weekBounds.startMs).dateKey;
  let created = 0;

  const studentsRes = await pool.query<{ id: string; display_name: string }>(
    "SELECT id, display_name FROM users WHERE role = 'student' AND is_active = TRUE",
  );
  const students = studentsRes.rows;

  // 1. Unverified results waiting >= 2 days
  try {
    const unvRes = await pool.query<{
      id: string;
      student_id: string;
      academic_year: string;
      semester: string;
    }>(
      `SELECT id, student_id, academic_year, semester
       FROM academic_results
       WHERE deleted_at IS NULL
         AND verified_at IS NULL
         AND created_at <= NOW() - INTERVAL '2 days'
       LIMIT 100`,
    );
    for (const r of unvRes.rows) {
      const inserted = await createAppNotificationIfAbsent(
        pool,
        r.student_id,
        buildResultUnverified2dForStudent({
          resultId: r.id,
          studentId: r.student_id,
          academicYear: r.academic_year,
          semester: r.semester,
        }),
        'student',
      );
      if (inserted) created += 1;
    }
  } catch {
    // Non-fatal
  }

  // 2. Deadlines (exam or assignment) in 7, 3, and 1 day(s)
  try {
    const deadlinesRes = await pool.query<{
      id: string;
      student_id: string;
      course_code: string;
      kind: 'exam' | 'assignment';
      title: string;
      due_date: string | Date;
    }>(
      `SELECT id, student_id, course_code, kind, title, TO_CHAR(due_date, 'YYYY-MM-DD') AS due_date
       FROM planner_deadlines
       WHERE is_completed = FALSE
         AND due_date IN ($1::date, $2::date, $3::date)`,
      [
        addDaysToDateKey(clock.dateKey, 1),
        addDaysToDateKey(clock.dateKey, 3),
        addDaysToDateKey(clock.dateKey, 7),
      ],
    );
    for (const d of deadlinesRes.rows) {
      const dueStr = typeof d.due_date === 'string' ? d.due_date : d.due_date.toISOString().slice(0, 10);
      const daysLeft =
        dueStr === addDaysToDateKey(clock.dateKey, 1)
          ? 1
          : dueStr === addDaysToDateKey(clock.dateKey, 3)
            ? 3
            : dueStr === addDaysToDateKey(clock.dateKey, 7)
              ? 7
              : null;
      if (!daysLeft) continue;
      const inserted = await createAppNotificationIfAbsent(
        pool,
        d.student_id,
        buildDeadlineReminderForStudent({
          deadlineId: d.id,
          studentId: d.student_id,
          kind: d.kind,
          courseCode: d.course_code,
          title: d.title,
          daysLeft,
        }),
        'student',
      );
      if (inserted) created += 1;
    }
  } catch {
    // Non-fatal
  }

  // 3. Per-student signals (morning planner, CA reminder, new semester, streaks, badges, targets, parent summaries)
  for (const s of students) {
    try {
      // 3a. Morning planner ready (06:30–09:30 Africa/Douala)
      if (clock.hhmm >= '06:30' && clock.hhmm <= '09:30') {
        const planRes = await pool.query<{ cnt: string }>(
          `SELECT COUNT(i.id)::text AS cnt
           FROM planner_day_plans p
           JOIN planner_plan_items i ON i.plan_id = p.id
           WHERE p.student_id = $1 AND p.plan_date = $2::date
             AND i.item_type = 'study' AND i.status IN ('pending', 'accepted')`,
          [s.id, clock.dateKey],
        );
        const cnt = Number(planRes.rows[0]?.cnt ?? 0);
        if (cnt > 0) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            s.id,
            buildPlannerReadyMorningForStudent({
              studentId: s.id,
              dateKey: clock.dateKey,
              blockCount: cnt,
            }),
            'student',
          );
          if (inserted) created += 1;
        }
      }

      // 3b. No courses added for new semester & Add CA reminder
      const profileRes = await pool.query<{
        academic_year: string | null;
        semester: string | null;
      }>(
        `SELECT academic_year, semester
         FROM student_academic_profiles
         WHERE student_id = $1
         LIMIT 1`,
        [s.id],
      );
      const prof = profileRes.rows[0];
      if (prof?.academic_year && prof.semester) {
        const enrolledRes = await pool.query<{ total: string; missing_ca: string }>(
          `SELECT COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE ca_mark IS NULL AND enrollment_type = 'regular')::text AS missing_ca
           FROM enrolled_courses
           WHERE student_id = $1 AND academic_year = $2 AND semester = $3 AND is_upcoming_preview = FALSE`,
          [s.id, prof.academic_year, prof.semester],
        );
        const totalCourses = Number(enrolledRes.rows[0]?.total ?? 0);
        const missingCa = Number(enrolledRes.rows[0]?.missing_ca ?? 0);
        if (totalCourses === 0) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            s.id,
            buildNoCoursesNewSemesterForStudent({
              studentId: s.id,
              academicYear: prof.academic_year,
              semester: prof.semester,
              weekKey,
            }),
            'student',
          );
          if (inserted) created += 1;
        } else if (missingCa > 0) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            s.id,
            buildCaReminderForStudent({
              studentId: s.id,
              weekKey,
              missingCount: missingCa,
            }),
            'student',
          );
          if (inserted) created += 1;
        }
      }

      // 3c. Streak milestones, streak at risk, badges
      const { streakDays, studiedTodayMinutes } = await computeCurrentStreakDays(
        pool,
        s.id,
        clock.dateKey,
      );
      for (const m of [3, 7, 14, 30, 60, 100]) {
        if (streakDays >= m) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            s.id,
            buildStreakMilestoneForStudent({ studentId: s.id, streakDays: m }),
            'student',
          );
          if (inserted) created += 1;
        }
      }
      if (streakDays >= 2 && studiedTodayMinutes === 0 && clock.hhmm >= '18:00' && clock.hhmm <= '21:30') {
        const inserted = await createAppNotificationIfAbsent(
          pool,
          s.id,
          buildStreakAtRiskForStudent({
            studentId: s.id,
            dateKey: clock.dateKey,
            streakDays,
          }),
          'student',
        );
        if (inserted) created += 1;
      }

      const totalsRes = await pool.query<{ total_sec: string; week_sec: string; week_cnt: string }>(
        `SELECT COALESCE(SUM(duration_seconds), 0)::text AS total_sec,
                COALESCE(SUM(duration_seconds) FILTER (WHERE started_at >= $2::timestamptz AND started_at < $3::timestamptz), 0)::text AS week_sec,
                COUNT(*) FILTER (WHERE started_at >= $2::timestamptz AND started_at < $3::timestamptz)::text AS week_cnt
         FROM focus_sessions
         WHERE student_id = $1 AND status = 'completed' AND deleted_at IS NULL`,
        [s.id, weekStartIso, weekEndExclusiveIso],
      );
      const totalHours = Number(totalsRes.rows[0]?.total_sec ?? 0) / 3600;
      const weekMinutes = Math.round(Number(totalsRes.rows[0]?.week_sec ?? 0) / 60);
      const weekSessions = Number(totalsRes.rows[0]?.week_cnt ?? 0);

      for (const [hours, title, desc] of [
        [10, '10-Hour Scholar', 'You logged 10 focused study hours in FAMS!'],
        [25, '25-Hour Focused', '25 hours of steady effort—keep building!'],
        [50, '50-Hour Champion', 'Half a century of focused study hours earned!'],
      ] as const) {
        if (totalHours >= hours) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            s.id,
            buildBadgeEarnedForStudent({
              studentId: s.id,
              badgeKey: `hours_${hours}`,
              badgeTitle: title,
              badgeDescription: desc,
            }),
            'student',
          );
          if (inserted) created += 1;
        }
      }

      // 3d. Weekly target nearly reached (>= 80% and < 100%)
      const goalRes = await pool.query<{ weekly_target_minutes: number }>(
        'SELECT weekly_target_minutes FROM focus_goals WHERE student_id = $1 LIMIT 1',
        [s.id],
      );
      const weeklyTargetMinutes = goalRes.rows[0]?.weekly_target_minutes ?? 600;
      if (weeklyTargetMinutes > 0 && weekMinutes < weeklyTargetMinutes) {
        const pct = Math.round((weekMinutes / weeklyTargetMinutes) * 100);
        if (pct >= 80) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            s.id,
            buildWeeklyTargetNearlyReached({
              studentId: s.id,
              weekStart: weekStartDate,
              remainingMinutes: weeklyTargetMinutes - weekMinutes,
              pct,
            }),
            'student',
          );
          if (inserted) created += 1;
        }
      }

      // 3e. Resit or carry-over coming up (weekly gentle nudge)
      const resitRes = await pool.query<{
        course_code: string;
        course_name: string;
        enrollment_type: 'resit' | 'carry_over';
      }>(
        `SELECT course_code, course_name, enrollment_type
         FROM enrolled_courses
         WHERE student_id = $1
           AND enrollment_type IN ('resit', 'carry_over')
           AND is_upcoming_preview = FALSE
         LIMIT 5`,
        [s.id],
      );
      for (const rc of resitRes.rows) {
        const inserted = await createAppNotificationIfAbsent(
          pool,
          s.id,
          buildResitOrCarryOverUpcoming({
            studentId: s.id,
            kind: rc.enrollment_type,
            courseCode: rc.course_code,
            courseName: rc.course_name,
            weekKey,
          }),
          'student',
        );
        if (inserted) created += 1;
      }

      // 3f. Parent summaries & gentle 3-day check-in
      const parents = await listParentsForStudent(pool, s.id);
      if (parents.length > 0) {
        // Daily summary (evening 19:30–21:30 Africa/Douala, respects each parent's toggle)
        if (clock.hhmm >= '19:30' && clock.hhmm <= '21:30') {
          const todayRes = await pool.query<{ sec: string; cnt: string }>(
            `SELECT COALESCE(SUM(duration_seconds), 0)::text AS sec, COUNT(*)::text AS cnt
             FROM focus_sessions
             WHERE student_id = $1 AND status = 'completed' AND deleted_at IS NULL
               AND TO_CHAR((started_at AT TIME ZONE 'Africa/Douala')::date, 'YYYY-MM-DD') = $2`,
            [s.id, clock.dateKey],
          );
          const todayMinutes = Math.round(Number(todayRes.rows[0]?.sec ?? 0) / 60);
          const todayCount = Number(todayRes.rows[0]?.cnt ?? 0);
          const summaryDraft = buildDailyStudySummaryForParent({
            studentId: s.id,
            studentName: s.display_name,
            dateKey: clock.dateKey,
            totalMinutes: todayMinutes,
            sessionCount: todayCount,
          });
          for (const p of parents) {
            const pPrefs = await getAppNotificationPreferences(pool, p.id);
            if (!pPrefs.dailyStudySummaryEnabled) continue;
            const inserted = await createAppNotificationIfAbsent(pool, p.id, summaryDraft, 'parent');
            if (inserted) created += 1;
          }
        }

        // Sunday evening weekly summary (weekday 0, 18:00–21:30 Africa/Douala)
        if (clock.weekday === 0 && clock.hhmm >= '18:00' && clock.hhmm <= '21:30') {
          const weeklyDraft = buildWeeklySummaryForParent({
            studentId: s.id,
            studentName: s.display_name,
            weekStart: weekStartDate,
            weekMinutes,
            weeklyTargetMinutes,
            sessionCount: weekSessions,
          });
          created += await notifyAppRecipients(
            pool,
            parents.map((p) => p.id),
            weeklyDraft,
            'parent',
          );
        }

        // Gentle no-study for 3 days (only if student has ever logged a session)
        const lastStudyRes = await pool.query<{ latest: Date | null }>(
          `SELECT MAX(started_at) AS latest
           FROM focus_sessions
           WHERE student_id = $1 AND status = 'completed' AND deleted_at IS NULL`,
          [s.id],
        );
        const latest = lastStudyRes.rows[0]?.latest;
        if (latest && nowMs - latest.getTime() >= 3 * 24 * 60 * 60 * 1000) {
          created += await notifyAppRecipients(
            pool,
            parents.map((p) => p.id),
            buildGentleNoStudy3DaysForParent({
              studentId: s.id,
              studentName: s.display_name,
              dateKey: clock.dateKey,
            }),
            'parent',
          );
        }
      }
    } catch {
      // Keep sweeping remaining students
    }
  }

  // 4. Weekly Champion
  try {
    const champsRes = await pool.query<{
      week_start: string;
      week_label: string;
      winner_student_ids: unknown;
    }>(
      `SELECT week_start, week_label, winner_student_ids
       FROM league_weekly_champions
       ORDER BY week_start DESC
       LIMIT 2`,
    );
    for (const c of champsRes.rows) {
      const winnerIds = Array.isArray(c.winner_student_ids) ? c.winner_student_ids : [];
      for (const wid of winnerIds) {
        if (typeof wid !== 'string') continue;
        const inserted = await createAppNotificationIfAbsent(
          pool,
          wid,
          buildWeeklyChampionForStudent({
            studentId: wid,
            weekStart: c.week_start,
            weekLabel: c.week_label,
          }),
          'student',
        );
        if (inserted) created += 1;
      }
    }
  } catch {
    // Non-fatal
  }

  // 5. Family Goal Reached
  try {
    const goalRes = await pool.query<{ weekly_hours_target: string; reward_text: string }>(
      'SELECT weekly_hours_target, reward_text FROM league_family_goal WHERE id = 1 LIMIT 1',
    );
    const goal = goalRes.rows[0];
    if (goal) {
      const targetHours = Number(goal.weekly_hours_target);
      const totalRes = await pool.query<{ sec: string }>(
        `SELECT COALESCE(SUM(duration_seconds), 0)::text AS sec
         FROM focus_sessions
         WHERE status = 'completed' AND deleted_at IS NULL
           AND started_at >= $1::timestamptz AND started_at < $2::timestamptz`,
        [weekStartIso, weekEndExclusiveIso],
      );
      const totalHours = Number(totalRes.rows[0]?.sec ?? 0) / 3600;
      if (targetHours > 0 && totalHours >= targetHours) {
        const userIds = await listAllActiveUserIds(pool);
        for (const uid of userIds) {
          const inserted = await createAppNotificationIfAbsent(
            pool,
            uid,
            buildFamilyGoalReached({
              weekStart: weekStartDate,
              targetHours,
              rewardText: goal.reward_text,
              recipientId: uid,
            }),
          );
          if (inserted) created += 1;
        }
      }
    }
  } catch {
    // Non-fatal
  }

  // 6. Semester Wrapped Unlocked
  try {
    const wrappedRes = await pool.query<{ id: string; student_id: string; label: string }>(
      `SELECT id, student_id, label
       FROM semester_wrapped_periods
       WHERE end_date <= $1::date
       ORDER BY end_date DESC
       LIMIT 30`,
      [clock.dateKey],
    );
    for (const w of wrappedRes.rows) {
      const inserted = await createAppNotificationIfAbsent(
        pool,
        w.student_id,
        buildWrappedUnlockedForStudent({
          studentId: w.student_id,
          periodId: w.id,
          label: w.label,
        }),
        'student',
      );
      if (inserted) created += 1;
    }
  } catch {
    // Non-fatal
  }

  // 7. Admin system checks (backup age, storage low, AI providers all failing)
  try {
    const adminIds = await listActiveAdminIds(pool);
    if (adminIds.length > 0) {
      // 7a. Backup missing for 2 days
      if (options.backupDir) {
        let latestMs: number | null = null;
        if (fs.existsSync(options.backupDir)) {
          const entries = fs.readdirSync(options.backupDir).filter((f) => f.endsWith('.tar.gz'));
          for (const f of entries) {
            const stat = fs.statSync(path.join(options.backupDir, f));
            if (latestMs === null || stat.mtimeMs > latestMs) latestMs = stat.mtimeMs;
          }
        }
        if (latestMs === null || nowMs - latestMs >= 2 * 24 * 60 * 60 * 1000) {
          const daysSince = latestMs === null ? null : Math.floor((nowMs - latestMs) / (24 * 60 * 60 * 1000));
          created += await notifyAppRecipients(
            pool,
            adminIds,
            buildAdminBackupMissing2Days(clock.dateKey, daysSince),
            'admin',
          );
        }
      }

      // 7b. Storage low (< 500 MB or < 10% free)
      if (options.storageDir && fs.existsSync(options.storageDir) && typeof fs.statfsSync === 'function') {
        const statfs = fs.statfsSync(options.storageDir);
        const freeBytes = Number(statfs.bavail) * Number(statfs.bsize);
        const totalBytes = Number(statfs.blocks) * Number(statfs.bsize);
        if (totalBytes > 0) {
          const freeMb = freeBytes / (1024 * 1024);
          const pctFree = (freeBytes / totalBytes) * 100;
          if (freeMb < 500 || pctFree < 10) {
            created += await notifyAppRecipients(
              pool,
              adminIds,
              buildAdminStorageLow(clock.dateKey, freeMb, pctFree),
              'admin',
            );
          }
        }
      }

      // 7c. AI providers all failing
      const aiRes = await pool.query<{ total: string; errors: string }>(
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE last_test_status = 'error')::text AS errors
         FROM ai_providers
         WHERE is_enabled = TRUE`,
      );
      const totalProviders = Number(aiRes.rows[0]?.total ?? 0);
      const errorProviders = Number(aiRes.rows[0]?.errors ?? 0);
      if (totalProviders > 0 && errorProviders === totalProviders) {
        created += await notifyAppRecipients(
          pool,
          adminIds,
          buildAdminAiProvidersFailing(clock.dateKey, totalProviders),
          'admin',
        );
      }
    }
  } catch {
    // Non-fatal
  }

  return { created };
}
