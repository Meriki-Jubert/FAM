import crypto from 'node:crypto';
import type pg from 'pg';
import {
  FOCUS_TIMEZONE,
  formatDoualaDateKey,
  getDoualaDateParts,
  getDoualaDayBounds,
} from '../focus/doualaTime.js';
import { getStudentFocusReport, startFocusSession, type FocusSessionDTO } from '../focus/focus.service.js';
import { getPlannerActiveCourseScope } from '../academics/academics.service.js';
import type { EffectiveHolidayState } from '../academics/academicsEngine.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import {
  generateDailyStudyPlan,
  inferDayType,
  normalizePlannerSettings,
  parseTimeToMinutes,
  validateEditedPlanItemTime,
  type DayType,
  type DeadlineKind,
  type DismissalStat,
  type EnergyLevel,
  type FixedCommitment,
  type MealWindow,
  type PlanItemStatus,
  type PlanItemType,
  type PlannerCheckinInput,
  type PlannerCourseInput,
  type PlannerDeadlineInput,
  type PlannerSettingsInput,
  type RecentStudyDayLoad,
  type RelaxationActivity,
  type SessionPeriod,
  type SessionWindowMap,
  type SuppressedSuggestion,
  type WeekdaySchoolHoursMap,
} from './plannerEngine.js';
import type { AiEnvConfig } from '../ai/aiService.js';
import { generateAiSessionPlanOrFallback } from '../ai/plannerAi.service.js';

export interface PlannerSettingsDTO extends Required<PlannerSettingsInput> {
  updatedAt: string | null;
}

export interface PlannerCheckinDTO extends PlannerCheckinInput {
  dayType: DayType;
  returnTimeSource?: 'manual' | 'auto';
  autoDetectedAt?: string | null;
  updatedAt: string | null;
}

export interface PlannerDeadlineDTO extends PlannerDeadlineInput {
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerPlanItemDTO {
  id: string;
  planId: string;
  sortOrder: number;
  itemType: PlanItemType;
  sessionPeriod: SessionPeriod | null;
  subjectKey: string;
  courseCode: string | null;
  courseName: string | null;
  creditValue: number | null;
  title: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  priorityScore: number;
  reason: string;
  status: PlanItemStatus;
  focusSessionId: string | null;
  respondedAt: string | null;
  suggestedTopic?: string | null;
  topicSource?: string | null;
}

export interface PlannerDayPlanDTO {
  id: string;
  planDate: string;
  dayType: DayType;
  isSchoolDay: boolean;
  capMinutes: number;
  plannedStudyMinutes: number;
  summaryNote: string;
  planSource: 'ai' | 'rules';
  lastInstruction?: string | null;
  generatedAt: string;
  items: PlannerPlanItemDTO[];
  aiWhySummary?: string | null;
  aiProviderLabel?: string | null;
}

export interface PlannerAdherenceDay {
  planDate: string;
  plannedStudyBlocks: number;
  acceptedBlocks: number;
  completedBlocks: number;
  postponedBlocks: number;
  dismissedBlocks: number;
  plannedStudyMinutes: number;
  actualFocusMinutes: number;
  followed: boolean;
  followPercent: number;
}

export interface PlannerAdherenceSummary {
  today: PlannerAdherenceDay | null;
  recentDays: PlannerAdherenceDay[];
  daysFollowedCount: number;
  daysPlannedCount: number;
}

export interface StudentPlannerViewDTO {
  studentId: string;
  timezone: string;
  todayDate: string;
  defaultIsSchoolDay: boolean;
  settings: PlannerSettingsDTO;
  checkin: PlannerCheckinDTO | null;
  deadlines: PlannerDeadlineDTO[];
  plan: PlannerDayPlanDTO | null;
  suppressed: SuppressedSuggestion[];
  courses: Array<{ courseCode: string; courseName: string; creditValue: number }>;
  adherence: PlannerAdherenceSummary;
  weakTopics?: Array<{ id: string; courseCode: string; topic: string; missCount: number }>;
  academicContext?: {
    department: string | null;
    programLevel: string | null;
    activeTermLabel: string | null;
    effectiveHoliday: EffectiveHolidayState;
    activeCourseFilterApplied: boolean;
  };
}

/**
 * Strictly parent/admin safe view: ONLY exams/assignments and plan adherence.
 * NEVER includes energy check-ins, heavy day, return time overrides, or personal relaxation settings.
 */
export interface ParentPlannerViewDTO {
  studentId: string;
  timezone: string;
  todayDate: string;
  deadlines: PlannerDeadlineDTO[];
  adherence: PlannerAdherenceSummary;
}

function toDateKey(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const y = value.getUTCFullYear();
  const m = String(value.getUTCMonth() + 1).padStart(2, '0');
  const d = String(value.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDefaultIsSchoolDay(nowMs: number = Date.now()): boolean {
  const dow = getDoualaDateParts(nowMs).dayOfWeek;
  return dow >= 1 && dow <= 5;
}

export function getDefaultPlannerSettings(): PlannerSettingsDTO {
  const norm = normalizePlannerSettings({
    usualLeaveTime: '07:30',
    usualReturnTime: '15:30',
    bedtime: '22:00',
    fixedCommitments: [],
    relaxationActivities: [
      { id: 'relax-music', label: 'Listen to music', durationMinutes: 25 },
      { id: 'relax-walk', label: 'Short walk or stretch', durationMinutes: 20 },
    ],
  });
  return {
    ...norm,
    updatedAt: null,
  };
}

function mapSettingsRow(row: {
  usual_leave_time: string;
  usual_return_time: string;
  bedtime: string;
  wake_time?: string | null;
  weekday_school_hours?: unknown;
  meals?: unknown;
  preferred_sessions?: unknown;
  session_windows?: unknown;
  preferred_block_minutes?: number | null;
  fixed_commitments: unknown;
  relaxation_activities: unknown;
  updated_at: Date;
}): PlannerSettingsDTO {
  const norm = normalizePlannerSettings({
    usualLeaveTime: row.usual_leave_time.trim(),
    usualReturnTime: row.usual_return_time.trim(),
    bedtime: row.bedtime.trim(),
    wakeTime: row.wake_time ? row.wake_time.trim() : undefined,
    weekdaySchoolHours:
      row.weekday_school_hours && typeof row.weekday_school_hours === 'object'
        ? (row.weekday_school_hours as WeekdaySchoolHoursMap)
        : undefined,
    meals: Array.isArray(row.meals) ? (row.meals as MealWindow[]) : undefined,
    preferredSessions: Array.isArray(row.preferred_sessions)
      ? (row.preferred_sessions as SessionPeriod[])
      : undefined,
    sessionWindows:
      row.session_windows && typeof row.session_windows === 'object'
        ? (row.session_windows as Partial<SessionWindowMap>)
        : undefined,
    preferredBlockMinutes: row.preferred_block_minutes ?? undefined,
    fixedCommitments: Array.isArray(row.fixed_commitments)
      ? (row.fixed_commitments as FixedCommitment[])
      : [],
    relaxationActivities: Array.isArray(row.relaxation_activities)
      ? (row.relaxation_activities as RelaxationActivity[])
      : [],
  });
  return {
    ...norm,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function getPlannerSettings(
  pool: pg.Pool,
  studentId: string,
): Promise<PlannerSettingsDTO> {
  const res = await pool.query<{
    usual_leave_time: string;
    usual_return_time: string;
    bedtime: string;
    wake_time: string | null;
    weekday_school_hours: unknown;
    meals: unknown;
    preferred_sessions: unknown;
    session_windows: unknown;
    preferred_block_minutes: number | null;
    fixed_commitments: unknown;
    relaxation_activities: unknown;
    updated_at: Date;
  }>(
    `SELECT usual_leave_time, usual_return_time, bedtime, wake_time, weekday_school_hours,
            meals, preferred_sessions, session_windows, preferred_block_minutes,
            fixed_commitments, relaxation_activities, updated_at
     FROM planner_settings
     WHERE student_id = $1`,
    [studentId],
  );
  const row = res.rows[0];
  if (!row) return getDefaultPlannerSettings();
  return mapSettingsRow(row);
}

export async function upsertPlannerSettings(
  pool: pg.Pool,
  studentId: string,
  input: PlannerSettingsInput,
): Promise<PlannerSettingsDTO> {
  const norm = normalizePlannerSettings(input);
  const res = await pool.query<{
    usual_leave_time: string;
    usual_return_time: string;
    bedtime: string;
    wake_time: string | null;
    weekday_school_hours: unknown;
    meals: unknown;
    preferred_sessions: unknown;
    session_windows: unknown;
    preferred_block_minutes: number | null;
    fixed_commitments: unknown;
    relaxation_activities: unknown;
    updated_at: Date;
  }>(
    `INSERT INTO planner_settings (
       student_id, usual_leave_time, usual_return_time, bedtime,
       wake_time, weekday_school_hours, meals, preferred_sessions,
       session_windows, preferred_block_minutes,
       fixed_commitments, relaxation_activities, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12::jsonb, NOW())
     ON CONFLICT (student_id) DO UPDATE
     SET usual_leave_time = EXCLUDED.usual_leave_time,
         usual_return_time = EXCLUDED.usual_return_time,
         bedtime = EXCLUDED.bedtime,
         wake_time = EXCLUDED.wake_time,
         weekday_school_hours = EXCLUDED.weekday_school_hours,
         meals = EXCLUDED.meals,
         preferred_sessions = EXCLUDED.preferred_sessions,
         session_windows = EXCLUDED.session_windows,
         preferred_block_minutes = EXCLUDED.preferred_block_minutes,
         fixed_commitments = EXCLUDED.fixed_commitments,
         relaxation_activities = EXCLUDED.relaxation_activities,
         updated_at = NOW()
     RETURNING usual_leave_time, usual_return_time, bedtime, wake_time, weekday_school_hours,
               meals, preferred_sessions, session_windows, preferred_block_minutes,
               fixed_commitments, relaxation_activities, updated_at`,
    [
      studentId,
      norm.usualLeaveTime,
      norm.usualReturnTime,
      norm.bedtime,
      norm.wakeTime,
      JSON.stringify(norm.weekdaySchoolHours),
      JSON.stringify(norm.meals),
      JSON.stringify(norm.preferredSessions),
      JSON.stringify(norm.sessionWindows),
      norm.preferredBlockMinutes,
      JSON.stringify(norm.fixedCommitments),
      JSON.stringify(norm.relaxationActivities),
    ],
  );
  return mapSettingsRow(res.rows[0]);
}

export async function getPlannerCheckin(
  pool: pg.Pool,
  studentId: string,
  planDate: string,
): Promise<PlannerCheckinDTO | null> {
  const res = await pool.query<{
    plan_date: Date | string;
    day_type: DayType | null;
    is_school_day: boolean;
    return_time: string | null;
    energy: EnergyLevel;
    heavy_day: boolean;
    return_time_source: 'manual' | 'auto' | null;
    auto_detected_at: Date | null;
    updated_at: Date;
  }>(
    `SELECT plan_date, day_type, is_school_day, return_time, energy, heavy_day,
            return_time_source, auto_detected_at, updated_at
     FROM planner_checkins
     WHERE student_id = $1 AND plan_date = $2::date`,
    [studentId, planDate],
  );
  const row = res.rows[0];
  if (!row) return null;
  const dateKey = toDateKey(row.plan_date);
  const dayType = inferDayType({
    planDate: dateKey,
    dayType: row.day_type,
    isSchoolDay: row.is_school_day,
  });
  return {
    planDate: dateKey,
    dayType,
    isSchoolDay: dayType === 'school_day',
    returnTime: row.return_time ? row.return_time.trim() : null,
    energy: row.energy,
    heavyDay: row.heavy_day,
    returnTimeSource: row.return_time_source === 'auto' ? 'auto' : 'manual',
    autoDetectedAt: row.auto_detected_at ? row.auto_detected_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function upsertPlannerCheckin(
  pool: pg.Pool,
  studentId: string,
  input: PlannerCheckinInput,
  options?: { source?: 'manual' | 'auto'; autoDetectedAtIso?: string | null },
): Promise<PlannerCheckinDTO> {
  const dayType = inferDayType(input);
  const isSchoolDay = dayType === 'school_day';
  const source: 'manual' | 'auto' = options?.source === 'auto' ? 'auto' : 'manual';
  const autoDetectedAt = source === 'auto' ? (options?.autoDetectedAtIso ?? new Date().toISOString()) : null;
  const res = await pool.query<{
    plan_date: Date | string;
    day_type: DayType | null;
    is_school_day: boolean;
    return_time: string | null;
    energy: EnergyLevel;
    heavy_day: boolean;
    return_time_source: 'manual' | 'auto' | null;
    auto_detected_at: Date | null;
    updated_at: Date;
  }>(
    `INSERT INTO planner_checkins (
       student_id, plan_date, day_type, is_school_day, return_time, energy, heavy_day,
       return_time_source, auto_detected_at, updated_at
     ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, NOW())
     ON CONFLICT (student_id, plan_date) DO UPDATE
     SET day_type = EXCLUDED.day_type,
         is_school_day = EXCLUDED.is_school_day,
         return_time = EXCLUDED.return_time,
         energy = EXCLUDED.energy,
         heavy_day = EXCLUDED.heavy_day,
         return_time_source = EXCLUDED.return_time_source,
         auto_detected_at = EXCLUDED.auto_detected_at,
         updated_at = NOW()
     RETURNING plan_date, day_type, is_school_day, return_time, energy, heavy_day,
               return_time_source, auto_detected_at, updated_at`,
    [
      studentId,
      input.planDate,
      dayType,
      isSchoolDay,
      isSchoolDay ? input.returnTime : null,
      input.energy,
      input.heavyDay,
      source,
      autoDetectedAt,
    ],
  );
  const row = res.rows[0];
  const dateKey = toDateKey(row.plan_date);
  const resolvedDayType = inferDayType({
    planDate: dateKey,
    dayType: row.day_type,
    isSchoolDay: row.is_school_day,
  });
  return {
    planDate: dateKey,
    dayType: resolvedDayType,
    isSchoolDay: resolvedDayType === 'school_day',
    returnTime: row.return_time ? row.return_time.trim() : null,
    energy: row.energy,
    heavyDay: row.heavy_day,
    returnTimeSource: row.return_time_source === 'auto' ? 'auto' : 'manual',
    autoDetectedAt: row.auto_detected_at ? row.auto_detected_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listPlannerDeadlines(
  pool: pg.Pool,
  studentId: string,
): Promise<PlannerDeadlineDTO[]> {
  const res = await pool.query<{
    id: string;
    course_code: string;
    course_name: string;
    kind: DeadlineKind;
    title: string;
    due_date: Date | string;
    notes: string | null;
    is_completed: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, course_code, course_name, kind, title, due_date, notes, is_completed, created_at, updated_at
     FROM planner_deadlines
     WHERE student_id = $1
     ORDER BY is_completed ASC, due_date ASC, created_at DESC`,
    [studentId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    courseCode: r.course_code,
    courseName: r.course_name,
    kind: r.kind,
    title: r.title,
    dueDate: toDateKey(r.due_date),
    notes: r.notes,
    isCompleted: r.is_completed,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function createPlannerDeadline(
  pool: pg.Pool,
  studentId: string,
  input: {
    courseCode: string;
    courseName: string;
    kind: DeadlineKind;
    title: string;
    dueDate: string;
    notes?: string | null;
  },
): Promise<PlannerDeadlineDTO> {
  const id = crypto.randomUUID();
  const res = await pool.query<{
    id: string;
    course_code: string;
    course_name: string;
    kind: DeadlineKind;
    title: string;
    due_date: Date | string;
    notes: string | null;
    is_completed: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO planner_deadlines (
       id, student_id, course_code, course_name, kind, title, due_date, notes
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8)
     RETURNING id, course_code, course_name, kind, title, due_date, notes, is_completed, created_at, updated_at`,
    [
      id,
      studentId,
      input.courseCode.trim().toUpperCase(),
      input.courseName.trim(),
      input.kind,
      input.title.trim(),
      input.dueDate,
      input.notes?.trim() || null,
    ],
  );
  const r = res.rows[0];
  return {
    id: r.id,
    courseCode: r.course_code,
    courseName: r.course_name,
    kind: r.kind,
    title: r.title,
    dueDate: toDateKey(r.due_date),
    notes: r.notes,
    isCompleted: r.is_completed,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function updatePlannerDeadline(
  pool: pg.Pool,
  studentId: string,
  deadlineId: string,
  patch: {
    courseCode?: string;
    courseName?: string;
    kind?: DeadlineKind;
    title?: string;
    dueDate?: string;
    notes?: string | null;
    isCompleted?: boolean;
  },
): Promise<PlannerDeadlineDTO | null> {
  const existing = await pool.query<{
    course_code: string;
    course_name: string;
    kind: DeadlineKind;
    title: string;
    due_date: Date | string;
    notes: string | null;
    is_completed: boolean;
  }>(
    `SELECT course_code, course_name, kind, title, due_date, notes, is_completed
     FROM planner_deadlines
     WHERE id = $1 AND student_id = $2`,
    [deadlineId, studentId],
  );
  const cur = existing.rows[0];
  if (!cur) return null;

  const res = await pool.query<{
    id: string;
    course_code: string;
    course_name: string;
    kind: DeadlineKind;
    title: string;
    due_date: Date | string;
    notes: string | null;
    is_completed: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `UPDATE planner_deadlines
     SET course_code = $3,
         course_name = $4,
         kind = $5,
         title = $6,
         due_date = $7::date,
         notes = $8,
         is_completed = $9,
         updated_at = NOW()
     WHERE id = $1 AND student_id = $2
     RETURNING id, course_code, course_name, kind, title, due_date, notes, is_completed, created_at, updated_at`,
    [
      deadlineId,
      studentId,
      (patch.courseCode ?? cur.course_code).trim().toUpperCase(),
      (patch.courseName ?? cur.course_name).trim(),
      patch.kind ?? cur.kind,
      (patch.title ?? cur.title).trim(),
      patch.dueDate ?? toDateKey(cur.due_date),
      patch.notes !== undefined ? patch.notes?.trim() || null : cur.notes,
      patch.isCompleted ?? cur.is_completed,
    ],
  );
  const r = res.rows[0];
  return {
    id: r.id,
    courseCode: r.course_code,
    courseName: r.course_name,
    kind: r.kind,
    title: r.title,
    dueDate: toDateKey(r.due_date),
    notes: r.notes,
    isCompleted: r.is_completed,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function deletePlannerDeadline(
  pool: pg.Pool,
  studentId: string,
  deadlineId: string,
): Promise<boolean> {
  const res = await pool.query(
    `DELETE FROM planner_deadlines WHERE id = $1 AND student_id = $2`,
    [deadlineId, studentId],
  );
  return (res.rowCount ?? 0) > 0;
}

async function getDismissalStats(
  pool: pg.Pool,
  studentId: string,
): Promise<DismissalStat[]> {
  // Only count events after the most recent 'reset' for each subject_key within the last 14 days
  const res = await pool.query<{
    subject_key: string;
    label: string;
    item_type: PlanItemType;
    accepted_count: string;
    postponed_count: string;
    dismissed_count: string;
  }>(
    `WITH last_reset AS (
       SELECT subject_key, MAX(created_at) AS reset_at
       FROM planner_item_events
       WHERE student_id = $1 AND action = 'reset'
       GROUP BY subject_key
     )
     SELECT e.subject_key,
            MAX(e.label) AS label,
            MAX(e.item_type) AS item_type,
            COUNT(*) FILTER (WHERE e.action = 'accepted')::text AS accepted_count,
            COUNT(*) FILTER (WHERE e.action = 'postponed')::text AS postponed_count,
            COUNT(*) FILTER (WHERE e.action = 'dismissed')::text AS dismissed_count
     FROM planner_item_events e
     LEFT JOIN last_reset lr ON lr.subject_key = e.subject_key
     WHERE e.student_id = $1
       AND e.action <> 'reset'
       AND e.created_at >= GREATEST(NOW() - INTERVAL '14 days', COALESCE(lr.reset_at, '-infinity'::timestamptz))
     GROUP BY e.subject_key`,
    [studentId],
  );
  return res.rows.map((r) => ({
    subjectKey: r.subject_key,
    label: r.label,
    itemType: r.item_type,
    acceptedCount: Number.parseInt(r.accepted_count, 10) || 0,
    postponedCount: Number.parseInt(r.postponed_count, 10) || 0,
    dismissedCount: Number.parseInt(r.dismissed_count, 10) || 0,
  }));
}

export async function restoreSuppressedSubject(
  pool: pg.Pool,
  studentId: string,
  subjectKey: string,
  planDate: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO planner_item_events (id, student_id, subject_key, item_type, label, action, plan_date)
     VALUES ($1, $2, $3, $4, $5, 'reset', $6::date)`,
    [
      crypto.randomUUID(),
      studentId,
      subjectKey,
      subjectKey.startsWith('relax:') ? 'relax' : 'study',
      subjectKey,
      planDate,
    ],
  );
}

async function getRecent7DaysStudyLoad(
  pool: pg.Pool,
  studentId: string,
  nowMs: number,
): Promise<RecentStudyDayLoad[]> {
  const todayBounds = getDoualaDayBounds(nowMs);
  const sevenDaysAgoMs = todayBounds.startMs - 7 * 24 * 60 * 60 * 1000;
  const res = await pool.query<{ started_at: Date; duration_seconds: number }>(
    `SELECT started_at, duration_seconds
     FROM focus_sessions
     WHERE student_id = $1
       AND deleted_at IS NULL
       AND started_at >= $2`,
    [studentId, new Date(sevenDaysAgoMs)],
  );
  const byDate = new Map<string, number>();
  for (const r of res.rows) {
    const dk = formatDoualaDateKey(r.started_at.getTime());
    byDate.set(dk, (byDate.get(dk) ?? 0) + Math.round((Number(r.duration_seconds) || 0) / 60));
  }
  return Array.from(byDate.entries())
    .map(([planDate, studyMinutes]) => ({ planDate, studyMinutes }))
    .sort((a, b) => a.planDate.localeCompare(b.planDate));
}

async function getCurrentWeekCarryOverSessionCounts(
  pool: pg.Pool,
  studentId: string,
  nowMs: number,
): Promise<Map<string, number>> {
  const todayKey = formatDoualaDateKey(nowMs);
  const parts = getDoualaDateParts(nowMs);
  // Mon=0..Sun=6 offset from Monday of the current week in Africa/Douala
  const daysSinceMonday = (parts.dayOfWeek + 6) % 7;
  const weekStartDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - daysSinceMonday));
  const weekStartKey = `${weekStartDate.getUTCFullYear()}-${String(weekStartDate.getUTCMonth() + 1).padStart(2, '0')}-${String(weekStartDate.getUTCDate()).padStart(2, '0')}`;
  const weekStartMs = getDoualaDayBounds(nowMs).startMs - daysSinceMonday * 24 * 60 * 60 * 1000;

  const [focusRes, planRes] = await Promise.all([
    pool.query<{ course_code: string; started_at: Date }>(
      `SELECT UPPER(course_code) AS course_code, started_at
       FROM focus_sessions
       WHERE student_id = $1
         AND deleted_at IS NULL
         AND duration_seconds >= 600
         AND started_at >= $2`,
      [studentId, new Date(weekStartMs)],
    ),
    pool.query<{ course_code: string; plan_date: Date | string }>(
      `SELECT UPPER(i.course_code) AS course_code, p.plan_date
       FROM planner_plan_items i
       JOIN planner_day_plans p ON p.id = i.plan_id
       WHERE i.student_id = $1
         AND i.item_type = 'study'
         AND i.course_code IS NOT NULL
         AND i.status IN ('accepted', 'completed')
         AND p.plan_date >= $2::date
         AND p.plan_date < $3::date`,
      [studentId, weekStartKey, todayKey],
    ),
  ]);

  // Count distinct days studied/scheduled this week per course code
  const daysByCourse = new Map<string, Set<string>>();
  for (const r of focusRes.rows) {
    const code = (r.course_code ?? '').trim().toUpperCase();
    if (!code) continue;
    const dk = formatDoualaDateKey(r.started_at.getTime());
    if (dk === todayKey) continue;
    const set = daysByCourse.get(code) ?? new Set<string>();
    set.add(dk);
    daysByCourse.set(code, set);
  }
  for (const r of planRes.rows) {
    const code = (r.course_code ?? '').trim().toUpperCase();
    if (!code) continue;
    const dk = toDateKey(r.plan_date);
    const set = daysByCourse.get(code) ?? new Set<string>();
    set.add(dk);
    daysByCourse.set(code, set);
  }

  const counts = new Map<string, number>();
  for (const [code, days] of daysByCourse.entries()) {
    counts.set(code, days.size);
  }
  return counts;
}

async function getSavedPlanForDate(
  pool: pg.Pool,
  studentId: string,
  planDate: string,
): Promise<PlannerDayPlanDTO | null> {
  const planRes = await pool.query<{
    id: string;
    plan_date: Date | string;
    day_type: DayType | null;
    is_school_day: boolean;
    cap_minutes: number;
    planned_study_minutes: number;
    summary_note: string;
    plan_source: 'ai' | 'rules' | null;
    last_instruction: string | null;
    generated_at: Date;
    ai_why_summary: string | null;
    ai_provider_label: string | null;
  }>(
    `SELECT id, plan_date, day_type, is_school_day, cap_minutes, planned_study_minutes, summary_note,
            plan_source, last_instruction, generated_at, ai_why_summary, ai_provider_label
     FROM planner_day_plans
     WHERE student_id = $1 AND plan_date = $2::date`,
    [studentId, planDate],
  );
  const p = planRes.rows[0];
  if (!p) return null;

  const itemsRes = await pool.query<{
    id: string;
    plan_id: string;
    sort_order: number;
    item_type: PlanItemType;
    session_period: SessionPeriod | null;
    subject_key: string;
    course_code: string | null;
    course_name: string | null;
    credit_value: string | null;
    title: string;
    start_time: string;
    end_time: string;
    duration_minutes: number;
    priority_score: string;
    reason: string;
    status: PlanItemStatus;
    focus_session_id: string | null;
    responded_at: Date | null;
    suggested_topic: string | null;
    topic_source: string | null;
  }>(
    `SELECT id, plan_id, sort_order, item_type, session_period, subject_key, course_code, course_name,
            credit_value, title, start_time, end_time, duration_minutes, priority_score,
            reason, status, focus_session_id, responded_at, suggested_topic, topic_source
     FROM planner_plan_items
     WHERE plan_id = $1
     ORDER BY sort_order ASC, start_time ASC`,
    [p.id],
  );

  const dateKey = toDateKey(p.plan_date);
  const dayType = inferDayType({ planDate: dateKey, dayType: p.day_type, isSchoolDay: p.is_school_day });

  return {
    id: p.id,
    planDate: dateKey,
    dayType,
    isSchoolDay: dayType === 'school_day',
    capMinutes: p.cap_minutes,
    plannedStudyMinutes: p.planned_study_minutes,
    summaryNote: p.summary_note,
    planSource: p.plan_source === 'ai' ? 'ai' : 'rules',
    lastInstruction: p.last_instruction,
    generatedAt: p.generated_at.toISOString(),
    aiWhySummary: p.ai_why_summary,
    aiProviderLabel: p.ai_provider_label,
    items: itemsRes.rows.map((i) => ({
      id: i.id,
      planId: i.plan_id,
      sortOrder: i.sort_order,
      itemType: i.item_type,
      sessionPeriod: i.session_period ?? null,
      subjectKey: i.subject_key,
      courseCode: i.course_code,
      courseName: i.course_name,
      creditValue: i.credit_value !== null ? Number(i.credit_value) : null,
      title: i.title,
      startTime: i.start_time.trim(),
      endTime: i.end_time.trim(),
      durationMinutes: i.duration_minutes,
      priorityScore: Number(i.priority_score),
      reason: i.reason,
      status: i.status,
      focusSessionId: i.focus_session_id,
      respondedAt: i.responded_at ? i.responded_at.toISOString() : null,
      suggestedTopic: i.suggested_topic,
      topicSource: i.topic_source,
    })),
  };
}

async function buildCourseInputsForStudent(
  pool: pg.Pool,
  studentId: string,
  nowMs: number,
): Promise<{
  courseInputs: PlannerCourseInput[];
  courseOptions: Array<{ courseCode: string; courseName: string; creditValue: number }>;
  academicContext: NonNullable<StudentPlannerViewDTO['academicContext']>;
}> {
  const [focusReport, gpaReport, scope, weeklyCarryCounts] = await Promise.all([
    getStudentFocusReport(pool, studentId, nowMs),
    getStudentGpaReport(pool, studentId),
    getPlannerActiveCourseScope(pool, studentId, nowMs),
    getCurrentWeekCarryOverSessionCounts(pool, studentId, nowMs),
  ]);

  const weakCodes = new Set<string>();
  const resitMap = new Map<string, { status: 'pending' | 'registered' | 'passed' }>();

  for (const r of gpaReport.reports) {
    for (const wc of r.weakCourses) {
      weakCodes.add(wc.courseCode.trim().toUpperCase());
    }
    for (const rs of r.resits) {
      resitMap.set(rs.courseCode.trim().toUpperCase(), { status: rs.effectiveStatus });
    }
  }
  for (const rc of scope.unresolvedResitCodes) {
    const upper = rc.trim().toUpperCase();
    if (!resitMap.has(upper)) {
      resitMap.set(upper, { status: 'pending' });
    }
  }

  const suggestionByCode = new Map(
    focusReport.suggestions.map((s) => [s.courseCode.trim().toUpperCase(), s]),
  );

  // When active-term enrolled courses exist, scope planner strictly to those active courses
  // (+ unresolved resits/carry-overs, and upcoming preview courses during sem1_to_sem2 holiday).
  // Never drag old passed courses into the active semester plan.
  let courseInputs: PlannerCourseInput[];
  let courseOptions: Array<{ courseCode: string; courseName: string; creditValue: number }>;
  const activeCourseFilterApplied = scope.hasActiveTermCourses || (scope.effectiveHoliday.isHoliday && scope.previewCourses.length > 0);

  if (activeCourseFilterApplied) {
    const byCode = new Map<string, PlannerCourseInput>();
    const optionsByCode = new Map<string, { courseCode: string; courseName: string; creditValue: number }>();

    const sourceList =
      scope.effectiveHoliday.isHoliday && scope.effectiveHoliday.holidayKind === 'sem1_to_sem2' && scope.previewCourses.length > 0
        ? [...scope.previewCourses, ...scope.courses.filter((c) => c.enrollmentType !== 'regular')]
        : scope.courses;

    for (const ec of sourceList) {
      const code = ec.courseCode.trim().toUpperCase();
      const sug = suggestionByCode.get(code);
      const resit = resitMap.get(code);
      const isResitOrCo = ec.enrollmentType === 'resit' || ec.enrollmentType === 'carry_over' || Boolean(resit && resit.status !== 'passed');
      const caPct = ec.caMark !== null && ec.caMaxMark > 0 ? Math.round((ec.caMark / ec.caMaxMark) * 100) : null;
      const isCarryOver = ec.enrollmentType === 'carry_over';
      byCode.set(code, {
        courseCode: code,
        courseName: ec.courseName,
        creditValue: ec.creditValue,
        grade: null,
        percentMark: caPct,
        earnsCredit: null,
        isWeak: ec.riskLevel !== 'low' || weakCodes.has(code) || Boolean(sug?.isWeak),
        isResit: isResitOrCo,
        resitStatus: resit?.status ?? (isResitOrCo ? 'registered' : null),
        missingWeeklyHours: sug ? Math.max(0, sug.suggestedHours - sug.currentWeekHours) : Math.max(1, ec.creditValue * 0.5),
        excluded: false,
        isCarryOver,
        isActiveThisYear: true,
        weeklyCarryOverSessions: weeklyCarryCounts.get(code) ?? 0,
      });
      optionsByCode.set(code, {
        courseCode: code,
        courseName: ec.courseName,
        creditValue: ec.creditValue,
      });
    }

    // Surface unresolved carry-overs that are NOT currently enrolled this term as light 1–2×/week
    // lower-priority review sessions (never duplicating courses already in byCode).
    for (const co of scope.unresolvedCarryOvers ?? []) {
      const code = co.courseCode.trim().toUpperCase();
      if (!code || byCode.has(code)) continue;
      const resit = resitMap.get(code);
      if (resit && resit.status === 'passed') continue;
      byCode.set(code, {
        courseCode: code,
        courseName: co.courseName,
        creditValue: co.creditValue,
        grade: null,
        percentMark: null,
        earnsCredit: false,
        isWeak: false,
        isResit: true,
        resitStatus: resit?.status ?? 'pending',
        missingWeeklyHours: 0,
        excluded: false,
        isCarryOver: true,
        isActiveThisYear: false,
        weeklyCarryOverSessions: weeklyCarryCounts.get(code) ?? 0,
      });
      optionsByCode.set(code, {
        courseCode: code,
        courseName: co.courseName,
        creditValue: co.creditValue,
      });
    }

    // Ensure unresolved resits/carry-overs remain surfaced during end_of_year holidays
    if (scope.effectiveHoliday.isHoliday && scope.effectiveHoliday.holidayKind === 'end_of_year') {
      for (const c of focusReport.courses) {
        const code = c.courseCode.trim().toUpperCase();
        const resit = resitMap.get(code);
        if (!byCode.has(code) && resit && resit.status !== 'passed') {
          const sug = suggestionByCode.get(code);
          byCode.set(code, {
            courseCode: code,
            courseName: c.courseName,
            creditValue: c.creditValue,
            grade: c.grade,
            percentMark: c.percentMark,
            earnsCredit: c.earnsCredit,
            isWeak: true,
            isResit: true,
            resitStatus: resit.status,
            missingWeeklyHours: sug ? Math.max(0, sug.suggestedHours - sug.currentWeekHours) : 2,
            excluded: false,
            isCarryOver: true,
            isActiveThisYear: false,
            weeklyCarryOverSessions: weeklyCarryCounts.get(code) ?? 0,
          });
          optionsByCode.set(code, {
            courseCode: code,
            courseName: c.courseName,
            creditValue: c.creditValue,
          });
        }
      }
    }

    courseInputs = Array.from(byCode.values());
    courseOptions = Array.from(optionsByCode.values());
  } else {
    courseInputs = focusReport.courses.map((c) => {
      const code = c.courseCode.trim().toUpperCase();
      const sug = suggestionByCode.get(code);
      const resit = resitMap.get(code);
      const missingWeeklyHours = sug
        ? Math.max(0, sug.suggestedHours - sug.currentWeekHours)
        : 0;
      const isUnresolved = Boolean(resit && resit.status !== 'passed');
      const isCarryRef = (scope.unresolvedCarryOvers ?? []).some(
        (co) => co.courseCode.trim().toUpperCase() === code && co.kind === 'carry_over',
      );
      return {
        courseCode: code,
        courseName: c.courseName,
        creditValue: c.creditValue,
        grade: c.grade,
        percentMark: c.percentMark,
        earnsCredit: c.earnsCredit,
        isWeak: weakCodes.has(code) || Boolean(sug?.isWeak),
        isResit: isUnresolved,
        resitStatus: resit?.status ?? null,
        missingWeeklyHours,
        excluded: c.excluded,
        isCarryOver: isCarryRef,
        isActiveThisYear: !isCarryRef,
        weeklyCarryOverSessions: weeklyCarryCounts.get(code) ?? 0,
      };
    });

    courseOptions = focusReport.courses.map((c) => ({
      courseCode: c.courseCode,
      courseName: c.courseName,
      creditValue: c.creditValue,
    }));
  }

  return {
    courseInputs,
    courseOptions,
    academicContext: {
      department: scope.department,
      programLevel: scope.programLevel,
      activeTermLabel: scope.activeTermLabel,
      effectiveHoliday: scope.effectiveHoliday,
      activeCourseFilterApplied,
    },
  };
}

export async function generateAndSaveTodayPlan(
  pool: pg.Pool,
  studentId: string,
  options: {
    nowMs?: number;
    overrideCheckin?: PlannerCheckinInput;
    aiEnv?: AiEnvConfig;
    instruction?: string | null;
    refresh?: boolean;
  } = {},
): Promise<{ plan: PlannerDayPlanDTO; suppressed: SuppressedSuggestion[] }> {
  const nowMs = options.nowMs ?? Date.now();
  const todayDate = formatDoualaDateKey(nowMs);
  const parts = getDoualaDateParts(nowMs);
  const nowMinutes = parts.hour * 60 + parts.minute;

  const [
    settings,
    storedCheckin,
    deadlines,
    dismissalStats,
    recent7Days,
    weakTopicsRes,
    { courseInputs, academicContext },
  ] = await Promise.all([
    getPlannerSettings(pool, studentId),
    options.overrideCheckin ? Promise.resolve(null) : getPlannerCheckin(pool, studentId, todayDate),
    listPlannerDeadlines(pool, studentId),
    getDismissalStats(pool, studentId),
    getRecent7DaysStudyLoad(pool, studentId, nowMs),
    pool.query<{ course_code: string; topic: string; miss_count: number }>(
      `SELECT course_code, topic, miss_count
       FROM quiz_weak_topics
       WHERE student_id = $1 AND resolved_at IS NULL AND miss_count > 0
       ORDER BY miss_count DESC, last_missed_at DESC
       LIMIT 20`,
      [studentId],
    ),
    buildCourseInputsForStudent(pool, studentId, nowMs),
  ]);

  const dow = parts.dayOfWeek;
  const isWeekend = dow === 0 || dow === 6;
  const defaultDayType: DayType = academicContext.effectiveHoliday.isHoliday
    ? 'holiday'
    : isWeekend
      ? 'weekend'
      : settings.weekdaySchoolHours?.[String(dow)]?.enabled === false
        ? 'free_day'
        : 'school_day';

  const baseCheckin: PlannerCheckinInput = options.overrideCheckin ??
    storedCheckin ?? {
      planDate: todayDate,
      dayType: defaultDayType,
      isSchoolDay: defaultDayType === 'school_day',
      returnTime: defaultDayType === 'school_day' ? settings.usualReturnTime : null,
      energy: 'ok',
      heavyDay: false,
    };

  const checkin: PlannerCheckinInput = academicContext.effectiveHoliday.isHoliday
    ? {
        ...baseCheckin,
        dayType: baseCheckin.dayType === 'school_day' ? 'holiday' : (baseCheckin.dayType ?? 'holiday'),
        isSchoolDay: false,
        returnTime: null,
      }
    : {
        ...baseCheckin,
        dayType: inferDayType(baseCheckin),
        isSchoolDay: inferDayType(baseCheckin) === 'school_day',
      };

  const weakTopicSeeds = weakTopicsRes.rows.map((w) => ({
    courseCode: w.course_code,
    topic: w.topic,
    missCount: w.miss_count,
  }));

  const scheduleInput = {
    settings,
    checkin,
    courses: courseInputs,
    deadlines,
    dismissalStats,
    recent7Days,
    weakTopics: weakTopicSeeds,
    academicDepartment: academicContext.department,
    academicLevel: academicContext.programLevel,
    holidayLabel: academicContext.effectiveHoliday.isHoliday ? academicContext.effectiveHoliday.label : null,
    instruction: options.instruction ?? null,
    nowMinutes,
  };

  let generated;
  let aiProviderLabel: string | null = null;
  if (options.aiEnv) {
    const outcome = await generateAiSessionPlanOrFallback(pool, studentId, options.aiEnv, scheduleInput, {
      refresh: options.refresh,
    });
    generated = outcome.plan;
    aiProviderLabel = outcome.providerLabel;
  } else {
    generated = generateDailyStudyPlan(scheduleInput);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query<{ id: string }>(
      `SELECT id FROM planner_day_plans WHERE student_id = $1 AND plan_date = $2::date`,
      [studentId, todayDate],
    );
    const planId = existingRes.rows[0]?.id ?? crypto.randomUUID();

    await client.query(
      `INSERT INTO planner_day_plans (
         id, student_id, plan_date, day_type, is_school_day, cap_minutes, planned_study_minutes,
         summary_note, plan_source, last_instruction, ai_why_summary, ai_provider_label, generated_at
       ) VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
       ON CONFLICT (student_id, plan_date) DO UPDATE
       SET day_type = EXCLUDED.day_type,
           is_school_day = EXCLUDED.is_school_day,
           cap_minutes = EXCLUDED.cap_minutes,
           planned_study_minutes = EXCLUDED.planned_study_minutes,
           summary_note = EXCLUDED.summary_note,
           plan_source = EXCLUDED.plan_source,
           last_instruction = EXCLUDED.last_instruction,
           ai_why_summary = EXCLUDED.ai_why_summary,
           ai_provider_label = EXCLUDED.ai_provider_label,
           generated_at = NOW()`,
      [
        planId,
        studentId,
        todayDate,
        generated.dayType,
        generated.isSchoolDay,
        generated.capMinutes,
        generated.plannedStudyMinutes,
        generated.summaryNote,
        generated.planSource ?? 'rules',
        options.instruction ? options.instruction.trim().slice(0, 300) : null,
        generated.whyPlan ?? null,
        aiProviderLabel,
      ],
    );

    await client.query(`DELETE FROM planner_plan_items WHERE plan_id = $1`, [planId]);

    for (const item of generated.items) {
      await client.query(
        `INSERT INTO planner_plan_items (
           id, plan_id, student_id, sort_order, item_type, session_period, subject_key,
           course_code, course_name, credit_value, title, start_time, end_time,
           duration_minutes, priority_score, reason, suggested_topic, topic_source, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'pending')`,
        [
          crypto.randomUUID(),
          planId,
          studentId,
          item.sortOrder,
          item.itemType,
          item.sessionPeriod ?? null,
          item.subjectKey,
          item.courseCode,
          item.courseName,
          item.creditValue,
          item.title,
          item.startTime,
          item.endTime,
          item.durationMinutes,
          item.priorityScore,
          item.reason,
          item.suggestedTopic ?? null,
          item.topicSource ?? null,
        ],
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const saved = await getSavedPlanForDate(pool, studentId, todayDate);
  return {
    plan: saved!,
    suppressed: generated.suppressed,
  };
}

export async function editPlanItemTime(
  pool: pg.Pool,
  studentId: string,
  itemId: string,
  startTime: string,
  endTime: string,
): Promise<
  | { ok: true; item: PlannerPlanItemDTO; plannedStudyMinutes: number }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_TIME'; error: string }
> {
  const itemRes = await pool.query<{
    id: string;
    plan_id: string;
    item_type: PlanItemType;
    plan_date: Date | string;
    day_type: DayType | null;
    is_school_day: boolean;
  }>(
    `SELECT i.id, i.plan_id, i.item_type, p.plan_date, p.day_type, p.is_school_day
     FROM planner_plan_items i
     JOIN planner_day_plans p ON p.id = i.plan_id
     WHERE i.id = $1 AND i.student_id = $2`,
    [itemId, studentId],
  );
  const row = itemRes.rows[0];
  if (!row) {
    return { ok: false, code: 'NOT_FOUND', error: 'Plan item not found.' };
  }

  const planDate = toDateKey(row.plan_date);
  const dayType = inferDayType({ planDate, dayType: row.day_type, isSchoolDay: row.is_school_day });

  const [settings, checkin, siblingsRes] = await Promise.all([
    getPlannerSettings(pool, studentId),
    getPlannerCheckin(pool, studentId, planDate),
    pool.query<{ id: string; title: string; start_time: string; end_time: string }>(
      `SELECT id, title, start_time, end_time FROM planner_plan_items WHERE plan_id = $1`,
      [row.plan_id],
    ),
  ]);

  const check = validateEditedPlanItemTime({
    itemId,
    itemType: row.item_type,
    startTime,
    endTime,
    otherItems: siblingsRes.rows.map((s) => ({
      id: s.id,
      title: s.title,
      startTime: s.start_time.trim(),
      endTime: s.end_time.trim(),
    })),
    settings,
    planDate,
    dayType,
    returnTime: checkin?.returnTime ?? null,
  });

  if (!check.ok) {
    return { ok: false, code: 'INVALID_TIME', error: check.error };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const upd = await client.query<{
      id: string;
      plan_id: string;
      sort_order: number;
      item_type: PlanItemType;
      session_period: SessionPeriod | null;
      subject_key: string;
      course_code: string | null;
      course_name: string | null;
      credit_value: string | null;
      title: string;
      start_time: string;
      end_time: string;
      duration_minutes: number;
      priority_score: string;
      reason: string;
      status: PlanItemStatus;
      focus_session_id: string | null;
      responded_at: Date | null;
      suggested_topic: string | null;
      topic_source: string | null;
    }>(
      `UPDATE planner_plan_items
       SET start_time = $3,
           end_time = $4,
           duration_minutes = $5,
           session_period = $6
       WHERE id = $1 AND student_id = $2
       RETURNING id, plan_id, sort_order, item_type, session_period, subject_key, course_code,
                 course_name, credit_value, title, start_time, end_time, duration_minutes,
                 priority_score, reason, status, focus_session_id, responded_at, suggested_topic, topic_source`,
      [itemId, studentId, startTime, endTime, check.durationMinutes, check.sessionPeriod],
    );

    const sumRes = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(duration_minutes) FILTER (WHERE item_type = 'study'), 0)::text AS total
       FROM planner_plan_items
       WHERE plan_id = $1`,
      [row.plan_id],
    );
    const plannedStudyMinutes = Number.parseInt(sumRes.rows[0]?.total ?? '0', 10) || 0;

    await client.query(
      `UPDATE planner_day_plans SET planned_study_minutes = $2 WHERE id = $1`,
      [row.plan_id, plannedStudyMinutes],
    );
    await client.query('COMMIT');

    const i = upd.rows[0];
    return {
      ok: true,
      plannedStudyMinutes,
      item: {
        id: i.id,
        planId: i.plan_id,
        sortOrder: i.sort_order,
        itemType: i.item_type,
        sessionPeriod: i.session_period ?? null,
        subjectKey: i.subject_key,
        courseCode: i.course_code,
        courseName: i.course_name,
        creditValue: i.credit_value !== null ? Number(i.credit_value) : null,
        title: i.title,
        startTime: i.start_time.trim(),
        endTime: i.end_time.trim(),
        durationMinutes: i.duration_minutes,
        priorityScore: Number(i.priority_score),
        reason: i.reason,
        status: i.status,
        focusSessionId: i.focus_session_id,
        respondedAt: i.responded_at ? i.responded_at.toISOString() : null,
        suggestedTopic: i.suggested_topic,
        topicSource: i.topic_source,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function respondToPlanItem(
  pool: pg.Pool,
  studentId: string,
  itemId: string,
  action: 'accepted' | 'postponed' | 'dismissed',
  nowMs: number = Date.now(),
): Promise<
  | {
      ok: true;
      item: PlannerPlanItemDTO;
      session: FocusSessionDTO | null;
      activeTimerConflict?: boolean;
    }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_ITEM'; error: string }
> {
  const itemRes = await pool.query<{
    id: string;
    plan_id: string;
    plan_date: Date | string;
    item_type: PlanItemType;
    subject_key: string;
    course_code: string | null;
    course_name: string | null;
    credit_value: string | null;
    title: string;
    status: PlanItemStatus;
    focus_session_id: string | null;
  }>(
    `SELECT i.id, i.plan_id, p.plan_date, i.item_type, i.subject_key, i.course_code,
            i.course_name, i.credit_value, i.title, i.status, i.focus_session_id
     FROM planner_plan_items i
     JOIN planner_day_plans p ON p.id = i.plan_id
     WHERE i.id = $1 AND i.student_id = $2`,
    [itemId, studentId],
  );
  const row = itemRes.rows[0];
  if (!row) {
    return { ok: false, code: 'NOT_FOUND', error: 'Plan item not found.' };
  }

  let startedSession: FocusSessionDTO | null = null;
  let activeTimerConflict = false;
  let focusSessionId = row.focus_session_id;

  if (action === 'accepted' && row.item_type === 'study' && row.course_code) {
    try {
      startedSession = await startFocusSession(
        pool,
        studentId,
        {
          courseCode: row.course_code,
          courseName: row.course_name || row.course_code,
          creditValue: row.credit_value !== null ? Number(row.credit_value) : 0,
          source: 'result',
        },
        nowMs,
      );
      focusSessionId = startedSession.id;
    } catch (err) {
      if (typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505') {
        activeTimerConflict = true;
      } else {
        throw err;
      }
    }
  }

  const upd = await pool.query<{
    id: string;
    plan_id: string;
    sort_order: number;
    item_type: PlanItemType;
    session_period: SessionPeriod | null;
    subject_key: string;
    course_code: string | null;
    course_name: string | null;
    credit_value: string | null;
    title: string;
    start_time: string;
    end_time: string;
    duration_minutes: number;
    priority_score: string;
    reason: string;
    status: PlanItemStatus;
    focus_session_id: string | null;
    responded_at: Date | null;
    suggested_topic: string | null;
    topic_source: string | null;
  }>(
    `UPDATE planner_plan_items
     SET status = $1,
         focus_session_id = $2,
         responded_at = NOW()
     WHERE id = $3 AND student_id = $4
     RETURNING id, plan_id, sort_order, item_type, session_period, subject_key, course_code, course_name,
               credit_value, title, start_time, end_time, duration_minutes, priority_score,
               reason, status, focus_session_id, responded_at, suggested_topic, topic_source`,
    [action, focusSessionId, itemId, studentId],
  );

  await pool.query(
    `INSERT INTO planner_item_events (id, student_id, subject_key, item_type, label, action, plan_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7::date)`,
    [
      crypto.randomUUID(),
      studentId,
      row.subject_key,
      row.item_type,
      row.title,
      action,
      toDateKey(row.plan_date),
    ],
  );

  const i = upd.rows[0];
  return {
    ok: true,
    session: startedSession,
    activeTimerConflict,
    item: {
      id: i.id,
      planId: i.plan_id,
      sortOrder: i.sort_order,
      itemType: i.item_type,
      sessionPeriod: i.session_period ?? null,
      subjectKey: i.subject_key,
      courseCode: i.course_code,
      courseName: i.course_name,
      creditValue: i.credit_value !== null ? Number(i.credit_value) : null,
      title: i.title,
      startTime: i.start_time.trim(),
      endTime: i.end_time.trim(),
      durationMinutes: i.duration_minutes,
      priorityScore: Number(i.priority_score),
      reason: i.reason,
      status: i.status,
      focusSessionId: i.focus_session_id,
      respondedAt: i.responded_at ? i.responded_at.toISOString() : null,
      suggestedTopic: i.suggested_topic,
      topicSource: i.topic_source,
    },
  };
}

export async function getPlannerAdherence(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<PlannerAdherenceSummary> {
  const todayDate = formatDoualaDateKey(nowMs);
  const todayBounds = getDoualaDayBounds(nowMs);
  const sevenDaysAgoMs = todayBounds.startMs - 6 * 24 * 60 * 60 * 1000;

  const [plansRes, sessionsRes] = await Promise.all([
    pool.query<{
      plan_date: Date | string;
      planned_study_minutes: number;
      study_blocks: string;
      accepted_blocks: string;
      completed_blocks: string;
      postponed_blocks: string;
      dismissed_blocks: string;
    }>(
      `SELECT p.plan_date,
              p.planned_study_minutes,
              COUNT(i.id) FILTER (WHERE i.item_type = 'study')::text AS study_blocks,
              COUNT(i.id) FILTER (WHERE i.item_type = 'study' AND i.status IN ('accepted', 'completed'))::text AS accepted_blocks,
              COUNT(i.id) FILTER (WHERE i.item_type = 'study' AND i.status = 'completed')::text AS completed_blocks,
              COUNT(i.id) FILTER (WHERE i.item_type = 'study' AND i.status = 'postponed')::text AS postponed_blocks,
              COUNT(i.id) FILTER (WHERE i.item_type = 'study' AND i.status = 'dismissed')::text AS dismissed_blocks
       FROM planner_day_plans p
       LEFT JOIN planner_plan_items i ON i.plan_id = p.id
       WHERE p.student_id = $1
         AND p.plan_date >= ($2::date - INTERVAL '6 days')
       GROUP BY p.id, p.plan_date, p.planned_study_minutes
       ORDER BY p.plan_date DESC`,
      [studentId, todayDate],
    ),
    pool.query<{ started_at: Date; duration_seconds: number }>(
      `SELECT started_at, duration_seconds
       FROM focus_sessions
       WHERE student_id = $1
         AND deleted_at IS NULL
         AND started_at >= $2`,
      [studentId, new Date(sevenDaysAgoMs)],
    ),
  ]);

  const actualMinutesByDate = new Map<string, number>();
  for (const s of sessionsRes.rows) {
    const dk = formatDoualaDateKey(s.started_at.getTime());
    actualMinutesByDate.set(
      dk,
      (actualMinutesByDate.get(dk) ?? 0) + Math.round(s.duration_seconds / 60),
    );
  }

  const recentDays: PlannerAdherenceDay[] = plansRes.rows.map((r) => {
    const planDate = toDateKey(r.plan_date);
    const plannedStudyBlocks = Number.parseInt(r.study_blocks, 10) || 0;
    const acceptedBlocks = Number.parseInt(r.accepted_blocks, 10) || 0;
    const completedBlocks = Number.parseInt(r.completed_blocks, 10) || 0;
    const postponedBlocks = Number.parseInt(r.postponed_blocks, 10) || 0;
    const dismissedBlocks = Number.parseInt(r.dismissed_blocks, 10) || 0;
    const actualFocusMinutes = actualMinutesByDate.get(planDate) ?? 0;

    const blockPct = plannedStudyBlocks > 0 ? Math.round((acceptedBlocks / plannedStudyBlocks) * 100) : 0;
    const timePct = r.planned_study_minutes > 0
      ? Math.min(100, Math.round((actualFocusMinutes / r.planned_study_minutes) * 100))
      : 0;
    const followPercent = plannedStudyBlocks > 0 ? Math.max(blockPct, timePct) : 0;
    const followed = plannedStudyBlocks > 0 && followPercent >= 60;

    return {
      planDate,
      plannedStudyBlocks,
      acceptedBlocks,
      completedBlocks,
      postponedBlocks,
      dismissedBlocks,
      plannedStudyMinutes: r.planned_study_minutes,
      actualFocusMinutes,
      followed,
      followPercent,
    };
  });

  const today = recentDays.find((d) => d.planDate === todayDate) ?? null;
  const daysPlannedCount = recentDays.filter((d) => d.plannedStudyBlocks > 0).length;
  const daysFollowedCount = recentDays.filter((d) => d.followed).length;

  return {
    today,
    recentDays,
    daysFollowedCount,
    daysPlannedCount,
  };
}

export async function getStudentPlannerView(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<StudentPlannerViewDTO> {
  const todayDate = formatDoualaDateKey(nowMs);
  const [settings, checkin, deadlines, plan, dismissalStats, adherence, { courseInputs, courseOptions, academicContext }, weakTopicsRes] =
    await Promise.all([
      getPlannerSettings(pool, studentId),
      getPlannerCheckin(pool, studentId, todayDate),
      listPlannerDeadlines(pool, studentId),
      getSavedPlanForDate(pool, studentId, todayDate),
      getDismissalStats(pool, studentId),
      getPlannerAdherence(pool, studentId, nowMs),
      buildCourseInputsForStudent(pool, studentId, nowMs),
      pool.query<{ id: string; course_code: string; topic: string; miss_count: number }>(
        `SELECT id, course_code, topic, miss_count
         FROM quiz_weak_topics
         WHERE student_id = $1 AND resolved_at IS NULL AND miss_count > 0
         ORDER BY miss_count DESC, last_missed_at DESC
         LIMIT 20`,
        [studentId],
      ),
    ]);

  // Compute suppressed list using the exact same rules
  const preview = generateDailyStudyPlan({
    settings,
    checkin: checkin ?? {
      planDate: todayDate,
      isSchoolDay: getDefaultIsSchoolDay(nowMs),
      returnTime: settings.usualReturnTime,
      energy: 'ok',
      heavyDay: false,
    },
    courses: courseInputs,
    deadlines,
    dismissalStats,
  });

  // Always seed quiz weak topics onto study blocks locally even when AI is off
  const weakTopics = weakTopicsRes.rows.map((w) => ({
    id: w.id,
    courseCode: w.course_code,
    topic: w.topic,
    missCount: w.miss_count,
  }));

  if (plan) {
    for (const item of plan.items) {
      if (item.itemType === 'study' && item.courseCode && !item.suggestedTopic) {
        const match = weakTopics.find(
          (w) => w.courseCode.toUpperCase() === item.courseCode!.toUpperCase(),
        );
        if (match) {
          item.suggestedTopic = `Review: ${match.topic} (missed ${match.missCount}× in quizzes)`;
          item.topicSource = 'local_weak_topic';
        }
      }
    }
  }

  return {
    studentId,
    timezone: FOCUS_TIMEZONE,
    todayDate,
    defaultIsSchoolDay: getDefaultIsSchoolDay(nowMs),
    settings,
    checkin,
    deadlines,
    plan,
    suppressed: preview.suppressed,
    courses: courseOptions,
    adherence,
    weakTopics,
    academicContext,
  };
}

/**
 * Parent/Admin read-only view: returns exam dates and plan adherence only.
 * Strictly omits energy check-ins and personal routine settings.
 */
export async function getParentPlannerView(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<ParentPlannerViewDTO> {
  const todayDate = formatDoualaDateKey(nowMs);
  const [deadlines, adherence] = await Promise.all([
    listPlannerDeadlines(pool, studentId),
    getPlannerAdherence(pool, studentId, nowMs),
  ]);
  return {
    studentId,
    timezone: FOCUS_TIMEZONE,
    todayDate,
    deadlines,
    adherence,
  };
}
