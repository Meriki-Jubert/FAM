import crypto from 'node:crypto';
import type pg from 'pg';
import { recordAuditEvent } from '../audit/audit.service.js';
import { doesGradeEarnCredit, normalizeEarnsCreditMap, resolveGradePoint } from '../gpa/gpaEngine.js';
import { normalizeGradePointMap } from '../results/flags.js';
import { getAppSettings } from '../settings/settings.service.js';
import {
  normalizeSelectableYear,
  resolveYearDateBounds,
} from '../academics/academicYearScope.js';
import { FOCUS_TIMEZONE, getCurrentSemesterLabel } from './doualaTime.js';
import {
  aggregateFocusReports,
  computeBankedSecondsOnAction,
  computeSuggestedWeeklyHours,
  MAX_SESSION_SECONDS,
  reconcileTimerState,
  type CourseStudySuggestion,
  type FocusCourseSource,
  type FocusEndReason,
  type FocusPauseReason,
  type FocusPeriodTotals,
  type FocusSessionStateInput,
  type FocusSessionStatus,
  type FocusSuggestionSummary,
} from './timerEngine.js';

export interface FocusCourseOption {
  courseCode: string;
  courseName: string;
  creditValue: number;
  source: FocusCourseSource;
  semesterLabel: string;
  grade: string | null;
  mark: number | null;
  percentMark: number | null;
  earnsCredit: boolean | null;
  excluded: boolean;
}

export interface FocusGoals {
  dailyTargetMinutes: number;
  weeklyTargetMinutes: number;
  updatedAt: string | null;
}

export interface FocusSessionDTO {
  id: string;
  studentId: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  source: FocusCourseSource;
  status: FocusSessionStatus;
  startedAt: string;
  lastResumedAt: string | null;
  accumulatedSeconds: number;
  durationSeconds: number;
  liveElapsedSeconds: number;
  checkinPending: boolean;
  checkinPromptedAt: string | null;
  checkinDeadlineAt: string | null;
  nextCheckinAt: string | null;
  capAt: string | null;
  pauseReason: FocusPauseReason;
  endedAt: string | null;
  endReason: FocusEndReason;
}

export interface StudentLiveStatus {
  studentId: string;
  displayName: string;
  username: string;
  status: 'studying' | 'paused' | 'idle';
  courseCode: string | null;
  courseName: string | null;
  elapsedSeconds: number;
  checkinPending: boolean;
  pauseReason: FocusPauseReason;
  startedAt: string | null;
}

export interface StudentFocusReport {
  studentId: string;
  timezone: string;
  serverNow: string;
  goals: FocusGoals;
  activeSession: FocusSessionDTO | null;
  lastNotice: {
    code: 'auto_3h' | 'checkin_timeout';
    message: string;
    at: string;
  } | null;
  courses: FocusCourseOption[];
  report: FocusPeriodTotals;
  suggestions: CourseStudySuggestion[];
  suggestionSummary: FocusSuggestionSummary;
  recentSessions: FocusSessionDTO[];
  deletedSessionCount: number;
}

interface FocusSessionRow {
  id: string;
  student_id: string;
  course_code: string;
  course_name: string;
  credit_value: string;
  source: FocusCourseSource;
  status: FocusSessionStatus;
  started_at: Date;
  last_resumed_at: Date | null;
  accumulated_seconds: number;
  last_checkin_at: Date | null;
  checkin_prompted_at: Date | null;
  pause_reason: FocusPauseReason;
  ended_at: Date | null;
  end_reason: FocusEndReason;
  duration_seconds: number;
}

function rowToStateInput(row: FocusSessionRow): FocusSessionStateInput {
  return {
    id: row.id,
    studentId: row.student_id,
    courseCode: row.course_code,
    courseName: row.course_name,
    creditValue: Number(row.credit_value),
    source: row.source,
    status: row.status,
    startedAtMs: row.started_at.getTime(),
    lastResumedAtMs: row.last_resumed_at ? row.last_resumed_at.getTime() : null,
    accumulatedSeconds: row.accumulated_seconds,
    lastCheckinAtMs: row.last_checkin_at ? row.last_checkin_at.getTime() : null,
    checkinPromptedAtMs: row.checkin_prompted_at ? row.checkin_prompted_at.getTime() : null,
    pauseReason: row.pause_reason,
    endedAtMs: row.ended_at ? row.ended_at.getTime() : null,
    endReason: row.end_reason,
    durationSeconds: row.duration_seconds,
  };
}

function toSessionDTO(row: FocusSessionRow, nowMs: number): FocusSessionDTO {
  const input = rowToStateInput(row);
  const rec = reconcileTimerState(input, nowMs);
  return {
    id: row.id,
    studentId: row.student_id,
    courseCode: row.course_code,
    courseName: row.course_name,
    creditValue: Number(row.credit_value),
    source: row.source,
    status: rec.status,
    startedAt: row.started_at.toISOString(),
    lastResumedAt: rec.lastResumedAtMs !== null ? new Date(rec.lastResumedAtMs).toISOString() : null,
    accumulatedSeconds: rec.accumulatedSeconds,
    durationSeconds: rec.durationSeconds,
    liveElapsedSeconds: rec.liveElapsedSeconds,
    checkinPending: rec.checkinPending,
    checkinPromptedAt:
      rec.checkinPromptedAtMs !== null ? new Date(rec.checkinPromptedAtMs).toISOString() : null,
    checkinDeadlineAt:
      rec.checkinDeadlineAtMs !== null ? new Date(rec.checkinDeadlineAtMs).toISOString() : null,
    nextCheckinAt:
      rec.nextCheckinAtMs !== null ? new Date(rec.nextCheckinAtMs).toISOString() : null,
    capAt: rec.capAtMs !== null ? new Date(rec.capAtMs).toISOString() : null,
    pauseReason: rec.pauseReason,
    endedAt: rec.endedAtMs !== null ? new Date(rec.endedAtMs).toISOString() : null,
    endReason: rec.endReason,
  };
}

async function openFocusSegment(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
  startedAt: Date,
): Promise<void> {
  await pool.query(
    `INSERT INTO focus_session_segments (id, session_id, student_id, started_at, ended_at, end_reason)
     VALUES ($1, $2, $3, $4, NULL, NULL)`,
    [crypto.randomUUID(), sessionId, studentId, startedAt],
  );
}

async function closeOpenFocusSegment(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
  fallbackStartedAt: Date | null,
  endedAt: Date,
  endReason: 'manual_pause' | 'manual_stop' | 'checkin_timeout' | 'auto_3h',
): Promise<void> {
  const upd = await pool.query(
    `UPDATE focus_session_segments
     SET ended_at = GREATEST(started_at, $1),
         end_reason = $2
     WHERE session_id = $3 AND ended_at IS NULL`,
    [endedAt, endReason, sessionId],
  );
  if ((upd.rowCount ?? 0) === 0 && fallbackStartedAt && endedAt.getTime() >= fallbackStartedAt.getTime()) {
    await pool.query(
      `INSERT INTO focus_session_segments (id, session_id, student_id, started_at, ended_at, end_reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), sessionId, studentId, fallbackStartedAt, endedAt, endReason],
    );
  }
}

/**
 * Reconciles running sessions (either for one student or all students in the background sweep).
 * Persists auto-pause (unanswered 45-min check-in after 5 min) and auto-stop (3h cap).
 */
export async function reconcileRunningSessions(
  pool: pg.Pool,
  studentId?: string,
  nowMs: number = Date.now(),
): Promise<number> {
  const res = studentId
    ? await pool.query<FocusSessionRow>(
        `SELECT id, student_id, course_code, course_name, credit_value, source, status,
                started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
                checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
         FROM focus_sessions
         WHERE student_id = $1 AND status = 'running' AND deleted_at IS NULL`,
        [studentId],
      )
    : await pool.query<FocusSessionRow>(
        `SELECT id, student_id, course_code, course_name, credit_value, source, status,
                started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
                checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
         FROM focus_sessions
         WHERE status = 'running' AND deleted_at IS NULL`,
      );

  let updatedCount = 0;
  for (const row of res.rows) {
    const rec = reconcileTimerState(rowToStateInput(row), nowMs);
    if (!rec.changed) continue;

    const updateRes = await pool.query(
      `UPDATE focus_sessions
       SET status = $1,
           accumulated_seconds = $2,
           duration_seconds = $3,
           last_resumed_at = $4,
           checkin_prompted_at = $5,
           pause_reason = $6,
           ended_at = $7,
           end_reason = $8,
           updated_at = NOW()
       WHERE id = $9 AND status = 'running' AND deleted_at IS NULL`,
      [
        rec.status,
        rec.accumulatedSeconds,
        rec.durationSeconds,
        rec.lastResumedAtMs !== null ? new Date(rec.lastResumedAtMs) : null,
        rec.checkinPromptedAtMs !== null ? new Date(rec.checkinPromptedAtMs) : null,
        rec.pauseReason,
        rec.endedAtMs !== null ? new Date(rec.endedAtMs) : null,
        rec.endReason,
        row.id,
      ],
    );

    if ((updateRes.rowCount ?? 0) > 0) {
      updatedCount += 1;
      if (rec.event === 'auto_3h') {
        if (rec.endedAtMs !== null) {
          await closeOpenFocusSegment(
            pool,
            row.id,
            row.student_id,
            row.last_resumed_at,
            new Date(rec.endedAtMs),
            'auto_3h',
          );
        }
        await recordAuditEvent(pool, {
          actorUserId: null,
          targetUserId: row.student_id,
          action: 'focus.session_stopped',
          outcome: 'success',
          details: {
            sessionId: row.id,
            courseCode: row.course_code,
            reason: 'auto_3h',
            durationSeconds: rec.durationSeconds,
          },
        });
      } else if (rec.event === 'checkin_timeout') {
        if (rec.pausedAtMs !== null) {
          await closeOpenFocusSegment(
            pool,
            row.id,
            row.student_id,
            row.last_resumed_at,
            new Date(rec.pausedAtMs),
            'checkin_timeout',
          );
        }
        await recordAuditEvent(pool, {
          actorUserId: null,
          targetUserId: row.student_id,
          action: 'focus.session_paused',
          outcome: 'success',
          details: {
            sessionId: row.id,
            courseCode: row.course_code,
            reason: 'checkin_timeout',
            durationSeconds: rec.accumulatedSeconds,
          },
        });
      }
    }
  }

  return updatedCount;
}

export async function getFocusGoals(pool: pg.Pool, studentId: string): Promise<FocusGoals> {
  const res = await pool.query<{
    daily_target_minutes: number;
    weekly_target_minutes: number;
    updated_at: Date;
  }>(
    `SELECT daily_target_minutes, weekly_target_minutes, updated_at
     FROM focus_goals
     WHERE student_id = $1`,
    [studentId],
  );
  if (res.rows.length === 0) {
    return { dailyTargetMinutes: 120, weeklyTargetMinutes: 600, updatedAt: null };
  }
  return {
    dailyTargetMinutes: res.rows[0].daily_target_minutes,
    weeklyTargetMinutes: res.rows[0].weekly_target_minutes,
    updatedAt: res.rows[0].updated_at.toISOString(),
  };
}

export async function upsertFocusGoals(
  pool: pg.Pool,
  studentId: string,
  input: { dailyTargetMinutes: number; weeklyTargetMinutes: number },
): Promise<FocusGoals> {
  const res = await pool.query<{
    daily_target_minutes: number;
    weekly_target_minutes: number;
    updated_at: Date;
  }>(
    `INSERT INTO focus_goals (student_id, daily_target_minutes, weekly_target_minutes, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (student_id)
     DO UPDATE SET daily_target_minutes = EXCLUDED.daily_target_minutes,
                   weekly_target_minutes = EXCLUDED.weekly_target_minutes,
                   updated_at = NOW()
     RETURNING daily_target_minutes, weekly_target_minutes, updated_at`,
    [studentId, input.dailyTargetMinutes, input.weeklyTargetMinutes],
  );
  return {
    dailyTargetMinutes: res.rows[0].daily_target_minutes,
    weeklyTargetMinutes: res.rows[0].weekly_target_minutes,
    updatedAt: res.rows[0].updated_at.toISOString(),
  };
}

export async function addCustomFocusCourse(
  pool: pg.Pool,
  studentId: string,
  input: { courseCode: string; courseName: string; creditValue: number; semesterLabel?: string },
): Promise<FocusCourseOption> {
  const code = input.courseCode.trim().toUpperCase();
  const semesterLabel = input.semesterLabel?.trim() || getCurrentSemesterLabel();
  const res = await pool.query<{
    course_code: string;
    course_name: string;
    credit_value: string;
    semester_label: string;
  }>(
    `INSERT INTO focus_courses (id, student_id, course_code, course_name, credit_value, semester_label)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (student_id, course_code)
     DO UPDATE SET course_name = EXCLUDED.course_name,
                   credit_value = EXCLUDED.credit_value,
                   semester_label = EXCLUDED.semester_label
     RETURNING course_code, course_name, credit_value, semester_label`,
    [crypto.randomUUID(), studentId, code, input.courseName.trim(), input.creditValue, semesterLabel],
  );
  const row = res.rows[0];
  return {
    courseCode: row.course_code,
    courseName: row.course_name,
    creditValue: Number(row.credit_value),
    source: 'custom',
    semesterLabel: row.semester_label,
    grade: null,
    mark: null,
    percentMark: null,
    earnsCredit: null,
    excluded: false,
  };
}

export async function setFocusCourseExcluded(
  pool: pg.Pool,
  studentId: string,
  courseCode: string,
  excluded: boolean,
): Promise<{ courseCode: string; excluded: boolean }> {
  const code = courseCode.trim().toUpperCase();
  if (excluded) {
    await pool.query(
      `INSERT INTO focus_excluded_courses (student_id, course_code)
       VALUES ($1, $2)
       ON CONFLICT (student_id, course_code) DO NOTHING`,
      [studentId, code],
    );
  } else {
    await pool.query(
      `DELETE FROM focus_excluded_courses
       WHERE student_id = $1 AND course_code = $2`,
      [studentId, code],
    );
  }
  return { courseCode: code, excluded };
}

export async function listFocusCoursesForStudent(
  pool: pg.Pool,
  studentId: string,
): Promise<FocusCourseOption[]> {
  const [resultGradesRes, customCoursesRes, excludedRes] = await Promise.all([
    pool.query<{
      course_code: string;
      course_name: string;
      credit_value: string;
      mark: string | null;
      grade: string;
      academic_year: string;
      semester: string;
      scale_id: string | null;
      scale_name: string | null;
      scale_type: 'numeric' | 'letter' | null;
      scale_max_score: string | null;
      scale_letter_grades: string[] | null;
      scale_grade_points: Record<string, unknown> | null;
      scale_grade_earns_credit: Record<string, unknown> | null;
      created_at: Date;
    }>(
      `SELECT
         g.course_code,
         g.course_name,
         g.credit_value,
         g.mark,
         g.grade,
         r.academic_year,
         r.semester,
         COALESCE(assigned_g.id, snap_g.id) AS scale_id,
         COALESCE(assigned_g.name, snap_g.name) AS scale_name,
         COALESCE(assigned_g.scale_type, snap_g.scale_type) AS scale_type,
         COALESCE(assigned_g.max_score, snap_g.max_score) AS scale_max_score,
         COALESCE(assigned_g.letter_grades, snap_g.letter_grades) AS scale_letter_grades,
         COALESCE(assigned_g.grade_points, snap_g.grade_points) AS scale_grade_points,
         COALESCE(assigned_g.grade_earns_credit, snap_g.grade_earns_credit) AS scale_grade_earns_credit,
         g.created_at
       FROM result_grades g
       JOIN academic_results r ON r.id = g.result_id
       LEFT JOIN grading_scales snap_g ON snap_g.id = r.grading_scale_id
       LEFT JOIN student_grading_scales sgs ON sgs.student_id = r.student_id
       LEFT JOIN grading_scales assigned_g ON assigned_g.id = sgs.grading_scale_id
       WHERE r.student_id = $1 AND r.deleted_at IS NULL
       ORDER BY r.academic_year ASC,
                CASE
                  WHEN LOWER(r.semester) ~ '(first|1|i|one)' THEN 1
                  WHEN LOWER(r.semester) ~ '(second|2|ii|two)' THEN 2
                  ELSE 3
                END ASC,
                CASE WHEN r.result_kind = 'resit' THEN 1 ELSE 0 END ASC,
                r.created_at ASC,
                g.created_at ASC`,
      [studentId],
    ),
    pool.query<{
      course_code: string;
      course_name: string;
      credit_value: string;
      semester_label: string;
    }>(
      `SELECT course_code, course_name, credit_value, semester_label
       FROM focus_courses
       WHERE student_id = $1
       ORDER BY course_code ASC`,
      [studentId],
    ),
    pool.query<{ course_code: string }>(
      `SELECT course_code
       FROM focus_excluded_courses
       WHERE student_id = $1`,
      [studentId],
    ),
  ]);

  const excludedCodes = new Set(excludedRes.rows.map((r) => r.course_code.trim().toUpperCase()));

  const map = new Map<string, FocusCourseOption>();
  // Latest grade entry wins per course code
  for (const row of resultGradesRes.rows) {
    const code = row.course_code.trim().toUpperCase();
    const mark = row.mark !== null ? Number(row.mark) : null;
    const maxScore = row.scale_max_score !== null ? Number(row.scale_max_score) : null;
    const percentMark =
      mark !== null && maxScore !== null && maxScore > 0 ? Number(((mark / maxScore) * 100).toFixed(2)) : null;

    let earnsCredit: boolean | null = null;
    if (row.scale_id) {
      const scaleCfg = {
        id: row.scale_id,
        name: row.scale_name ?? '',
        scaleType: row.scale_type ?? 'letter',
        maxScore,
        letterGrades: Array.isArray(row.scale_letter_grades) ? row.scale_letter_grades : [],
        gradePoints: normalizeGradePointMap(row.scale_grade_points),
        gradeEarnsCredit: normalizeEarnsCreditMap(row.scale_grade_earns_credit),
      };
      const gp = resolveGradePoint({ grade: row.grade, mark }, scaleCfg);
      earnsCredit = doesGradeEarnCredit({ grade: row.grade, mark }, scaleCfg, gp);
    }

    map.set(code, {
      courseCode: code,
      courseName: row.course_name,
      creditValue: Number(row.credit_value),
      source: 'result',
      semesterLabel: `${row.academic_year} · ${row.semester}`,
      grade: row.grade,
      mark,
      percentMark,
      earnsCredit,
      excluded: excludedCodes.has(code),
    });
  }

  for (const row of customCoursesRes.rows) {
    const code = row.course_code.trim().toUpperCase();
    if (!map.has(code)) {
      map.set(code, {
        courseCode: code,
        courseName: row.course_name,
        creditValue: Number(row.credit_value),
        source: 'custom',
        semesterLabel: row.semester_label,
        grade: null,
        mark: null,
        percentMark: null,
        earnsCredit: null,
        excluded: excludedCodes.has(code),
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => a.courseCode.localeCompare(b.courseCode));
}

export async function getStudentLiveStatuses(
  pool: pg.Pool,
  students: Array<{ id: string; displayName: string; username: string }>,
  nowMs: number = Date.now(),
): Promise<StudentLiveStatus[]> {
  if (students.length === 0) return [];
  const ids = students.map((s) => s.id);
  for (const id of ids) {
    await reconcileRunningSessions(pool, id, nowMs);
  }

  const activeRes = await pool.query<FocusSessionRow>(
    `SELECT id, student_id, course_code, course_name, credit_value, source, status,
            started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
            checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
     FROM focus_sessions
     WHERE student_id = ANY($1::uuid[])
       AND status IN ('running', 'paused')
       AND deleted_at IS NULL`,
    [ids],
  );

  const byStudent = new Map(activeRes.rows.map((r) => [r.student_id, r]));
  return students.map((s) => {
    const row = byStudent.get(s.id);
    if (!row) {
      return {
        studentId: s.id,
        displayName: s.displayName,
        username: s.username,
        status: 'idle' as const,
        courseCode: null,
        courseName: null,
        elapsedSeconds: 0,
        checkinPending: false,
        pauseReason: null,
        startedAt: null,
      };
    }
    const dto = toSessionDTO(row, nowMs);
    return {
      studentId: s.id,
      displayName: s.displayName,
      username: s.username,
      status: dto.status === 'running' ? ('studying' as const) : ('paused' as const),
      courseCode: dto.courseCode,
      courseName: dto.courseName,
      elapsedSeconds: dto.liveElapsedSeconds,
      checkinPending: dto.checkinPending,
      pauseReason: dto.pauseReason,
      startedAt: dto.startedAt,
    };
  });
}

export async function getStudentFocusReport(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
  rawViewYear?: string | null,
): Promise<StudentFocusReport> {
  const normViewYear = normalizeSelectableYear(rawViewYear);
  const yearBounds = normViewYear ? resolveYearDateBounds(normViewYear) : null;
  const isHistoricalSlice = Boolean(yearBounds && nowMs > yearBounds.endMs);

  if (!isHistoricalSlice) {
    await reconcileRunningSessions(pool, studentId, nowMs);
  }

  const [goals, courses, sessionsRes, deletedRes, appSettings] = await Promise.all([
    getFocusGoals(pool, studentId),
    listFocusCoursesForStudent(pool, studentId),
    yearBounds
      ? pool.query<FocusSessionRow>(
          `SELECT id, student_id, course_code, course_name, credit_value, source, status,
                  started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
                  checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
           FROM focus_sessions
           WHERE student_id = $1 AND deleted_at IS NULL
             AND started_at >= $2 AND started_at <= $3
           ORDER BY started_at DESC
           LIMIT 500`,
          [studentId, new Date(yearBounds.startMs), new Date(yearBounds.endMs)],
        )
      : pool.query<FocusSessionRow>(
          `SELECT id, student_id, course_code, course_name, credit_value, source, status,
                  started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
                  checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
           FROM focus_sessions
           WHERE student_id = $1 AND deleted_at IS NULL
           ORDER BY started_at DESC
           LIMIT 500`,
          [studentId],
        ),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM focus_sessions
       WHERE student_id = $1 AND deleted_at IS NOT NULL`,
      [studentId],
    ),
    getAppSettings(pool),
  ]);

  const effectiveNowMs = isHistoricalSlice && yearBounds ? yearBounds.endMs : nowMs;
  const dtos = sessionsRes.rows.map((r) => toSessionDTO(r, effectiveNowMs));
  const activeSession = isHistoricalSlice
    ? null
    : (dtos.find((d) => d.status === 'running' || d.status === 'paused') ?? null);

  let lastNotice: StudentFocusReport['lastNotice'] = null;
  if (!isHistoricalSlice) {
    if (activeSession?.status === 'paused' && activeSession.pauseReason === 'checkin_timeout') {
      lastNotice = {
        code: 'checkin_timeout',
        message: 'Session was auto-paused because "Still studying?" went unanswered for 5 minutes. Time was counted only up to the prompt.',
        at: activeSession.startedAt,
      };
    } else {
      const latestAutoStopped = dtos.find((d) => d.status === 'completed' && d.endReason === 'auto_3h');
      if (latestAutoStopped && latestAutoStopped.endedAt) {
        const ageMs = nowMs - new Date(latestAutoStopped.endedAt).getTime();
        if (ageMs >= 0 && ageMs < 24 * 60 * 60 * 1000 && !activeSession) {
          lastNotice = {
            code: 'auto_3h',
            message: `Previous session on ${latestAutoStopped.courseCode} auto-stopped at the 3-hour limit.`,
            at: latestAutoStopped.endedAt,
          };
        }
      }
    }
  }

  const report = aggregateFocusReports(
    dtos.map((d) => ({
      courseCode: d.courseCode,
      courseName: d.courseName,
      startedAtMs: new Date(d.startedAt).getTime(),
      countedSeconds: d.liveElapsedSeconds,
    })),
    effectiveNowMs,
  );

  const weekByCode = new Map(report.courses.map((c) => [c.courseCode, c.weekSeconds]));
  const { suggestions, summary: suggestionSummary } = computeSuggestedWeeklyHours(
    courses.map((c) => ({
      courseCode: c.courseCode,
      courseName: c.courseName,
      creditValue: c.creditValue,
      grade: c.grade,
      percentMark: c.percentMark,
      earnsCredit: c.earnsCredit,
      currentWeekSeconds: weekByCode.get(c.courseCode) ?? 0,
      excluded: c.excluded,
    })),
    goals.weeklyTargetMinutes,
    appSettings.maxWeeklyStudyHours,
  );

  return {
    studentId,
    timezone: FOCUS_TIMEZONE,
    serverNow: new Date(effectiveNowMs).toISOString(),
    goals,
    activeSession,
    lastNotice,
    courses,
    report,
    suggestions,
    suggestionSummary,
    recentSessions: dtos.slice(0, 30),
    deletedSessionCount: Number.parseInt(deletedRes.rows[0]?.count ?? '0', 10) || 0,
  };
}

export async function startFocusSession(
  pool: pg.Pool,
  studentId: string,
  input: { courseCode: string; courseName: string; creditValue: number; source: FocusCourseSource },
  nowMs: number = Date.now(),
): Promise<FocusSessionDTO> {
  await reconcileRunningSessions(pool, studentId, nowMs);

  const nowDate = new Date(nowMs);
  const id = crypto.randomUUID();
  const code = input.courseCode.trim().toUpperCase();

  const res = await pool.query<FocusSessionRow>(
    `INSERT INTO focus_sessions (
       id, student_id, course_code, course_name, credit_value, source, status,
       started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
       checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
     ) VALUES (
       $1, $2, $3, $4, $5, $6, 'running',
       $7, $7, 0, $7,
       NULL, NULL, NULL, NULL, 0
     )
     RETURNING id, student_id, course_code, course_name, credit_value, source, status,
               started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
               checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds`,
    [id, studentId, code, input.courseName.trim(), input.creditValue, input.source, nowDate],
  );
  await openFocusSegment(pool, id, studentId, nowDate);
  return toSessionDTO(res.rows[0], nowMs);
}

async function getOwnedSession(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
): Promise<FocusSessionRow | null> {
  const res = await pool.query<FocusSessionRow>(
    `SELECT id, student_id, course_code, course_name, credit_value, source, status,
            started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
            checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
     FROM focus_sessions
     WHERE id = $1 AND student_id = $2 AND deleted_at IS NULL`,
    [sessionId, studentId],
  );
  return res.rows[0] ?? null;
}

export async function pauseFocusSession(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<{ session: FocusSessionDTO; autoEvent: 'auto_3h' | 'checkin_timeout' | null } | null> {
  await reconcileRunningSessions(pool, studentId, nowMs);
  const row = await getOwnedSession(pool, sessionId, studentId);
  if (!row) return null;
  if (row.status === 'completed') {
    return { session: toSessionDTO(row, nowMs), autoEvent: row.end_reason === 'auto_3h' ? 'auto_3h' : null };
  }
  if (row.status === 'paused') {
    return {
      session: toSessionDTO(row, nowMs),
      autoEvent: row.pause_reason === 'checkin_timeout' ? 'checkin_timeout' : null,
    };
  }

  const banked = computeBankedSecondsOnAction(rowToStateInput(row), nowMs);
  const isCapped = banked.cappedBy3h;
  const updateRes = await pool.query<FocusSessionRow>(
    `UPDATE focus_sessions
     SET status = $1,
         accumulated_seconds = $2,
         duration_seconds = $2,
         last_resumed_at = NULL,
         checkin_prompted_at = NULL,
         pause_reason = $3,
         ended_at = $4,
         end_reason = $5,
         updated_at = NOW()
     WHERE id = $6 AND student_id = $7 AND deleted_at IS NULL
     RETURNING id, student_id, course_code, course_name, credit_value, source, status,
               started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
               checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds`,
    [
      isCapped ? 'completed' : 'paused',
      banked.accumulatedSeconds,
      isCapped ? null : 'manual',
      isCapped ? new Date(banked.endedAtMs) : null,
      isCapped ? 'auto_3h' : null,
      sessionId,
      studentId,
    ],
  );
  await closeOpenFocusSegment(
    pool,
    sessionId,
    studentId,
    row.last_resumed_at,
    new Date(banked.endedAtMs),
    isCapped ? 'auto_3h' : 'manual_pause',
  );
  return {
    session: toSessionDTO(updateRes.rows[0], nowMs),
    autoEvent: isCapped ? 'auto_3h' : null,
  };
}

export async function resumeFocusSession(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<FocusSessionDTO | null> {
  await reconcileRunningSessions(pool, studentId, nowMs);
  const row = await getOwnedSession(pool, sessionId, studentId);
  if (!row) return null;
  if (row.status === 'running' || row.status === 'completed') {
    return toSessionDTO(row, nowMs);
  }
  if (row.accumulated_seconds >= MAX_SESSION_SECONDS) {
    return toSessionDTO(row, nowMs);
  }

  const nowDate = new Date(nowMs);
  const updateRes = await pool.query<FocusSessionRow>(
    `UPDATE focus_sessions
     SET status = 'running',
         last_resumed_at = $1,
         last_checkin_at = $1,
         checkin_prompted_at = NULL,
         pause_reason = NULL,
         updated_at = NOW()
     WHERE id = $2 AND student_id = $3 AND status = 'paused' AND deleted_at IS NULL
     RETURNING id, student_id, course_code, course_name, credit_value, source, status,
               started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
               checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds`,
    [nowDate, sessionId, studentId],
  );
  if (updateRes.rows[0]) {
    await openFocusSegment(pool, sessionId, studentId, nowDate);
  }
  return toSessionDTO(updateRes.rows[0], nowMs);
}

export async function confirmFocusCheckin(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<{ session: FocusSessionDTO; timedOut: boolean } | null> {
  await reconcileRunningSessions(pool, studentId, nowMs);
  const row = await getOwnedSession(pool, sessionId, studentId);
  if (!row) return null;
  if (row.status !== 'running') {
    return {
      session: toSessionDTO(row, nowMs),
      timedOut: row.pause_reason === 'checkin_timeout',
    };
  }

  const nowDate = new Date(nowMs);
  const updateRes = await pool.query<FocusSessionRow>(
    `UPDATE focus_sessions
     SET last_checkin_at = $1,
         checkin_prompted_at = NULL,
         updated_at = NOW()
     WHERE id = $2 AND student_id = $3 AND status = 'running' AND deleted_at IS NULL
     RETURNING id, student_id, course_code, course_name, credit_value, source, status,
               started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
               checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds`,
    [nowDate, sessionId, studentId],
  );
  return { session: toSessionDTO(updateRes.rows[0], nowMs), timedOut: false };
}

export async function stopFocusSession(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<{ session: FocusSessionDTO; autoStopped: boolean } | null> {
  await reconcileRunningSessions(pool, studentId, nowMs);
  const row = await getOwnedSession(pool, sessionId, studentId);
  if (!row) return null;
  if (row.status === 'completed') {
    return { session: toSessionDTO(row, nowMs), autoStopped: row.end_reason === 'auto_3h' };
  }

  const banked = computeBankedSecondsOnAction(rowToStateInput(row), nowMs);
  const updateRes = await pool.query<FocusSessionRow>(
    `UPDATE focus_sessions
     SET status = 'completed',
         accumulated_seconds = $1,
         duration_seconds = $1,
         last_resumed_at = NULL,
         checkin_prompted_at = NULL,
         pause_reason = NULL,
         ended_at = $2,
         end_reason = $3,
         updated_at = NOW()
     WHERE id = $4 AND student_id = $5 AND deleted_at IS NULL
     RETURNING id, student_id, course_code, course_name, credit_value, source, status,
               started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
               checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds`,
    [
      banked.accumulatedSeconds,
      new Date(banked.endedAtMs),
      banked.cappedBy3h ? 'auto_3h' : 'manual',
      sessionId,
      studentId,
    ],
  );
  if (row.status === 'running') {
    await closeOpenFocusSegment(
      pool,
      sessionId,
      studentId,
      row.last_resumed_at,
      new Date(banked.endedAtMs),
      banked.cappedBy3h ? 'auto_3h' : 'manual_stop',
    );
  }
  return {
    session: toSessionDTO(updateRes.rows[0], nowMs),
    autoStopped: banked.cappedBy3h,
  };
}

export async function softDeleteFocusSession(
  pool: pg.Pool,
  sessionId: string,
  studentId: string,
): Promise<{ courseCode: string; durationSeconds: number; startedAt: string; status: FocusSessionStatus } | null> {
  const res = await pool.query<FocusSessionRow>(
    `UPDATE focus_sessions
     SET deleted_at = NOW(),
         deleted_by = $2,
         updated_at = NOW()
     WHERE id = $1 AND student_id = $2 AND deleted_at IS NULL
     RETURNING id, student_id, course_code, course_name, credit_value, source, status,
               started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
               checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds`,
    [sessionId, studentId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    courseCode: row.course_code,
    durationSeconds: row.status === 'completed' ? row.duration_seconds : row.accumulated_seconds,
    startedAt: row.started_at.toISOString(),
    status: row.status,
  };
}
