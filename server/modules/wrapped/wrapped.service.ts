import crypto from 'node:crypto';
import type pg from 'pg';
import { FOCUS_TIMEZONE, formatDoualaDateKey } from '../focus/doualaTime.js';
import { reconcileTimerState, type FocusSessionStateInput } from '../focus/timerEngine.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import {
  buildSemesterWrappedCards,
  buildYearlyWrappedCards,
  canonicalSemesterName,
  compareAcademicTerms,
  evaluateYearlyWrappedUnlock,
  formatDateRangeLabel,
  getDaysUntilUnlock,
  getWrappedPeriodBounds,
  isWrappedUnlocked,
  matchWrappedSemesterStrict,
  normalizeAcademicYearKey,
  type WrappedCardDTO,
  type WrappedGpaReportLike,
  type WrappedQuizSummary,
  type WrappedQuizTopicFixed,
  type WrappedResitComeback,
  type WrappedSessionInput,
  type YearlyWrappedUnlockResult,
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

export interface YearlyWrappedReportDTO {
  academicYear: string;
  studentId: string;
  studentName: string;
  dateRangeLabel: string | null;
  timezone: string;
  unlocked: boolean;
  isPreview: boolean;
  hasAnyData: boolean;
  unlockStatus: YearlyWrappedUnlockResult;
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

interface GpaResitWithAttempts {
  courseCode: string;
  courseName: string;
  kind?: 'resit' | 'carry_over';
  effectiveStatus: string;
  attempts?: Array<{
    academicYear: string;
    semester: string;
    semesterLabel: string;
    grade: string;
    earnsCredit: boolean;
  }>;
}

function extractResitComebacksForTerms(
  reports: Array<{ resits?: GpaResitWithAttempts[] }>,
  matchesPassTerm: (academicYear: string, semester: string) => boolean,
): { comebacks: WrappedResitComeback[]; clearedCodes: string[] } {
  const comebacks: WrappedResitComeback[] = [];
  const clearedSet = new Set<string>();
  const seenKey = new Set<string>();

  for (const rep of reports) {
    for (const r of rep.resits ?? []) {
      if (r.effectiveStatus !== 'passed') continue;
      const attempts = r.attempts ?? [];
      if (attempts.length < 2) continue;
      const failedAttempt = attempts.find((a) => !a.earnsCredit);
      const passAttempt = [...attempts].reverse().find((a) => a.earnsCredit);
      if (!failedAttempt || !passAttempt) continue;
      if (!matchesPassTerm(passAttempt.academicYear, passAttempt.semester)) continue;

      const code = r.courseCode.trim().toUpperCase();
      if (seenKey.has(code)) continue;
      seenKey.add(code);
      clearedSet.add(code);
      comebacks.push({
        courseCode: code,
        courseName: r.courseName,
        fromGrade: failedAttempt.grade,
        toGrade: passAttempt.grade,
        fromSemesterLabel: failedAttempt.semesterLabel,
        toSemesterLabel: passAttempt.semesterLabel,
        kind: r.kind,
      });
    }
  }

  return { comebacks, clearedCodes: Array.from(clearedSet) };
}

async function loadQuizHighlightsInBounds(
  pool: pg.Pool,
  studentId: string,
  startMs: number,
  endMs: number,
): Promise<{
  quizTopicsFixed: WrappedQuizTopicFixed[];
  quizSummary: WrappedQuizSummary | null;
}> {
  const [topicsRes, quizRes] = await Promise.all([
    pool.query<{
      course_code: string;
      topic: string;
      miss_count: number;
      resolved_at: Date;
    }>(
      `SELECT course_code, topic, miss_count, resolved_at
       FROM quiz_weak_topics
       WHERE student_id = $1
         AND resolved_at IS NOT NULL
         AND resolved_at >= $2
         AND resolved_at < $3
       ORDER BY resolved_at DESC`,
      [studentId, new Date(startMs), new Date(endMs)],
    ),
    pool.query<{
      completed_count: string;
      total_questions: string;
      total_correct: string;
    }>(
      `SELECT COUNT(*)::text AS completed_count,
              COALESCE(SUM(total_questions), 0)::text AS total_questions,
              COALESCE(SUM(COALESCE(score, 0)), 0)::text AS total_correct
       FROM quiz_sessions
       WHERE student_id = $1
         AND status = 'completed'
         AND COALESCE(completed_at, started_at) >= $2
         AND COALESCE(completed_at, started_at) < $3`,
      [studentId, new Date(startMs), new Date(endMs)],
    ),
  ]);

  const quizTopicsFixed: WrappedQuizTopicFixed[] = topicsRes.rows.map((row) => ({
    courseCode: (row.course_code ?? '').trim().toUpperCase(),
    topic: row.topic.trim(),
    resolvedAtMs: row.resolved_at.getTime(),
    previousMissCount: row.miss_count,
  }));

  const qr = quizRes.rows[0];
  const completedCount = qr ? Number.parseInt(qr.completed_count, 10) : 0;
  const totalQuestions = qr ? Number.parseInt(qr.total_questions, 10) : 0;
  const totalCorrect = qr ? Number.parseInt(qr.total_correct, 10) : 0;

  return {
    quizTopicsFixed,
    quizSummary:
      completedCount > 0 ? { completedCount, totalQuestions, totalCorrect } : null,
  };
}

async function computePreviousPeriodFocusStats(
  pool: pg.Pool,
  period: WrappedPeriodDTO,
  nowMs: number,
): Promise<{ previousSemesterFocusSeconds: number | null; previousSemesterActiveDays: number | null }> {
  const prevRes = await pool.query<PeriodRow>(
    `SELECT p.id, p.student_id, u.display_name AS student_name, p.label,
            p.start_date, p.end_date, p.academic_year, p.semester_name,
            p.created_at, p.updated_at
     FROM semester_wrapped_periods p
     JOIN users u ON u.id = p.student_id
     WHERE p.student_id = $1
       AND p.id <> $2
       AND p.end_date < $3::date
     ORDER BY p.end_date DESC
     LIMIT 1`,
    [period.studentId, period.id, period.startDate],
  );
  if (prevRes.rows.length === 0) {
    return { previousSemesterFocusSeconds: null, previousSemesterActiveDays: null };
  }
  const prev = mapPeriodRow(prevRes.rows[0], nowMs);
  const prevBounds = getWrappedPeriodBounds(prev.startDate, prev.endDate);
  const [sessionsRes, segmentsRes] = await Promise.all([
    pool.query<SessionDbRow>(
      `SELECT s.id, s.student_id, s.course_code, s.course_name, s.credit_value, s.source, s.status,
              s.started_at, s.last_resumed_at, s.accumulated_seconds, s.last_checkin_at,
              s.checkin_prompted_at, s.pause_reason, s.ended_at, s.end_reason, s.duration_seconds
       FROM focus_sessions s
       WHERE s.deleted_at IS NULL
         AND s.student_id = $1
         AND s.started_at < $3
         AND COALESCE(s.ended_at, NOW()) >= $2`,
      [period.studentId, new Date(prevBounds.startMs), new Date(prevBounds.endMs)],
    ),
    pool.query<SegmentDbRow>(
      `SELECT seg.session_id, seg.started_at, seg.ended_at
       FROM focus_session_segments seg
       JOIN focus_sessions s ON s.id = seg.session_id
       WHERE s.deleted_at IS NULL
         AND s.student_id = $1
         AND seg.started_at < $3
         AND COALESCE(seg.ended_at, NOW()) >= $2`,
      [period.studentId, new Date(prevBounds.startMs), new Date(prevBounds.endMs)],
    ),
  ]);

  const segMap = new Map<string, SegmentDbRow[]>();
  for (const seg of segmentsRes.rows) {
    const list = segMap.get(seg.session_id) ?? [];
    list.push(seg);
    segMap.set(seg.session_id, list);
  }

  let totalSec = 0;
  const days = new Set<string>();
  for (const row of sessionsRes.rows) {
    const s = toWrappedSessionInput(row, nowMs, segMap.get(row.id));
    if (s.countedSeconds <= 0) continue;
    const rawEnd = s.endedAtMs ?? s.startedAtMs + s.countedSeconds * 1000;
    let sec = 0;
    if (s.startedAtMs >= prevBounds.startMs && rawEnd <= prevBounds.endMs) {
      sec = Math.max(0, Math.floor(s.countedSeconds));
    } else if (s.segments && s.segments.length > 0) {
      for (const seg of s.segments) {
        const cs = Math.max(seg.startedAtMs, prevBounds.startMs);
        const ce = Math.min(seg.endedAtMs, prevBounds.endMs);
        if (ce > cs) sec += Math.floor((ce - cs) / 1000);
      }
      sec = Math.min(sec, Math.floor(s.countedSeconds));
    } else {
      const cs = Math.max(s.startedAtMs, prevBounds.startMs);
      const ce = Math.min(rawEnd, prevBounds.endMs);
      if (ce > cs) sec = Math.min(Math.floor((ce - cs) / 1000), Math.floor(s.countedSeconds));
    }
    if (sec > 0) {
      totalSec += sec;
      days.add(formatDoualaDateKey(Math.max(s.startedAtMs, prevBounds.startMs)));
    }
  }

  return totalSec > 0
    ? { previousSemesterFocusSeconds: totalSec, previousSemesterActiveDays: days.size }
    : { previousSemesterFocusSeconds: null, previousSemesterActiveDays: null };
}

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

  const bounds = getWrappedPeriodBounds(period.startDate, period.endDate);

  const [
    sessionsRes,
    segmentsRes,
    goalRes,
    championsRes,
    gpaReport,
    verifiedDatesRes,
    quizHighlights,
    prevFocusStats,
  ] = await Promise.all([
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
    getStudentGpaReport(pool, period.studentId, {
      maxAcademicYear: normalizeAcademicYearKey(period.academicYear) ?? undefined,
    }).catch(() => null),
    pool.query<{ id: string; verified_at: Date | null }>(
      `SELECT id, verified_at
       FROM academic_results
       WHERE student_id = $1 AND deleted_at IS NULL AND status = 'verified'`,
      [period.studentId],
    ),
    loadQuizHighlightsInBounds(pool, period.studentId, bounds.startMs, bounds.endMs),
    computePreviousPeriodFocusStats(pool, period, nowMs),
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
    ? matchWrappedSemesterStrict(
        gpaReport.reports as unknown as WrappedGpaReportLike[],
        period,
        verifiedAtByResultId,
      )
    : { matchedSemester: null, previousSemester: null, priorCourseAttempts: [], passedResitCount: 0 };

  const targetYear = normalizeAcademicYearKey(period.academicYear);
  const targetSem = canonicalSemesterName(period.semesterName);
  const { comebacks: resitComebacks } = gpaReport
    ? extractResitComebacksForTerms(
        gpaReport.reports as unknown as Array<{ resits?: GpaResitWithAttempts[] }>,
        (yr, sem) =>
          targetYear && targetSem
            ? normalizeAcademicYearKey(yr) === targetYear && canonicalSemesterName(sem) === targetSem
            : Boolean(gpaMatches.matchedSemester) &&
              normalizeAcademicYearKey(yr) === normalizeAcademicYearKey(gpaMatches.matchedSemester!.academicYear) &&
              canonicalSemesterName(sem) === canonicalSemesterName(gpaMatches.matchedSemester!.semester),
      )
    : { comebacks: [] };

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
    resitComebacks,
    quizTopicsFixed: quizHighlights.quizTopicsFixed,
    quizSummary: quizHighlights.quizSummary,
    previousSemesterFocusSeconds: prevFocusStats.previousSemesterFocusSeconds,
    previousSemesterActiveDays: prevFocusStats.previousSemesterActiveDays,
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

/**
 * Builds Yearly Wrapped for a single academic year.
 * Strictly requires BOTH First Semester and Second Semester dates to have ended
 * AND BOTH to have verified graded results before unlocking.
 */
export async function getYearlyWrappedReport(
  pool: pg.Pool,
  studentId: string,
  academicYear: string,
  options: { allowEarlyPreview: boolean; nowMs?: number },
): Promise<YearlyWrappedReportDTO> {
  const nowMs = options.nowMs ?? Date.now();
  const normYear = normalizeAcademicYearKey(academicYear) ?? academicYear.trim();

  const [studentRes, allPeriods, gpaReport, verifiedDatesRes] = await Promise.all([
    pool.query<{ display_name: string }>(`SELECT display_name FROM users WHERE id = $1 LIMIT 1`, [
      studentId,
    ]),
    listWrappedPeriodsForStudent(pool, studentId, nowMs),
    getStudentGpaReport(pool, studentId, { maxAcademicYear: normYear }).catch(() => null),
    pool.query<{ id: string; verified_at: Date | null }>(
      `SELECT id, verified_at
       FROM academic_results
       WHERE student_id = $1 AND deleted_at IS NULL AND status = 'verified'`,
      [studentId],
    ),
  ]);

  const studentName = studentRes.rows[0]?.display_name ?? 'Student';
  const sem1Period =
    allPeriods.find(
      (p) =>
        normalizeAcademicYearKey(p.academicYear) === normYear &&
        canonicalSemesterName(p.semesterName) === 'First Semester',
    ) ?? null;
  const sem2Period =
    allPeriods.find(
      (p) =>
        normalizeAcademicYearKey(p.academicYear) === normYear &&
        canonicalSemesterName(p.semesterName) === 'Second Semester',
    ) ?? null;

  const verifiedAtByResultId = new Map<string, number>();
  for (const row of verifiedDatesRes.rows) {
    if (row.verified_at) {
      verifiedAtByResultId.set(row.id, row.verified_at.getTime());
    }
  }

  const reportsLike = (gpaReport?.reports ?? []) as unknown as WrappedGpaReportLike[];
  const sem1Match = matchWrappedSemesterStrict(
    reportsLike,
    {
      startDate: sem1Period?.startDate ?? '2000-01-01',
      endDate: sem1Period?.endDate ?? '2000-01-02',
      academicYear: normYear,
      semesterName: 'First Semester',
    },
    verifiedAtByResultId,
  );
  const sem2Match = matchWrappedSemesterStrict(
    reportsLike,
    {
      startDate: sem2Period?.startDate ?? '2000-01-01',
      endDate: sem2Period?.endDate ?? '2000-01-02',
      academicYear: normYear,
      semesterName: 'Second Semester',
    },
    verifiedAtByResultId,
  );

  const hasSem1Verified = Boolean(
    sem1Match.matchedSemester &&
      (sem1Match.matchedSemester.courses.length > 0 || sem1Match.matchedSemester.gpa !== null),
  );
  const hasSem2Verified = Boolean(
    sem2Match.matchedSemester &&
      (sem2Match.matchedSemester.courses.length > 0 || sem2Match.matchedSemester.gpa !== null),
  );

  const unlockStatus = evaluateYearlyWrappedUnlock({
    academicYear: normYear,
    sem1Period,
    sem2Period,
    hasSem1VerifiedResults: hasSem1Verified,
    hasSem2VerifiedResults: hasSem2Verified,
    nowMs,
  });

  const dateRangeLabel =
    sem1Period && sem2Period
      ? formatDateRangeLabel(
          sem1Period.startDate <= sem2Period.startDate ? sem1Period.startDate : sem2Period.startDate,
          sem1Period.endDate >= sem2Period.endDate ? sem1Period.endDate : sem2Period.endDate,
        )
      : null;

  if (!unlockStatus.unlocked && !options.allowEarlyPreview) {
    return {
      academicYear: normYear,
      studentId,
      studentName,
      dateRangeLabel,
      timezone: FOCUS_TIMEZONE,
      unlocked: false,
      isPreview: false,
      hasAnyData: false,
      unlockStatus,
      cards: [],
    };
  }

  if (!sem1Period || !sem2Period) {
    return {
      academicYear: normYear,
      studentId,
      studentName,
      dateRangeLabel,
      timezone: FOCUS_TIMEZONE,
      unlocked: unlockStatus.unlocked,
      isPreview: !unlockStatus.unlocked && options.allowEarlyPreview,
      hasAnyData: false,
      unlockStatus,
      cards: [],
    };
  }

  const sem1Bounds = getWrappedPeriodBounds(sem1Period.startDate, sem1Period.endDate);
  const sem2Bounds = getWrappedPeriodBounds(sem2Period.startDate, sem2Period.endDate);
  const overallStartDate =
    sem1Period.startDate <= sem2Period.startDate ? sem1Period.startDate : sem2Period.startDate;
  const overallEndDate =
    sem1Period.endDate >= sem2Period.endDate ? sem1Period.endDate : sem2Period.endDate;
  const overallBounds = getWrappedPeriodBounds(overallStartDate, overallEndDate);

  const [sessionsRes, segmentsRes, goalRes, championsRes, quizHighlights] = await Promise.all([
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
      [new Date(overallBounds.startMs), new Date(overallBounds.endMs)],
    ),
    pool.query<SegmentDbRow>(
      `SELECT seg.session_id, seg.started_at, seg.ended_at
       FROM focus_session_segments seg
       JOIN focus_sessions s ON s.id = seg.session_id
       WHERE s.deleted_at IS NULL
         AND seg.started_at < $2
         AND COALESCE(seg.ended_at, NOW()) >= $1
       ORDER BY seg.started_at ASC`,
      [new Date(overallBounds.startMs), new Date(overallBounds.endMs)],
    ),
    pool.query<{ weekly_target_minutes: number }>(
      `SELECT weekly_target_minutes FROM focus_goals WHERE student_id = $1`,
      [studentId],
    ),
    pool.query<{ week_label: string; total_score: string; winner_student_ids: string[] }>(
      `SELECT week_label, total_score, winner_student_ids
       FROM league_weekly_champions
       WHERE week_start <= $2 AND week_end >= $1
       ORDER BY week_start ASC`,
      [overallStartDate, overallEndDate],
    ),
    loadQuizHighlightsInBounds(pool, studentId, overallBounds.startMs, overallBounds.endMs),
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
  const studentSessions = allFamilySessions.filter((s) => s.studentId === studentId);

  const crownsWon = championsRes.rows
    .filter((c) => Array.isArray(c.winner_student_ids) && c.winner_student_ids.includes(studentId))
    .map((c) => ({ weekLabel: c.week_label, totalScore: Number(c.total_score) }));

  const { comebacks: resitComebacks, clearedCodes: resitsClearedCodes } = gpaReport
    ? extractResitComebacksForTerms(
        gpaReport.reports as unknown as Array<{ resits?: GpaResitWithAttempts[] }>,
        (yr) => normalizeAcademicYearKey(yr) === normYear,
      )
    : { comebacks: [], clearedCodes: [] };

  // Prior year attempts strictly before normYear
  const priorCourseAttempts: Array<{
    courseCode: string;
    courseName: string;
    semesterLabel: string;
    grade: string;
    gradePoint: number | null;
    mark: number | null;
  }> = [];
  for (const rep of reportsLike) {
    const earlier = [...rep.semesters]
      .filter((s) => compareAcademicTerms(s, { academicYear: normYear, semester: 'First Semester' }) < 0)
      .sort(compareAcademicTerms);
    for (const sem of earlier) {
      for (const c of sem.courses) {
        priorCourseAttempts.push({
          courseCode: c.courseCode,
          courseName: c.courseName,
          semesterLabel: sem.label,
          grade: c.grade,
          gradePoint: c.gradePoint,
          mark: c.mark,
        });
      }
    }
  }

  const weeklyTargetMinutes = goalRes.rows[0]?.weekly_target_minutes ?? 600;

  const built = buildYearlyWrappedCards({
    studentId,
    studentName,
    academicYear: normYear,
    sem1Bounds,
    sem2Bounds,
    studentSessions,
    allFamilySessions,
    weeklyTargetMinutes,
    crownsWon,
    sem1Verified: sem1Match.matchedSemester,
    sem2Verified: sem2Match.matchedSemester,
    priorCourseAttempts,
    resitComebacks,
    resitsClearedCodes,
    quizTopicsFixed: quizHighlights.quizTopicsFixed,
    quizSummary: quizHighlights.quizSummary,
  });

  return {
    academicYear: normYear,
    studentId,
    studentName,
    dateRangeLabel: built.dateRangeLabel,
    timezone: FOCUS_TIMEZONE,
    unlocked: unlockStatus.unlocked,
    isPreview: !unlockStatus.unlocked && options.allowEarlyPreview,
    hasAnyData: built.hasAnyData,
    unlockStatus,
    cards: built.cards,
  };
}

export function getTodayDoualaDateKey(nowMs: number = Date.now()): string {
  return formatDoualaDateKey(nowMs);
}
