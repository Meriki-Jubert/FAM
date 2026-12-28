import crypto from 'node:crypto';
import type pg from 'pg';
import { FOCUS_TIMEZONE, formatDoualaDateKey } from '../focus/doualaTime.js';
import { reconcileRunningSessions } from '../focus/focus.service.js';
import { reconcileTimerState, type FocusSessionStateInput } from '../focus/timerEngine.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import {
  buildSemesterWrappedCards,
  canonicalSemesterName,
  getDaysUntilUnlock,
  getWrappedPeriodBounds,
  isWrappedUnlocked,
  matchWrappedSemesterStrict,
  normalizeAcademicYearKey,
  type WrappedCardDTO,
  type WrappedSessionInput,
} from './wrappedEngine.js';

export interface WrappedPeriodDTO {
  id: string;
  studentId: string;
  studentName: string;
  label: string;
  startDate: string;
  endDate: string;
  academicYear: string | null;
  semesterName: string | null;
  unlocked: boolean;
  daysUntilUnlock: number;
  createdAt: string;
  updatedAt: string;
}

export interface WrappedReportDTO {
  period: WrappedPeriodDTO;
  timezone: string;
  unlocked: boolean;
  isPreview: boolean;
  hasAnyData: boolean;
  cards: WrappedCardDTO[];
}

function toDateKey(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const y = value.getUTCFullYear();
  const m = String(value.getUTCMonth() + 1).padStart(2, '0');
  const d = String(value.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface PeriodRow {
  id: string;
  student_id: string;
  student_name: string;
  label: string;
  start_date: Date | string;
  end_date: Date | string;
  academic_year: string | null;
  semester_name: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapPeriodRow(row: PeriodRow, nowMs: number): WrappedPeriodDTO {
  const startDate = toDateKey(row.start_date);
  const endDate = toDateKey(row.end_date);
  return {
    id: row.id,
    studentId: row.student_id,
    studentName: row.student_name,
    label: row.label,
    startDate,
    endDate,
    academicYear: normalizeAcademicYearKey(row.academic_year),
    semesterName: canonicalSemesterName(row.semester_name) ?? row.semester_name,
    unlocked: isWrappedUnlocked(endDate, nowMs),
    daysUntilUnlock: getDaysUntilUnlock(endDate, nowMs),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listWrappedPeriodsForStudent(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<WrappedPeriodDTO[]> {
  const res = await pool.query<PeriodRow>(
    `SELECT p.id, p.student_id, u.display_name AS student_name, p.label,
            p.start_date, p.end_date, p.academic_year, p.semester_name,
            p.created_at, p.updated_at
     FROM semester_wrapped_periods p
     JOIN users u ON u.id = p.student_id
     WHERE p.student_id = $1
     ORDER BY p.end_date DESC, p.start_date DESC`,
    [studentId],
  );
  return res.rows.map((r) => mapPeriodRow(r, nowMs));
}

export async function getWrappedPeriodById(
  pool: pg.Pool,
  periodId: string,
  nowMs: number = Date.now(),
): Promise<WrappedPeriodDTO | null> {
  const res = await pool.query<PeriodRow>(
    `SELECT p.id, p.student_id, u.display_name AS student_name, p.label,
            p.start_date, p.end_date, p.academic_year, p.semester_name,
            p.created_at, p.updated_at
     FROM semester_wrapped_periods p
     JOIN users u ON u.id = p.student_id
     WHERE p.id = $1`,
    [periodId],
  );
  if (res.rows.length === 0) return null;
  return mapPeriodRow(res.rows[0], nowMs);
}

export async function listWrappedAvailableAcademicYears(
  pool: pg.Pool,
  studentId: string,
  periods: WrappedPeriodDTO[],
): Promise<string[]> {
  const [profileRes, resultsRes] = await Promise.all([
    pool.query<{ academic_year: string | null }>(
      `SELECT academic_year FROM student_academic_profiles WHERE student_id = $1 LIMIT 1`,
      [studentId],
    ),
    pool.query<{ academic_year: string }>(
      `SELECT DISTINCT academic_year
       FROM academic_results
       WHERE student_id = $1 AND deleted_at IS NULL`,
      [studentId],
    ),
  ]);

  const years = new Set<string>();
  for (const p of periods) {
    const norm = normalizeAcademicYearKey(p.academicYear);
    if (norm) years.add(norm);
  }
  const profYear = normalizeAcademicYearKey(profileRes.rows[0]?.academic_year);
  if (profYear) years.add(profYear);
  for (const row of resultsRes.rows) {
    const norm = normalizeAcademicYearKey(row.academic_year);
    if (norm) years.add(norm);
  }

  return Array.from(years).sort((a, b) => {
    const sa = Number((/^(\d{4})/.exec(a) ?? [])[1] ?? 0);
    const sb = Number((/^(\d{4})/.exec(b) ?? [])[1] ?? 0);
    return sb - sa;
  });
}

export async function syncAcademicTermDatesToWrapped(
  pool: pg.Pool,
  input: {
    studentId: string;
    academicYear: string | null | undefined;
    semester: string | null | undefined;
    startDate: string | null | undefined;
    endDate: string | null | undefined;
    actorUserId: string;
    overwriteExisting: boolean;
  },
  nowMs: number = Date.now(),
): Promise<WrappedPeriodDTO | null> {
  const normYear = normalizeAcademicYearKey(input.academicYear);
  const normSem = canonicalSemesterName(input.semester);
  const startDate = input.startDate?.trim() || '';
  const endDate = input.endDate?.trim() || '';
  if (!normYear || !normSem || !startDate || !endDate) {
    return null;
  }

  // Validate date format & endDate >= startDate cleanly
  try {
    getWrappedPeriodBounds(startDate, endDate);
  } catch {
    return null;
  }

  const existing = await listWrappedPeriodsForStudent(pool, input.studentId, nowMs);
  const match = existing.find(
    (p) =>
      normalizeAcademicYearKey(p.academicYear) === normYear &&
      canonicalSemesterName(p.semesterName) === normSem,
  );

  if (match) {
    if (!input.overwriteExisting) {
      return match;
    }
    if (match.startDate === startDate && match.endDate === endDate) {
      return match;
    }
    return updateWrappedPeriod(
      pool,
      match.id,
      {
        startDate,
        endDate,
        academicYear: normYear,
        semesterName: normSem,
      },
      nowMs,
    );
  }

  return createWrappedPeriod(
    pool,
    {
      studentId: input.studentId,
      label: `${normSem} · ${normYear}`,
      startDate,
      endDate,
      academicYear: normYear,
      semesterName: normSem,
      createdBy: input.actorUserId,
    },
    nowMs,
  );
}

export async function createWrappedPeriod(
  pool: pg.Pool,
  input: {
    studentId: string;
    label: string;
    startDate: string;
    endDate: string;
    academicYear?: string | null;
    semesterName?: string | null;
    createdBy: string;
  },
  nowMs: number = Date.now(),
): Promise<WrappedPeriodDTO> {
  // Validate date range using Africa/Douala bounds helper
  getWrappedPeriodBounds(input.startDate, input.endDate);

  const normYear = normalizeAcademicYearKey(input.academicYear);
  const normSem = canonicalSemesterName(input.semesterName);
  if (normYear && normSem) {
    const existing = await listWrappedPeriodsForStudent(pool, input.studentId, nowMs);
    const conflict = existing.find(
      (p) =>
        normalizeAcademicYearKey(p.academicYear) === normYear &&
        canonicalSemesterName(p.semesterName) === normSem,
    );
    if (conflict) {
      const err = new Error(
        `A period for ${normYear} · ${normSem} already exists. Edit that semester instead.`,
      ) as Error & { code?: string };
      err.code = 'DUPLICATE_PERIOD';
      throw err;
    }
  }

  const label =
    input.label.trim() ||
    (normYear && normSem ? `${normSem} · ${normYear}` : 'Semester');

  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO semester_wrapped_periods (
       id, student_id, label, start_date, end_date, academic_year, semester_name, created_by
     ) VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8)`,
    [
      id,
      input.studentId,
      label,
      input.startDate,
      input.endDate,
      normYear,
      normSem ?? (input.semesterName?.trim() || null),
      input.createdBy,
    ],
  );
  return (await getWrappedPeriodById(pool, id, nowMs))!;
}

export async function updateWrappedPeriod(
  pool: pg.Pool,
  periodId: string,
  patch: {
    label?: string;
    startDate?: string;
    endDate?: string;
    academicYear?: string | null;
    semesterName?: string | null;
  },
  nowMs: number = Date.now(),
): Promise<WrappedPeriodDTO | null> {
  const existing = await getWrappedPeriodById(pool, periodId, nowMs);
  if (!existing) return null;

  const nextStart = patch.startDate ?? existing.startDate;
  const nextEnd = patch.endDate ?? existing.endDate;
  getWrappedPeriodBounds(nextStart, nextEnd);

  const nextYear =
    patch.academicYear !== undefined
      ? normalizeAcademicYearKey(patch.academicYear)
      : existing.academicYear;
  const nextSem =
    patch.semesterName !== undefined
      ? canonicalSemesterName(patch.semesterName) ?? (patch.semesterName?.trim() || null)
      : existing.semesterName;

  if (nextYear && nextSem) {
    const normNextSem = canonicalSemesterName(nextSem);
    if (normNextSem) {
      const others = await listWrappedPeriodsForStudent(pool, existing.studentId, nowMs);
      const conflict = others.find(
        (p) =>
          p.id !== periodId &&
          normalizeAcademicYearKey(p.academicYear) === nextYear &&
          canonicalSemesterName(p.semesterName) === normNextSem,
      );
      if (conflict) {
        const err = new Error(
          `Another period for ${nextYear} · ${normNextSem} already exists.`,
        ) as Error & { code?: string };
        err.code = 'DUPLICATE_PERIOD';
        throw err;
      }
    }
  }

  await pool.query(
    `UPDATE semester_wrapped_periods
     SET label = $2,
         start_date = $3::date,
         end_date = $4::date,
         academic_year = $5,
         semester_name = $6,
         updated_at = NOW()
     WHERE id = $1`,
    [
      periodId,
      (patch.label ?? existing.label).trim(),
      nextStart,
      nextEnd,
      nextYear,
      nextSem,
    ],
  );
  return getWrappedPeriodById(pool, periodId, nowMs);
}

export async function deleteWrappedPeriod(pool: pg.Pool, periodId: string): Promise<boolean> {
  const res = await pool.query(`DELETE FROM semester_wrapped_periods WHERE id = $1`, [periodId]);
  return (res.rowCount ?? 0) > 0;
}

interface SessionDbRow {
  id: string;
  student_id: string;
  course_code: string;
  course_name: string;
  credit_value: string;
  source: 'result' | 'custom';
  status: 'running' | 'paused' | 'completed';
  started_at: Date;
  last_resumed_at: Date | null;
  accumulated_seconds: number;
  last_checkin_at: Date | null;
  checkin_prompted_at: Date | null;
  pause_reason: 'manual' | 'checkin_timeout' | null;
  ended_at: Date | null;
  end_reason: 'manual' | 'auto_3h' | null;
  duration_seconds: number;
}

interface SegmentDbRow {
  session_id: string;
  started_at: Date;
  ended_at: Date | null;
}

function toWrappedSessionInput(
  row: SessionDbRow,
  nowMs: number,
  rawSegments?: SegmentDbRow[],
): WrappedSessionInput {
  const state: FocusSessionStateInput = {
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
  const rec = reconcileTimerState(state, nowMs);
  const openCapMs =
    rec.status === 'running'
      ? nowMs
      : (rec.endedAtMs ?? rec.pausedAtMs ?? (row.last_resumed_at ? row.last_resumed_at.getTime() : nowMs));

  const segments =
    rawSegments && rawSegments.length > 0
      ? rawSegments
          .map((seg) => ({
            startedAtMs: seg.started_at.getTime(),
            endedAtMs: seg.ended_at ? seg.ended_at.getTime() : openCapMs,
          }))
          .filter((seg) => seg.endedAtMs > seg.startedAtMs)
      : undefined;

  return {
    id: row.id,
    studentId: row.student_id,
    courseCode: row.course_code,
    courseName: row.course_name,
    startedAtMs: row.started_at.getTime(),
    endedAtMs: rec.endedAtMs,
    countedSeconds: rec.liveElapsedSeconds,
    segments,
  };
}

// Semester matching is delegated to the pure matchWrappedSemesterStrict helper in wrappedEngine.ts.

export async function getWrappedReportForPeriod(
  pool: pg.Pool,
  period: WrappedPeriodDTO,
  options: { allowEarlyPreview: boolean; nowMs?: number },
): Promise<WrappedReportDTO> {
  const nowMs = options.nowMs ?? Date.now();
  const unlocked = isWrappedUnlocked(period.endDate, nowMs);

  // Strictly block early access for non-admins (server returns empty cards)
  if (!unlocked && !options.allowEarlyPreview) {
    return {
      period: { ...period, unlocked: false, daysUntilUnlock: getDaysUntilUnlock(period.endDate, nowMs) },
      timezone: FOCUS_TIMEZONE,
      unlocked: false,
      isPreview: false,
      hasAnyData: false,
      cards: [],
    };
  }

  await reconcileRunningSessions(pool, undefined, nowMs);
  const bounds = getWrappedPeriodBounds(period.startDate, period.endDate);

  const [sessionsRes, segmentsRes, goalRes, championsRes, gpaReport, verifiedDatesRes] =
    await Promise.all([
      pool.query<SessionDbRow>(
        `SELECT s.id, s.student_id, s.course_code, s.course_name, s.credit_value, s.source, s.status,
                s.started_at, s.last_resumed_at, s.accumulated_seconds, s.last_checkin_at,
                s.checkin_prompted_at, s.pause_reason, s.ended_at, s.end_reason, s.duration_seconds
         FROM focus_sessions s
         JOIN users u ON u.id = s.student_id
         WHERE s.deleted_at IS NULL
           AND u.role = 'student'
           AND u.is_active = TRUE
           AND s.started_at < $2
           AND COALESCE(s.ended_at, NOW()) >= $1`,
        [new Date(bounds.startMs), new Date(bounds.endMs)],
      ),
      pool.query<SegmentDbRow>(
        `SELECT seg.session_id, seg.started_at, seg.ended_at
         FROM focus_session_segments seg
         JOIN focus_sessions s ON s.id = seg.session_id
         WHERE s.deleted_at IS NULL
           AND seg.started_at < $2
           AND COALESCE(seg.ended_at, NOW()) >= $1
         ORDER BY seg.started_at ASC`,
        [new Date(bounds.startMs), new Date(bounds.endMs)],
      ),
      pool.query<{ weekly_target_minutes: number }>(
        `SELECT weekly_target_minutes FROM focus_goals WHERE student_id = $1`,
        [period.studentId],
      ),
      pool.query<{ week_label: string; total_score: string; winner_student_ids: string[] }>(
        `SELECT week_label, total_score, winner_student_ids
         FROM league_weekly_champions
         WHERE week_start <= $2 AND week_end >= $1
         ORDER BY week_start ASC`,
        [period.startDate, period.endDate],
      ),
      getStudentGpaReport(pool, period.studentId).catch(() => null),
      pool.query<{ id: string; verified_at: Date | null }>(
        `SELECT id, verified_at
         FROM academic_results
         WHERE student_id = $1 AND deleted_at IS NULL AND status = 'verified'`,
        [period.studentId],
      ),
    ]);

  const segmentsBySession = new Map<string, SegmentDbRow[]>();
  for (const seg of segmentsRes.rows) {
    const list = segmentsBySession.get(seg.session_id) ?? [];
    list.push(seg);
    segmentsBySession.set(seg.session_id, list);
  }

  const allFamilySessions: WrappedSessionInput[] = sessionsRes.rows.map((row) =>
    toWrappedSessionInput(row, nowMs, segmentsBySession.get(row.id)),
  );
  const studentSessions = allFamilySessions.filter((s) => s.studentId === period.studentId);

  const crownsWon = championsRes.rows
    .filter((c) => Array.isArray(c.winner_student_ids) && c.winner_student_ids.includes(period.studentId))
    .map((c) => ({ weekLabel: c.week_label, totalScore: Number(c.total_score) }));

  const verifiedAtByResultId = new Map<string, number>();
  for (const row of verifiedDatesRes.rows) {
    if (row.verified_at) {
      verifiedAtByResultId.set(row.id, row.verified_at.getTime());
    }
  }

  const gpaMatches = gpaReport
    ? matchWrappedSemesterStrict(gpaReport.reports as unknown as Parameters<typeof matchWrappedSemesterStrict>[0], period, verifiedAtByResultId)
    : { matchedSemester: null, previousSemester: null, priorCourseAttempts: [], passedResitCount: 0 };

  const weeklyTargetMinutes = goalRes.rows[0]?.weekly_target_minutes ?? 600;

  const built = buildSemesterWrappedCards({
    studentId: period.studentId,
    studentName: period.studentName,
    periodLabel: period.label,
    startDate: period.startDate,
    endDate: period.endDate,
    studentSessions,
    allFamilySessions,
    weeklyTargetMinutes,
    crownsWon,
    matchedSemester: gpaMatches.matchedSemester,
    previousSemester: gpaMatches.previousSemester,
    priorCourseAttempts: gpaMatches.priorCourseAttempts,
    passedResitCount: gpaMatches.passedResitCount,
  });

  return {
    period: {
      ...period,
      unlocked,
      daysUntilUnlock: getDaysUntilUnlock(period.endDate, nowMs),
    },
    timezone: FOCUS_TIMEZONE,
    unlocked,
    isPreview: !unlocked && options.allowEarlyPreview,
    hasAnyData: built.hasAnyData,
    cards: built.cards,
  };
}

export function getTodayDoualaDateKey(nowMs: number = Date.now()): string {
  return formatDoualaDateKey(nowMs);
}
