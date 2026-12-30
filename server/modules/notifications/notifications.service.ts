import crypto from 'node:crypto';
import type pg from 'pg';
import { getDoualaWeekBounds } from '../focus/doualaTime.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import { getWeekEndKeyForStartKey, getWeekStartKeyForUtcMs } from '../league/leagueEngine.js';
import { emitLiveEventToUsers } from '../realtime/liveEvents.js';
import { listParentsForStudent } from '../users/users.service.js';
import {
  buildCommentNotification,
  buildNewResultNotification,
  buildVerifiedResultNotification,
  evaluateBigGpaChange,
  evaluateWeeklyTargetOutcome,
  type NotificationDraft,
  type NotificationEventType,
  type NotificationTargetTab,
} from './notificationRules.js';

export interface NotificationDTO {
  id: string;
  eventType: NotificationEventType;
  title: string;
  message: string;
  targetTab: NotificationTargetTab | null;
  relatedStudentId: string | null;
  relatedResultId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

interface NotificationRow {
  id: string;
  event_type: NotificationEventType;
  title: string;
  message: string;
  target_tab: NotificationTargetTab | null;
  related_student_id: string | null;
  related_result_id: string | null;
  is_read: boolean;
  read_at: Date | null;
  created_at: Date;
}

function mapNotification(row: NotificationRow): NotificationDTO {
  return {
    id: row.id,
    eventType: row.event_type,
    title: row.title,
    message: row.message,
    targetTab: row.target_tab,
    relatedStudentId: row.related_student_id,
    relatedResultId: row.related_result_id,
    isRead: row.is_read,
    readAt: row.read_at ? row.read_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

export async function createNotificationIfAbsent(
  pool: pg.Pool,
  recipientUserId: string,
  draft: NotificationDraft,
): Promise<boolean> {
  const res = await pool.query(
    `INSERT INTO notifications (
       id, recipient_user_id, event_type, dedupe_key, title, message,
       target_tab, related_student_id, related_result_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (recipient_user_id, dedupe_key) DO NOTHING`,
    [
      crypto.randomUUID(),
      recipientUserId,
      draft.eventType,
      draft.dedupeKey,
      draft.title,
      draft.message,
      draft.targetTab,
      draft.relatedStudentId,
      draft.relatedResultId,
    ],
  );
  const inserted = (res.rowCount ?? 0) > 0;
  if (inserted) {
    emitLiveEventToUsers([recipientUserId], {
      type: 'notification:created',
      payload: {
        eventType: draft.eventType,
        relatedStudentId: draft.relatedStudentId,
        relatedResultId: draft.relatedResultId,
      },
    });
  }
  return inserted;
}

async function notifyRecipients(
  pool: pg.Pool,
  recipientIds: string[],
  draft: NotificationDraft,
): Promise<number> {
  const uniqueIds = Array.from(new Set(recipientIds));
  let created = 0;
  for (const recipientId of uniqueIds) {
    const inserted = await createNotificationIfAbsent(pool, recipientId, draft);
    if (inserted) created += 1;
  }
  return created;
}

export async function listNotificationsForUser(
  pool: pg.Pool,
  userId: string,
  options: { limit?: number; unreadOnly?: boolean } = {},
): Promise<{ notifications: NotificationDTO[]; unreadCount: number }> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const conditions = ['recipient_user_id = $1'];
  const params: unknown[] = [userId];
  if (options.unreadOnly) {
    conditions.push('is_read = FALSE');
  }
  params.push(limit);

  const [listRes, countRes] = await Promise.all([
    pool.query<NotificationRow>(
      `SELECT id, event_type, title, message, target_tab, related_student_id,
              related_result_id, is_read, read_at, created_at
       FROM notifications
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT $${params.length}`,
      params,
    ),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM notifications
       WHERE recipient_user_id = $1 AND is_read = FALSE`,
      [userId],
    ),
  ]);

  return {
    notifications: listRes.rows.map(mapNotification),
    unreadCount: Number.parseInt(countRes.rows[0]?.count ?? '0', 10) || 0,
  };
}

export async function markNotificationRead(
  pool: pg.Pool,
  userId: string,
  notificationId: string,
): Promise<boolean> {
  const res = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
     WHERE id = $1 AND recipient_user_id = $2`,
    [notificationId, userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markAllNotificationsRead(pool: pg.Pool, userId: string): Promise<number> {
  const res = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE, read_at = NOW()
     WHERE recipient_user_id = $1 AND is_read = FALSE`,
    [userId],
  );
  return res.rowCount ?? 0;
}

export async function notifyOnNewResult(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    studentName: string;
    institution: string;
    academicYear: string;
    semester: string;
  },
): Promise<void> {
  const parents = await listParentsForStudent(pool, input.studentId);
  if (parents.length === 0) return;
  const draft = buildNewResultNotification(input);
  await notifyRecipients(
    pool,
    parents.map((p) => p.id),
    draft,
  );
}

export async function notifyOnVerifiedResult(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    studentName: string;
    academicYear: string;
    semester: string;
    verifiedAtIso: string;
  },
): Promise<void> {
  const parents = await listParentsForStudent(pool, input.studentId);
  const parentIds = parents.map((p) => p.id);

  if (parentIds.length > 0) {
    const verifyDraft = buildVerifiedResultNotification({
      resultId: input.resultId,
      studentId: input.studentId,
      studentName: input.studentName,
      academicYear: input.academicYear,
      semester: input.semester,
      verificationStamp: input.verifiedAtIso,
    });
    await notifyRecipients(pool, parentIds, verifyDraft);
  }

  // Also check for a big GPA change vs previous verified semester on the same scale
  const gpaReport = await getStudentGpaReport(pool, input.studentId).catch(() => null);
  if (!gpaReport) return;

  for (const rep of gpaReport.reports) {
    if (!rep.maxGpa || rep.maxGpa <= 0) continue;
    const valid = rep.semesters.filter((s) => s.gpa !== null);
    if (valid.length < 2) continue;
    const prev = valid[valid.length - 2];
    const latest = valid[valid.length - 1];
    if (latest.resultId !== input.resultId) continue;

    const shiftDraft = evaluateBigGpaChange({
      studentId: input.studentId,
      studentName: input.studentName,
      resultId: input.resultId,
      maxGpa: rep.maxGpa,
      prevSemesterLabel: prev.label,
      prevGpa: prev.gpa!,
      latestSemesterLabel: latest.label,
      latestGpa: latest.gpa!,
    });
    if (shiftDraft) {
      await notifyRecipients(pool, [input.studentId, ...parentIds], shiftDraft);
    }
  }
}

export async function notifyOnComment(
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
): Promise<void> {
  const parents = await listParentsForStudent(pool, input.studentId);
  const recipients =
    input.authorRole === 'parent'
      ? [input.studentId, ...parents.filter((p) => p.id !== input.authorUserId).map((p) => p.id)]
      : parents.map((p) => p.id);

  if (recipients.length === 0) return;
  const draft = buildCommentNotification(input);
  await notifyRecipients(pool, recipients, draft);
}

/**
 * Evaluates the most recently completed Monday-Sunday Africa/Douala week for every active student
 * and creates weekly_target_hit / weekly_target_missed notifications without duplicates.
 */
export async function sweepCompletedWeeklyTargetNotifications(
  pool: pg.Pool,
  nowMs: number = Date.now(),
): Promise<number> {
  const currentWeek = getDoualaWeekBounds(nowMs);
  const prevWeekStartMs = currentWeek.startMs - 7 * 24 * 60 * 60 * 1000;
  const prevWeekEndMs = currentWeek.startMs;
  const prevWeekStart = getWeekStartKeyForUtcMs(prevWeekStartMs);
  const prevWeekEnd = getWeekEndKeyForStartKey(prevWeekStart);

  const [studentsRes, goalsRes, sessionsRes] = await Promise.all([
    pool.query<{ id: string; display_name: string }>(
      `SELECT id, display_name
       FROM users
       WHERE role = 'student' AND is_active = TRUE`,
    ),
    pool.query<{ student_id: string; weekly_target_minutes: number }>(
      `SELECT student_id, weekly_target_minutes FROM focus_goals`,
    ),
    pool.query<{ student_id: string; total_seconds: string }>(
      `SELECT student_id,
              COALESCE(SUM(CASE WHEN status = 'completed' THEN duration_seconds ELSE accumulated_seconds END), 0)::text AS total_seconds
       FROM focus_sessions
       WHERE deleted_at IS NULL
         AND started_at >= $1
         AND started_at < $2
       GROUP BY student_id`,
      [new Date(prevWeekStartMs), new Date(prevWeekEndMs)],
    ),
  ]);

  if (studentsRes.rows.length === 0) return 0;

  const targetByStudent = new Map(
    goalsRes.rows.map((g) => [g.student_id, g.weekly_target_minutes]),
  );
  const secondsByStudent = new Map(
    sessionsRes.rows.map((s) => [s.student_id, Number.parseInt(s.total_seconds, 10) || 0]),
  );

  // Only emit weekly target missed/hit notifications if the student has ever used the focus timer
  // or configured a goal, avoiding spam on completely brand-new empty accounts.
  const activeGoalOrSessionStudents = await pool.query<{ student_id: string }>(
    `SELECT DISTINCT student_id FROM focus_sessions WHERE deleted_at IS NULL
     UNION
     SELECT student_id FROM focus_goals`,
  );
  const eligibleIds = new Set(activeGoalOrSessionStudents.rows.map((r) => r.student_id));

  let createdCount = 0;
  for (const stu of studentsRes.rows) {
    if (!eligibleIds.has(stu.id)) continue;
    const weeklyTargetMinutes = targetByStudent.get(stu.id) ?? 600;
    const weekMinutes = Math.floor((secondsByStudent.get(stu.id) ?? 0) / 60);
    const draft = evaluateWeeklyTargetOutcome({
      studentId: stu.id,
      studentName: stu.display_name,
      weekStart: prevWeekStart,
      weekEnd: prevWeekEnd,
      weekMinutes,
      weeklyTargetMinutes,
    });
    if (!draft) continue;

    const parents = await listParentsForStudent(pool, stu.id);
    const recipientIds = [stu.id, ...parents.map((p) => p.id)];
    createdCount += await notifyRecipients(pool, recipientIds, draft);
  }
  return createdCount;
}
