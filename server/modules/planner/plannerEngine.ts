/**
 * Pure, deterministic rule engine & schedule validator for Adaptive Study Planner.
 * Zero DB, zero network, zero AI. Timezone: Africa/Douala (UTC+1).
 */

import {
  CARRY_OVER_EXAM_URGENT_DAYS,
  CARRY_OVER_LIGHT_BLOCK_MAX_MINUTES,
  CARRY_OVER_LIGHT_PRIORITY_SCORE,
  shouldIncludeCarryOverToday,
} from '../academics/carryOver.js';

export type EnergyLevel = 'low' | 'ok' | 'high';
export type DayType = 'school_day' | 'free_day' | 'weekend' | 'holiday';
export type SessionPeriod = 'morning' | 'afternoon' | 'night';
export type DeadlineKind = 'exam' | 'assignment';
export type PlanItemType = 'rest' | 'study' | 'break' | 'relax';
export type PlanItemStatus = 'pending' | 'accepted' | 'postponed' | 'dismissed' | 'completed';

export const SCHOOL_DAY_MAX_MINUTES = 180; // 3 hours hard max on school days
export const FREE_DAY_MAX_MINUTES = 300; // 5 hours ceiling (NOT target)
export const FREE_DAY_REALISTIC_TARGET_MINUTES = 180; // ~3h target (2.5-3.5h range)
export const MIN_STUDY_BLOCK_MINUTES = 25;
export const MAX_STUDY_BLOCK_MINUTES = 90;
export const DEFAULT_PREFERRED_BLOCK_MINUTES = 45;
export const DEFAULT_BREAK_MINUTES = 10;
export const DEFAULT_REST_MINUTES = 30;
export const HEAVY_DAY_REST_MINUTES = 45;
export const MIN_INTER_SESSION_GAP_MINUTES = 45;
export const MAX_BLOCKS_PER_SESSION = 3;
export const MAX_COURSES_PER_SESSION = 3;
export const DEFAULT_WAKE_TIME = '06:30';
export const DEFAULT_FREE_DAY_START_MINUTES = 8 * 60; // 08:00

export interface FixedCommitment {
  id: string;
  label: string;
  days: number[]; // 0=Sun..6=Sat in Africa/Douala
  startTime: string; // HH:MM
  endTime: string; // HH:MM
}

export interface MealWindow {
  id: string;
  label: string;
  startTime: string; // HH:MM
  endTime: string; // HH:MM
}

export interface WeekdaySchoolWindow {
  enabled: boolean;
  startTime: string; // HH:MM
  endTime: string; // HH:MM
}

export type WeekdaySchoolHoursMap = Record<string, WeekdaySchoolWindow>;

export interface SessionWindow {
  startTime: string; // HH:MM
  endTime: string; // HH:MM
}

export type SessionWindowMap = Record<SessionPeriod, SessionWindow>;

export interface RelaxationActivity {
  id: string;
  label: string;
  durationMinutes: number; // 10..60
}

export interface PlannerSettingsInput {
  usualLeaveTime: string; // HH:MM
  usualReturnTime: string; // HH:MM
  bedtime: string; // HH:MM
  wakeTime?: string; // HH:MM
  weekdaySchoolHours?: WeekdaySchoolHoursMap;
  meals?: MealWindow[];
  preferredSessions?: SessionPeriod[];
  sessionWindows?: Partial<SessionWindowMap>;
  preferredBlockMinutes?: number; // 25..90
  fixedCommitments: FixedCommitment[];
  relaxationActivities: RelaxationActivity[];
}

export interface NormalizedPlannerSettings {
  usualLeaveTime: string;
  usualReturnTime: string;
  bedtime: string;
  wakeTime: string;
  weekdaySchoolHours: WeekdaySchoolHoursMap;
  meals: MealWindow[];
  preferredSessions: SessionPeriod[];
  sessionWindows: SessionWindowMap;
  preferredBlockMinutes: number;
  fixedCommitments: FixedCommitment[];
  relaxationActivities: RelaxationActivity[];
}

export interface PlannerCheckinInput {
  planDate: string; // YYYY-MM-DD
  dayType?: DayType;
  isSchoolDay: boolean;
  returnTime: string | null; // HH:MM
  energy: EnergyLevel;
  heavyDay: boolean;
}

export interface PlannerDeadlineInput {
  id: string;
  courseCode: string;
  courseName: string;
  kind: DeadlineKind;
  title: string;
  dueDate: string; // YYYY-MM-DD
  isCompleted: boolean;
}

export interface PlannerCourseInput {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  percentMark: number | null;
  earnsCredit: boolean | null;
  isWeak: boolean;
  isResit: boolean;
  resitStatus: 'pending' | 'registered' | 'passed' | null;
  missingWeeklyHours: number;
  excluded: boolean;
  isCarryOver?: boolean;
  isActiveThisYear?: boolean;
  weeklyCarryOverSessions?: number;
}

export interface DismissalStat {
  subjectKey: string;
  label: string;
  itemType: PlanItemType;
  acceptedCount: number;
  postponedCount: number;
  dismissedCount: number;
}

export interface RecentStudyDayLoad {
  planDate: string; // YYYY-MM-DD
  studyMinutes: number;
}

export interface PlannerWeakTopicSeed {
  courseCode: string;
  topic: string;
  missCount?: number;
}

export interface GeneratedPlanItem {
  sortOrder: number;
  itemType: PlanItemType;
  sessionPeriod?: SessionPeriod | null;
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
  suggestedTopic?: string | null;
  topicSource?: string | null;
}

export interface SuppressedSuggestion {
  subjectKey: string;
  label: string;
  itemType: PlanItemType;
  dismissedCount: number;
  acceptedCount: number;
}

export interface GeneratedDayPlan {
  planDate: string;
  dayType: DayType;
  isSchoolDay: boolean;
  capMinutes: number;
  effectiveStudyBudgetMinutes: number;
  plannedStudyMinutes: number;
  summaryNote: string;
  whyPlan?: string | null;
  planSource?: 'ai' | 'rules';
  items: GeneratedPlanItem[];
  suppressed: SuppressedSuggestion[];
}

export interface RankedCourseCandidate {
  courseCode: string;
  courseName: string;
  creditValue: number;
  score: number;
  reasons: string[];
  hasUrgentDeadline: boolean;
  nearestDeadlineDays: number | null;
  nearestExamDays: number | null;
  isResitActive: boolean;
  isCarryOverLight?: boolean;
  weeklyCarryOverSessions?: number;
  missingWeeklyHours: number;
  suppressed: boolean;
  dismissedCount: number;
  acceptedCount: number;
}

export interface PlanValidationContext {
  planDate: string;
  dayType: DayType;
  returnTime: string | null;
  settings: PlannerSettingsInput;
  allowedCourseCodes: string[];
  capMinutes?: number;
}

export interface PlanValidationResult {
  ok: boolean;
  errors: string[];
}

export const DEFAULT_MEALS: MealWindow[] = [
  { id: 'breakfast', label: 'Breakfast', startTime: '07:00', endTime: '07:30' },
  { id: 'lunch', label: 'Lunch', startTime: '13:00', endTime: '13:45' },
  { id: 'dinner', label: 'Dinner', startTime: '19:30', endTime: '20:15' },
];

export const DEFAULT_SESSION_WINDOWS: SessionWindowMap = {
  morning: { startTime: '07:00', endTime: '12:00' },
  afternoon: { startTime: '12:00', endTime: '18:00' },
  night: { startTime: '18:00', endTime: '22:30' },
};

const SESSION_ORDER: SessionPeriod[] = ['morning', 'afternoon', 'night'];

export function parseTimeToMinutes(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec((hhmm ?? '').trim());
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function formatMinutesToTime(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function daysBetweenDateKeys(fromDate: string, toDate: string): number {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDate);
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toDate);
  if (!f || !t) return 999;
  const fromUtc = Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]));
  const toUtc = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((toUtc - fromUtc) / (24 * 60 * 60 * 1000));
}

export function getDayOfWeekFromDateKey(dateKey: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return 1;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

export function isSubjectSuppressed(stat: DismissalStat | undefined): boolean {
  if (!stat) return false;
  if (stat.dismissedCount < 3) return false;
  const total = stat.acceptedCount + stat.dismissedCount;
  if (total === 0) return false;
  return stat.dismissedCount / total >= 0.6;
}

/**
 * Computes bedtime boundary as minutes since 00:00 (supports past-midnight bedtimes like 00:30 -> 1470).
 */
export function resolveBedtimeMinutes(bedtime: string): number {
  const raw = parseTimeToMinutes(bedtime) ?? 22 * 60;
  return raw < 6 * 60 ? raw + 1440 : raw;
}

/**
 * Resolves any planner item timestamp onto the student's day timeline (06:00..05:59 next day).
 */
function toDayTimelineMinutes(hhmm: string, minFloor = 6 * 60): number | null {
  const raw = parseTimeToMinutes(hhmm);
  if (raw === null) return null;
  return raw < minFloor ? raw + 1440 : raw;
}

export function inferDayType(checkin: {
  planDate: string;
  dayType?: DayType | null;
  isSchoolDay: boolean;
}): DayType {
  if (
    checkin.dayType === 'school_day' ||
    checkin.dayType === 'free_day' ||
    checkin.dayType === 'weekend' ||
    checkin.dayType === 'holiday'
  ) {
    return checkin.dayType;
  }
  if (checkin.isSchoolDay) return 'school_day';
  const dow = getDayOfWeekFromDateKey(checkin.planDate);
  return dow === 0 || dow === 6 ? 'weekend' : 'free_day';
}

export function buildDefaultWeekdaySchoolHours(
  usualLeaveTime: string,
  usualReturnTime: string,
): WeekdaySchoolHoursMap {
  const out: WeekdaySchoolHoursMap = {};
  for (let d = 0; d <= 6; d += 1) {
    out[String(d)] = {
      enabled: d >= 1 && d <= 5,
      startTime: usualLeaveTime,
      endTime: usualReturnTime,
    };
  }
  return out;
}

export function normalizePlannerSettings(settings: PlannerSettingsInput): NormalizedPlannerSettings {
  const usualLeaveTime = parseTimeToMinutes(settings.usualLeaveTime) !== null ? settings.usualLeaveTime.trim() : '07:30';
  const usualReturnTime = parseTimeToMinutes(settings.usualReturnTime) !== null ? settings.usualReturnTime.trim() : '15:30';
  const bedtime = parseTimeToMinutes(settings.bedtime) !== null ? settings.bedtime.trim() : '22:00';
  const wakeTime = settings.wakeTime && parseTimeToMinutes(settings.wakeTime) !== null ? settings.wakeTime.trim() : DEFAULT_WAKE_TIME;

  const defaultHours = buildDefaultWeekdaySchoolHours(usualLeaveTime, usualReturnTime);
  const weekdaySchoolHours: WeekdaySchoolHoursMap = {};
  for (let d = 0; d <= 6; d += 1) {
    const key = String(d);
    const custom = settings.weekdaySchoolHours?.[key];
    const base = defaultHours[key];
    if (custom && typeof custom === 'object') {
      weekdaySchoolHours[key] = {
        enabled: typeof custom.enabled === 'boolean' ? custom.enabled : base.enabled,
        startTime: parseTimeToMinutes(custom.startTime) !== null ? custom.startTime.trim() : base.startTime,
        endTime: parseTimeToMinutes(custom.endTime) !== null ? custom.endTime.trim() : base.endTime,
      };
    } else {
      weekdaySchoolHours[key] = base;
    }
  }

  const meals =
    Array.isArray(settings.meals) && settings.meals.length > 0
      ? settings.meals
          .filter(
            (m) =>
              m &&
              typeof m.label === 'string' &&
              parseTimeToMinutes(m.startTime) !== null &&
              parseTimeToMinutes(m.endTime) !== null,
          )
          .map((m, idx) => ({
            id: m.id || `meal-${idx + 1}`,
            label: m.label.trim().slice(0, 60) || 'Meal',
            startTime: m.startTime.trim(),
            endTime: m.endTime.trim(),
          }))
      : DEFAULT_MEALS.map((m) => ({ ...m }));

  const rawSessions = Array.isArray(settings.preferredSessions)
    ? settings.preferredSessions.filter((s): s is SessionPeriod =>
        s === 'morning' || s === 'afternoon' || s === 'night',
      )
    : [];
  const preferredSessions =
    rawSessions.length > 0
      ? SESSION_ORDER.filter((s) => rawSessions.includes(s))
      : [...SESSION_ORDER];

  const sw = settings.sessionWindows ?? {};
  const sessionWindows: SessionWindowMap = {
    morning: {
      startTime:
        sw.morning && parseTimeToMinutes(sw.morning.startTime) !== null
          ? sw.morning.startTime.trim()
          : DEFAULT_SESSION_WINDOWS.morning.startTime,
      endTime:
        sw.morning && parseTimeToMinutes(sw.morning.endTime) !== null
          ? sw.morning.endTime.trim()
          : DEFAULT_SESSION_WINDOWS.morning.endTime,
    },
    afternoon: {
      startTime:
        sw.afternoon && parseTimeToMinutes(sw.afternoon.startTime) !== null
          ? sw.afternoon.startTime.trim()
          : DEFAULT_SESSION_WINDOWS.afternoon.startTime,
      endTime:
        sw.afternoon && parseTimeToMinutes(sw.afternoon.endTime) !== null
          ? sw.afternoon.endTime.trim()
          : DEFAULT_SESSION_WINDOWS.afternoon.endTime,
    },
    night: {
      startTime:
        sw.night && parseTimeToMinutes(sw.night.startTime) !== null
          ? sw.night.startTime.trim()
          : DEFAULT_SESSION_WINDOWS.night.startTime,
      endTime:
        sw.night && parseTimeToMinutes(sw.night.endTime) !== null
          ? sw.night.endTime.trim()
          : bedtime,
    },
  };

  const preferredBlockMinutes = Math.min(
    MAX_STUDY_BLOCK_MINUTES,
    Math.max(
      MIN_STUDY_BLOCK_MINUTES,
      Math.round(settings.preferredBlockMinutes ?? DEFAULT_PREFERRED_BLOCK_MINUTES),
    ),
  );

  return {
    usualLeaveTime,
    usualReturnTime,
    bedtime,
    wakeTime,
    weekdaySchoolHours,
    meals,
    preferredSessions,
    sessionWindows,
    preferredBlockMinutes,
    fixedCommitments: Array.isArray(settings.fixedCommitments) ? settings.fixedCommitments : [],
    relaxationActivities: Array.isArray(settings.relaxationActivities) ? settings.relaxationActivities : [],
  };
}

export function resolveDaySchoolInterval(
  settings: NormalizedPlannerSettings,
  planDate: string,
  dayType: DayType,
  returnTimeOverride: string | null,
): { start: number; end: number } | null {
  if (dayType !== 'school_day') return null;
  const dow = getDayOfWeekFromDateKey(planDate);
  const entry = settings.weekdaySchoolHours[String(dow)];
  const startRaw =
    (entry?.enabled ? parseTimeToMinutes(entry.startTime) : null) ??
    parseTimeToMinutes(settings.usualLeaveTime) ??
    7 * 60 + 30;
  const defaultEnd =
    (entry?.enabled ? parseTimeToMinutes(entry.endTime) : null) ??
    parseTimeToMinutes(settings.usualReturnTime) ??
    15 * 60 + 30;
  const overrideEnd = returnTimeOverride ? parseTimeToMinutes(returnTimeOverride) : null;
  const end = overrideEnd !== null ? Math.max(startRaw + 30, overrideEnd) : Math.max(startRaw + 30, defaultEnd);
  return { start: startRaw, end };
}

export function computeSevenDayFatigueAdjustment(
  recent7Days: RecentStudyDayLoad[],
  planDate: string,
  hasImmediateExam: boolean,
): { multiplier: number; note: string | null; needsLightDay: boolean } {
  if (!Array.isArray(recent7Days) || recent7Days.length === 0) {
    return { multiplier: 1.0, note: null, needsLightDay: false };
  }
  const pastDays = recent7Days
    .map((d) => ({
      daysAgo: daysBetweenDateKeys(d.planDate, planDate),
      studyMinutes: Math.max(0, d.studyMinutes || 0),
    }))
    .filter((d) => d.daysAgo >= 1 && d.daysAgo <= 7);

  if (pastDays.length === 0) {
    return { multiplier: 1.0, note: null, needsLightDay: false };
  }

  const total7d = pastDays.reduce((s, d) => s + d.studyMinutes, 0);
  const y1 = pastDays.find((d) => d.daysAgo === 1)?.studyMinutes ?? 0;
  const y2 = pastDays.find((d) => d.daysAgo === 2)?.studyMinutes ?? 0;
  const studiedDaysCount = pastDays.filter((d) => d.studyMinutes >= 60).length;
  const hadLightRestDay = pastDays.filter((d) => d.studyMinutes < 60).length + (7 - pastDays.length) >= 1;

  if (!hasImmediateExam && studiedDaysCount >= 6 && !hadLightRestDay) {
    return {
      multiplier: 0.65,
      note: '6+ active study days this week → light recovery day today',
      needsLightDay: true,
    };
  }

  if ((y1 >= 210 && y2 >= 180) || total7d >= 1200) {
    return {
      multiplier: 0.72,
      note: 'Heavy last 7 days → easing off today to prevent burnout',
      needsLightDay: false,
    };
  }

  if (y1 >= 180 || total7d >= 900) {
    return {
      multiplier: 0.84,
      note: 'High recent study volume → lighter pace today',
      needsLightDay: false,
    };
  }

  return { multiplier: 1.0, note: null, needsLightDay: false };
}

/**
 * Computes the study time budget respecting:
 * - Hard caps: 3h (180 min) on school days, 5h (300 min) ceiling on free/weekend/holiday days
 * - Realistic free-day target (~2.5-3.5h, NOT 5h marathon)
 * - Energy level, heavy day, late return, short sleep window, 7-day fatigue, and exam closeness
 */
export function computeStudyBudgetMinutes(options: {
  isSchoolDay: boolean;
  dayType?: DayType;
  energy: EnergyLevel;
  heavyDay: boolean;
  lateByMinutes: number;
  sleepHours?: number;
  nearestExamDays?: number | null;
  recent7Days?: RecentStudyDayLoad[];
  planDate?: string;
}): { capMinutes: number; budgetMinutes: number; adjustmentNote: string | null } {
  const dayType: DayType =
    options.dayType ?? (options.isSchoolDay ? 'school_day' : 'free_day');
  const isSchool = dayType === 'school_day';
  const capMinutes = isSchool ? SCHOOL_DAY_MAX_MINUTES : FREE_DAY_MAX_MINUTES;
  const notes: string[] = [];

  // Baseline target:
  // - School days: 180 for high energy (legacy invariant), ~135 ok, ~90 low
  // - Free/weekend/holiday days: realistic 2.5-3.5h target (180 ok, 210 high, 110 low), NOT 300!
  let baseTarget: number;
  if (isSchool) {
    baseTarget = SCHOOL_DAY_MAX_MINUTES;
  } else if (dayType === 'weekend') {
    baseTarget = 165; // ~2h45 relaxed weekend default
  } else {
    baseTarget = FREE_DAY_REALISTIC_TARGET_MINUTES; // 180 min (3h)
  }

  let multiplier = 1.0;

  if (options.energy === 'low') {
    multiplier *= 0.55;
    notes.push('Low energy → lighter sessions');
  } else if (options.energy === 'high') {
    if (!isSchool) {
      baseTarget = dayType === 'weekend' ? 195 : 210; // 3.25h - 3.5h realistic peak
    }
  } else if (!isSchool && options.energy === 'ok' && options.heavyDay) {
    multiplier *= 0.8;
  } else if (isSchool && options.energy === 'ok') {
    // Wait: preserve computeStudyBudgetMinutes scaling on direct calls too
    multiplier *= options.heavyDay ? 0.8 : 0.85;
  }

  if (options.heavyDay) {
    multiplier *= options.energy === 'low' ? 0.85 : 0.78;
    notes.push('Heavy day → extra rest & shorter study target');
  }

  if (isSchool && options.lateByMinutes >= 30) {
    if (options.lateByMinutes >= 90) {
      multiplier *= 0.55;
      notes.push(`Late return (+${options.lateByMinutes} min) → reduced work`);
    } else {
      multiplier *= 0.75;
      notes.push(`Late return (+${options.lateByMinutes} min) → lighter evening`);
    }
  }

  if (typeof options.sleepHours === 'number' && options.sleepHours < 6.75) {
    multiplier *= 0.85;
    notes.push(`Short sleep window (${options.sleepHours.toFixed(1)}h) → eased load`);
  }

  const hasImmediateExam =
    options.nearestExamDays !== null &&
    options.nearestExamDays !== undefined &&
    options.nearestExamDays >= 0 &&
    options.nearestExamDays <= 2;

  if (options.recent7Days && options.planDate) {
    const fatigue = computeSevenDayFatigueAdjustment(
      options.recent7Days,
      options.planDate,
      hasImmediateExam,
    );
    multiplier *= fatigue.multiplier;
    if (fatigue.note) notes.push(fatigue.note);
  }

  // Modest exam closeness bump (still stays cleanly below 5h ceiling on free days and 3h on school days)
  if (
    options.nearestExamDays !== null &&
    options.nearestExamDays !== undefined &&
    options.nearestExamDays >= 0 &&
    options.nearestExamDays <= 3 &&
    options.energy !== 'low' &&
    !options.heavyDay
  ) {
    if (!isSchool) {
      multiplier *= options.nearestExamDays <= 1 ? 1.18 : 1.1;
      notes.push('Upcoming exam soon → slightly prioritized focus');
    } else {
      notes.push('Upcoming exam soon → focused afternoon & evening review');
    }
  }

  const rawScaled = Math.round((baseTarget * multiplier) / 5) * 5;
  const bounded = Math.min(capMinutes, Math.max(MIN_STUDY_BLOCK_MINUTES, rawScaled));
  return {
    capMinutes,
    budgetMinutes: bounded,
    adjustmentNote: notes.length > 0 ? notes.join(' · ') : null,
  };
}

export function chooseStudyBlockMinutes(
  energy: EnergyLevel,
  remainingBudget: number,
  preferredBlockMinutes: number = DEFAULT_PREFERRED_BLOCK_MINUTES,
): number {
  const pref = Math.min(
    MAX_STUDY_BLOCK_MINUTES,
    Math.max(MIN_STUDY_BLOCK_MINUTES, Math.round(preferredBlockMinutes || DEFAULT_PREFERRED_BLOCK_MINUTES)),
  );
  const target =
    energy === 'low'
      ? Math.min(35, pref)
      : energy === 'high'
        ? pref
        : Math.min(pref, Math.max(30, pref - 5));
  const rounded = Math.round(target / 5) * 5;
  const clamped = Math.min(MAX_STUDY_BLOCK_MINUTES, Math.max(MIN_STUDY_BLOCK_MINUTES, rounded));
  if (remainingBudget <= clamped && remainingBudget >= MIN_STUDY_BLOCK_MINUTES) {
    return remainingBudget;
  }
  if (
    remainingBudget > clamped &&
    remainingBudget < clamped + MIN_STUDY_BLOCK_MINUTES &&
    remainingBudget >= 2 * MIN_STUDY_BLOCK_MINUTES
  ) {
    return Math.ceil(remainingBudget / 2 / 5) * 5;
  }
  return Math.min(clamped, remainingBudget > 0 ? remainingBudget : clamped);
}

export function rankCourseCandidates(options: {
  planDate: string;
  courses: PlannerCourseInput[];
  deadlines: PlannerDeadlineInput[];
  dismissalStats: DismissalStat[];
}): RankedCourseCandidate[] {
  const statByKey = new Map(options.dismissalStats.map((s) => [s.subjectKey, s]));
  const courseMap = new Map<string, PlannerCourseInput>();

  for (const c of options.courses) {
    const code = c.courseCode.trim().toUpperCase();
    courseMap.set(code, { ...c, courseCode: code });
  }

  const activeDeadlinesByCourse = new Map<string, PlannerDeadlineInput[]>();
  for (const d of options.deadlines) {
    if (d.isCompleted) continue;
    const diff = daysBetweenDateKeys(options.planDate, d.dueDate);
    if (diff < -1) continue;
    const code = d.courseCode.trim().toUpperCase();
    const list = activeDeadlinesByCourse.get(code) ?? [];
    list.push(d);
    activeDeadlinesByCourse.set(code, list);
    if (!courseMap.has(code)) {
      courseMap.set(code, {
        courseCode: code,
        courseName: d.courseName || code,
        creditValue: 3,
        grade: null,
        percentMark: null,
        earnsCredit: null,
        isWeak: false,
        isResit: false,
        resitStatus: null,
        missingWeeklyHours: 0,
        excluded: false,
      });
    }
  }

  const ranked: RankedCourseCandidate[] = [];

  for (const course of courseMap.values()) {
    const courseDeadlines = activeDeadlinesByCourse.get(course.courseCode) ?? [];
    if (course.excluded && courseDeadlines.length === 0) continue;

    let score = 0;
    const reasons: string[] = [];
    let hasUrgentDeadline = false;
    let nearestDeadlineDays: number | null = null;
    let nearestExamDays: number | null = null;

    if (courseDeadlines.length > 0) {
      let bestBonus = 0;
      let bestReason = '';
      for (const d of courseDeadlines) {
        const days = daysBetweenDateKeys(options.planDate, d.dueDate);
        if (nearestDeadlineDays === null || days < nearestDeadlineDays) {
          nearestDeadlineDays = days;
        }
        if (d.kind === 'exam' && (nearestExamDays === null || days < nearestExamDays)) {
          nearestExamDays = days;
        }
        const kindLabel = d.kind === 'exam' ? 'Exam' : 'Assignment';
        const kindBoost = d.kind === 'exam' ? 15 : 8;
        let closeness = 0;
        let whenText = '';
        if (days <= 0) {
          closeness = 70;
          whenText = days === 0 ? 'due today' : 'overdue';
          hasUrgentDeadline = true;
        } else if (days <= 2) {
          closeness = 58;
          whenText = days === 1 ? 'tomorrow' : `in ${days} days`;
          hasUrgentDeadline = true;
        } else if (days <= 3) {
          closeness = 48;
          whenText = `in ${days} days`;
          hasUrgentDeadline = true;
        } else if (days <= 7) {
          closeness = 34;
          whenText = `in ${days} days`;
        } else if (days <= 14) {
          closeness = 18;
          whenText = `in ${days} days`;
        } else if (days <= 30) {
          closeness = 8;
          whenText = `in ${days} days`;
        }
        const total = closeness + (closeness > 0 ? kindBoost : 0);
        if (total > bestBonus) {
          bestBonus = total;
          bestReason = `${kindLabel} ${whenText} (${d.title})`;
        }
      }
      if (bestBonus > 0) {
        score += bestBonus;
        reasons.push(bestReason);
      }
    }

    const hasUrgentExam =
      nearestExamDays !== null && nearestExamDays <= CARRY_OVER_EXAM_URGENT_DAYS;
    const isCarryOverLight = Boolean(
      course.isCarryOver && course.isActiveThisYear === false && !hasUrgentExam,
    );

    const isResitActive = !isCarryOverLight && course.isResit && course.resitStatus !== 'passed';

    if (isCarryOverLight) {
      // Non-active carry-overs stay strictly lower priority than active current courses
      // unless an exam is approaching soon (<= 14 days).
      score = CARRY_OVER_LIGHT_PRIORITY_SCORE;
      reasons.length = 0;
      reasons.push('Carry-over · light 1–2×/week review');
    } else {
      if (isResitActive) {
        score += 36;
        reasons.push(course.resitStatus === 'registered' ? 'Resit registered' : 'Resit pending');
      }

      if (course.isWeak || course.earnsCredit === false) {
        score += 28;
        if (course.grade) {
          reasons.push(`Weak grade (${course.grade})`);
        } else {
          reasons.push('Needs extra support');
        }
      }

      if (course.creditValue > 0) {
        const creditPts = Math.min(20, course.creditValue * 3);
        score += creditPts;
        reasons.push(`${course.creditValue} credit${course.creditValue === 1 ? '' : 's'}`);
      }

      if (course.missingWeeklyHours > 0.1) {
        const missingPts = Math.min(24, course.missingWeeklyHours * 6);
        score += missingPts;
        const rounded = Math.round(course.missingWeeklyHours * 10) / 10;
        reasons.push(`${rounded}h missing this week`);
      }

      // Ensure active current courses always stay above light carry-over score (4)
      if (score < 10) {
        score = 10;
        if (reasons.length === 0) reasons.push('Keep steady progress');
      }
    }

    const stat = statByKey.get(`course:${course.courseCode}`);
    const dismissedCount = stat?.dismissedCount ?? 0;
    const acceptedCount = stat?.acceptedCount ?? 0;
    const rawSuppressed = isSubjectSuppressed(stat);
    const suppressed = rawSuppressed && !hasUrgentDeadline && !isResitActive;

    if (rawSuppressed && (hasUrgentDeadline || isResitActive)) {
      reasons.push('Included despite past dismissals (urgent)');
    } else if (!suppressed && !isCarryOverLight && dismissedCount >= 2) {
      score = Math.max(10, score - 25);
      reasons.push('Lowered after recent dismissals');
    }

    ranked.push({
      courseCode: course.courseCode,
      courseName: course.courseName,
      creditValue: course.creditValue,
      score: Math.round(score * 10) / 10,
      reasons,
      hasUrgentDeadline,
      nearestDeadlineDays,
      nearestExamDays,
      isResitActive,
      isCarryOverLight,
      weeklyCarryOverSessions: course.weeklyCarryOverSessions ?? 0,
      missingWeeklyHours: course.missingWeeklyHours,
      suppressed,
      dismissedCount,
      acceptedCount,
    });
  }

  return ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.courseCode.localeCompare(b.courseCode);
  });
}

export interface Interval {
  start: number;
  end: number;
  label?: string;
}

export function getDayBlockedIntervals(options: {
  settings: NormalizedPlannerSettings;
  planDate: string;
  dayType: DayType;
  returnTimeOverride: string | null;
  windowStart: number;
  windowEnd: number;
}): { merged: Interval[]; school: Interval | null; meals: Interval[]; commitments: Interval[] } {
  const { settings, planDate, dayType, returnTimeOverride, windowStart, windowEnd } = options;
  const dow = getDayOfWeekFromDateKey(planDate);
  const raw: Interval[] = [];
  const meals: Interval[] = [];
  const commitments: Interval[] = [];

  const school = resolveDaySchoolInterval(settings, planDate, dayType, returnTimeOverride);
  if (school && school.end > windowStart && school.start < windowEnd) {
    raw.push({ start: Math.max(school.start, windowStart), end: Math.min(school.end, windowEnd), label: 'School' });
  }

  for (const meal of settings.meals) {
    const s = toDayTimelineMinutes(meal.startTime);
    let e = toDayTimelineMinutes(meal.endTime);
    if (s === null || e === null) continue;
    if (e <= s) e += 1440;
    if (e <= windowStart || s >= windowEnd) continue;
    const iv = { start: Math.max(s, windowStart), end: Math.min(e, windowEnd), label: meal.label };
    meals.push(iv);
    raw.push(iv);
  }

  for (const c of settings.fixedCommitments) {
    if (!Array.isArray(c.days) || !c.days.includes(dow)) continue;
    const s = toDayTimelineMinutes(c.startTime);
    let e = toDayTimelineMinutes(c.endTime);
    if (s === null || e === null) continue;
    if (e <= s) e += 1440;
    if (e <= windowStart || s >= windowEnd) continue;
    const iv = { start: Math.max(s, windowStart), end: Math.min(e, windowEnd), label: c.label };
    commitments.push(iv);
    raw.push(iv);
  }

  raw.sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const iv of raw) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }
  return { merged, school, meals, commitments };
}

function findNextAvailableSlot(
  cursor: number,
  duration: number,
  limitEnd: number,
  blocked: Interval[],
): Interval | null {
  let start = Math.ceil(cursor / 5) * 5;
  while (start + duration <= limitEnd) {
    const end = start + duration;
    const conflict = blocked.find((b) => start < b.end && end > b.start);
    if (!conflict) {
      return { start, end };
    }
    start = Math.ceil(conflict.end / 5) * 5;
  }
  return null;
}

function pickRelaxActivity(
  activities: RelaxationActivity[],
  dismissalStats: DismissalStat[],
  planDate: string,
): { activity: RelaxationActivity; suppressed: SuppressedSuggestion[] } {
  const statByKey = new Map(dismissalStats.map((s) => [s.subjectKey, s]));
  const fallback: RelaxationActivity = {
    id: 'default-relax',
    label: 'Stretch, music or short walk',
    durationMinutes: 25,
  };

  if (!activities || activities.length === 0) {
    return { activity: fallback, suppressed: [] };
  }

  const suppressed: SuppressedSuggestion[] = [];
  const eligible: RelaxationActivity[] = [];
  for (const a of activities) {
    const key = `relax:${a.label.trim().toLowerCase()}`;
    const stat = statByKey.get(key);
    if (isSubjectSuppressed(stat)) {
      suppressed.push({
        subjectKey: key,
        label: a.label,
        itemType: 'relax',
        dismissedCount: stat?.dismissedCount ?? 0,
        acceptedCount: stat?.acceptedCount ?? 0,
      });
    } else {
      eligible.push(a);
    }
  }

  const pool = eligible.length > 0 ? eligible : activities;
  const dayHash = Number.parseInt(planDate.replace(/-/g, ''), 10) || 0;
  const picked = pool[dayHash % pool.length];
  return {
    activity: {
      ...picked,
      durationMinutes: Math.min(60, Math.max(10, Math.round(picked.durationMinutes || 25))),
    },
    suppressed,
  };
}

function buildSuggestedTopicForCourse(
  candidate: RankedCourseCandidate,
  weakTopics: PlannerWeakTopicSeed[],
  deadlines: PlannerDeadlineInput[],
): { topic: string; source: string } {
  const wt = weakTopics.find((w) => w.courseCode.toUpperCase() === candidate.courseCode);
  if (wt) {
    return {
      topic: `Review ${wt.topic}`,
      source: 'local_weak_topic',
    };
  }
  const activeDeadline = deadlines.find(
    (d) => !d.isCompleted && d.courseCode.trim().toUpperCase() === candidate.courseCode,
  );
  if (activeDeadline) {
    return {
      topic: `Prepare for ${activeDeadline.title}`,
      source: 'deadline',
    };
  }
  if (candidate.isCarryOverLight) {
    return {
      topic: `Light recall on ${candidate.courseCode} carry-over fundamentals`,
      source: 'carry_over',
    };
  }
  if (candidate.isResitActive) {
    return {
      topic: `Core problem practice for ${candidate.courseCode} resit`,
      source: 'resit',
    };
  }
  return {
    topic: `Active recall & key concepts in ${candidate.courseName}`,
    source: 'course_focus',
  };
}

/**
 * Computes which sessions should be active on this day and how the budget distributes across them.
 */
function resolveSessionsForDay(
  settings: NormalizedPlannerSettings,
  dayType: DayType,
  earliestStudyStart: number,
  maxEndForStudy: number,
  budgetMinutes: number,
): Array<{ period: SessionPeriod; start: number; end: number; targetMinutes: number }> {
  const preferred = settings.preferredSessions;
  const eligiblePeriods: SessionPeriod[] =
    dayType === 'school_day'
      ? preferred.filter((p) => p !== 'morning')
      : [...preferred];

  const activePeriods =
    eligiblePeriods.length > 0
      ? eligiblePeriods
      : dayType === 'school_day'
        ? (['afternoon', 'night'] as SessionPeriod[])
        : (['morning', 'afternoon', 'night'] as SessionPeriod[]);

  const windows: Array<{ period: SessionPeriod; start: number; end: number }> = [];
  for (const period of activePeriods) {
    const win = settings.sessionWindows[period];
    const ws = toDayTimelineMinutes(win.startTime) ?? 8 * 60;
    let we = toDayTimelineMinutes(win.endTime) ?? 22 * 60;
    if (we <= ws) we += 1440;
    const clampedStart = Math.max(ws, earliestStudyStart);
    const clampedEnd = Math.min(we, maxEndForStudy);
    if (clampedEnd - clampedStart >= MIN_STUDY_BLOCK_MINUTES) {
      windows.push({ period, start: clampedStart, end: clampedEnd });
    }
  }

  // Fallback if custom windows leave zero overlap with available hours before bedtime
  if (windows.length === 0 && maxEndForStudy - earliestStudyStart >= MIN_STUDY_BLOCK_MINUTES) {
    const fallbackPeriod: SessionPeriod =
      earliestStudyStart < 12 * 60 ? 'morning' : earliestStudyStart < 18 * 60 ? 'afternoon' : 'night';
    windows.push({
      period: fallbackPeriod,
      start: earliestStudyStart,
      end: maxEndForStudy,
    });
  }

  if (windows.length === 0) return [];

  // Allocate budget fairly across available sessions (respecting 1..3 blocks per session)
  const perSessionBase = Math.floor(budgetMinutes / windows.length / 5) * 5;
  let remainder = budgetMinutes - perSessionBase * windows.length;
  return windows.map((w, idx) => {
    const bump = idx === 0 && remainder > 0 ? remainder : 0;
    remainder -= bump;
    return {
      ...w,
      targetMinutes: Math.max(MIN_STUDY_BLOCK_MINUTES, perSessionBase + bump),
    };
  });
}

/**
 * Generates today's adaptive session-based study plan in Africa/Douala local time.
 * Groups study into Morning / Afternoon / Night sessions (1-3 blocks per session,
 * short breaks inside, long >= 45 min gaps between sessions, protected meals & school).
 */
export function generateDailyStudyPlan(input: {
  settings: PlannerSettingsInput;
  checkin: PlannerCheckinInput;
  courses: PlannerCourseInput[];
  deadlines: PlannerDeadlineInput[];
  dismissalStats: DismissalStat[];
  recent7Days?: RecentStudyDayLoad[];
  weakTopics?: PlannerWeakTopicSeed[];
  instruction?: string | null;
  nowMinutes?: number;
}): GeneratedDayPlan {
  const settings = normalizePlannerSettings(input.settings);
  const { checkin } = input;
  const dayType = inferDayType(checkin);
  const isSchoolDay = dayType === 'school_day';

  const wakeMin = parseTimeToMinutes(settings.wakeTime) ?? 6 * 60 + 30;
  const bedtimeMin = resolveBedtimeMinutes(settings.bedtime);
  const sleepHours = Math.max(0, (wakeMin + 1440 - bedtimeMin) / 60);

  const usualSchool = resolveDaySchoolInterval(settings, checkin.planDate, 'school_day', null);
  const usualReturnMin = usualSchool?.end ?? (parseTimeToMinutes(settings.usualReturnTime) ?? 15 * 60 + 30);
  const effectiveReturnMin = isSchoolDay
    ? parseTimeToMinutes(checkin.returnTime ?? settings.usualReturnTime) ?? usualReturnMin
    : Math.max(wakeMin + 60, DEFAULT_FREE_DAY_START_MINUTES);

  const lateByMinutes = isSchoolDay ? Math.max(0, effectiveReturnMin - usualReturnMin) : 0;

  const ranked = rankCourseCandidates({
    planDate: checkin.planDate,
    courses: input.courses,
    deadlines: input.deadlines,
    dismissalStats: input.dismissalStats,
  });

  const nearestExamDays = ranked.reduce<number | null>((best, c) => {
    if (c.nearestExamDays === null) return best;
    return best === null || c.nearestExamDays < best ? c.nearestExamDays : best;
  }, null);

  let { capMinutes, budgetMinutes, adjustmentNote } = computeStudyBudgetMinutes({
    isSchoolDay,
    dayType,
    energy: checkin.energy,
    heavyDay: checkin.heavyDay,
    lateByMinutes,
    sleepHours,
    nearestExamDays,
    recent7Days: input.recent7Days,
    planDate: checkin.planDate,
  });

  // Honor student quick/free-text instruction hints in the rule-based engine too
  const instr = (input.instruction ?? '').toLowerCase();
  if (instr.includes('lighter') || instr.includes('light') || instr.includes('tired') || instr.includes('less')) {
    budgetMinutes = Math.max(MIN_STUDY_BLOCK_MINUTES, Math.round((budgetMinutes * 0.65) / 5) * 5);
    adjustmentNote = [adjustmentNote, 'Lighter adjustment requested'].filter(Boolean).join(' · ');
  } else if (instr.includes('heavier') || instr.includes('more') || instr.includes('push')) {
    budgetMinutes = Math.min(capMinutes, Math.round((budgetMinutes * 1.2) / 5) * 5);
  }
  let adjustedSettings = settings;
  if (instr.includes('night') || instr.includes('evening')) {
    adjustedSettings = { ...settings, preferredSessions: ['night'] };
  } else if (instr.includes('morning')) {
    adjustedSettings = { ...settings, preferredSessions: isSchoolDay ? ['afternoon', 'night'] : ['morning', 'afternoon'] };
  } else if (instr.includes('afternoon')) {
    adjustedSettings = { ...settings, preferredSessions: ['afternoon'] };
  }

  const rawStart =
    input.nowMinutes !== undefined
      ? Math.max(effectiveReturnMin, Math.ceil(input.nowMinutes / 5) * 5)
      : effectiveReturnMin;

  const { merged: blocked } = getDayBlockedIntervals({
    settings: adjustedSettings,
    planDate: checkin.planDate,
    dayType,
    returnTimeOverride: checkin.returnTime,
    windowStart: Math.min(wakeMin, rawStart),
    windowEnd: bedtimeMin,
  });

  const suppressedCourses: SuppressedSuggestion[] = ranked
    .filter((c) => c.suppressed)
    .map((c) => ({
      subjectKey: `course:${c.courseCode}`,
      label: `${c.courseCode} · ${c.courseName}`,
      itemType: 'study' as const,
      dismissedCount: c.dismissedCount,
      acceptedCount: c.acceptedCount,
    }));

  const planDayOfWeek = getDayOfWeekFromDateKey(checkin.planDate);
  const isSpareTimeDay = !isSchoolDay && budgetMinutes >= 90;
  const eligibleCourses = ranked.filter((c) => {
    if (c.suppressed) return false;
    if (c.isCarryOverLight) {
      return shouldIncludeCarryOverToday({
        dayOfWeek: planDayOfWeek,
        courseCode: c.courseCode,
        weeklyCarryOverSessions: c.weeklyCarryOverSessions ?? 0,
        hasUrgentExam:
          c.nearestExamDays !== null && c.nearestExamDays <= CARRY_OVER_EXAM_URGENT_DAYS,
        isSpareTimeDay,
      });
    }
    return true;
  });
  const { activity: relaxActivity, suppressed: suppressedRelax } = pickRelaxActivity(
    adjustedSettings.relaxationActivities,
    input.dismissalStats,
    checkin.planDate,
  );

  const items: GeneratedPlanItem[] = [];
  let cursor = Math.max(wakeMin, rawStart);
  let sortOrder = 0;

  if (cursor + MIN_STUDY_BLOCK_MINUTES > bedtimeMin) {
    return {
      planDate: checkin.planDate,
      dayType,
      isSchoolDay,
      capMinutes,
      effectiveStudyBudgetMinutes: 0,
      plannedStudyMinutes: 0,
      summaryNote: 'Too close to bedtime to add study blocks. Rest up for tomorrow.',
      planSource: 'rules',
      items: [],
      suppressed: [...suppressedCourses, ...suppressedRelax],
    };
  }

  // 1. After-school decompression rest first on school days
  if (isSchoolDay) {
    const restDur = checkin.heavyDay || checkin.energy === 'low' ? HEAVY_DAY_REST_MINUTES : DEFAULT_REST_MINUTES;
    const restSlot = findNextAvailableSlot(cursor, restDur, bedtimeMin, blocked);
    if (restSlot) {
      items.push({
        sortOrder: sortOrder++,
        itemType: 'rest',
        sessionPeriod: null,
        subjectKey: 'rest:after_school',
        courseCode: null,
        courseName: null,
        creditValue: null,
        title: 'Rest & unwind after school',
        startTime: formatMinutesToTime(restSlot.start),
        endTime: formatMinutesToTime(restSlot.end),
        durationMinutes: restDur,
        priorityScore: 0,
        reason:
          checkin.heavyDay || checkin.energy === 'low'
            ? 'Rest after a heavy/low-energy school day before studying'
            : 'Decompress after school before your afternoon/night session',
      });
      cursor = restSlot.end;
    }
  }

  const relaxDur = relaxActivity.durationMinutes;
  const maxEndForStudy = bedtimeMin - relaxDur - (checkin.energy === 'low' ? 10 : 0);

  const sessions = resolveSessionsForDay(
    adjustedSettings,
    dayType,
    cursor,
    maxEndForStudy,
    budgetMinutes,
  );

  let plannedStudyMinutes = 0;
  let remainingBudget = budgetMinutes;
  const dailyUsageCount = new Map<string, number>();
  let lastSessionEnd: number | null = null;
  const weakTopics = input.weakTopics ?? [];

  for (let sIdx = 0; sIdx < sessions.length; sIdx += 1) {
    const session = sessions[sIdx];
    if (eligibleCourses.length === 0) break;
    if (remainingBudget < MIN_STUDY_BLOCK_MINUTES || plannedStudyMinutes + MIN_STUDY_BLOCK_MINUTES > capMinutes) {
      break;
    }

    // Enforce long rest/leisure gap (>= 45 min) between distinct sessions
    let sessionCursor = Math.max(cursor, session.start);
    if (lastSessionEnd !== null) {
      sessionCursor = Math.max(sessionCursor, lastSessionEnd + MIN_INTER_SESSION_GAP_MINUTES);
    }

    const sessionLimitEnd = Math.min(session.end, maxEndForStudy);
    if (sessionCursor + MIN_STUDY_BLOCK_MINUTES > sessionLimitEnd) continue;

    const remainingSessions = Math.max(1, sessions.length - sIdx);
    const dynamicFairTarget = Math.ceil(remainingBudget / remainingSessions / 5) * 5;
    let sessionBudget = Math.min(
      Math.max(session.targetMinutes, dynamicFairTarget) + (sIdx === sessions.length - 1 ? remainingBudget : 0),
      remainingBudget,
      capMinutes - plannedStudyMinutes,
    );
    // Do not dump leftover from previous sessions above realistic per-session limit (max 3 blocks * pref)
    sessionBudget = Math.min(
      sessionBudget,
      MAX_BLOCKS_PER_SESSION * adjustedSettings.preferredBlockMinutes,
    );

    const sessionCoursesUsed = new Set<string>();
    let blocksInSession = 0;
    let sessionStudyEnd: number | null = null;

    while (
      blocksInSession < MAX_BLOCKS_PER_SESSION &&
      sessionBudget >= MIN_STUDY_BLOCK_MINUTES &&
      remainingBudget >= MIN_STUDY_BLOCK_MINUTES &&
      plannedStudyMinutes + MIN_STUDY_BLOCK_MINUTES <= capMinutes
    ) {
      // Pick top course balancing urgency, active-course priority, and diversity inside the session & day
      let candidate: RankedCourseCandidate | null = null;
      let bestEff = -Infinity;
      const activeAvailable = eligibleCourses.some((c) => {
        if (c.isCarryOverLight) return false;
        if (sessionCoursesUsed.size >= MAX_COURSES_PER_SESSION && !sessionCoursesUsed.has(c.courseCode)) {
          return false;
        }
        return true;
      });
      const scheduledActiveCount = Array.from(dailyUsageCount.entries()).reduce((sum, [code, cnt]) => {
        const match = eligibleCourses.find((e) => e.courseCode === code);
        return match && !match.isCarryOverLight ? sum + cnt : sum;
      }, 0);

      for (const c of eligibleCourses) {
        // Respect max 3 distinct courses per session
        if (sessionCoursesUsed.size >= MAX_COURSES_PER_SESSION && !sessionCoursesUsed.has(c.courseCode)) {
          continue;
        }
        const dailyUsed = dailyUsageCount.get(c.courseCode) ?? 0;
        // Cap non-active carry-overs at 1 short review block per day
        if (c.isCarryOverLight && dailyUsed >= 1) {
          continue;
        }
        // Always schedule at least one current active course before a light carry-over (if any exist)
        if (c.isCarryOverLight && activeAvailable && scheduledActiveCount === 0 && !isSpareTimeDay) {
          continue;
        }
        const inSession = sessionCoursesUsed.has(c.courseCode) ? 1 : 0;
        const penalty = dailyUsed * (c.hasUrgentDeadline ? 18 : 38) + inSession * 32;
        const eff = c.score - penalty;
        if (eff > bestEff) {
          bestEff = eff;
          candidate = c;
        }
      }
      if (!candidate) break;

      const desiredDuration = Math.min(
        chooseStudyBlockMinutes(
          checkin.energy,
          Math.min(sessionBudget, remainingBudget),
          adjustedSettings.preferredBlockMinutes,
        ),
        capMinutes - plannedStudyMinutes,
        candidate.isCarryOverLight ? CARRY_OVER_LIGHT_BLOCK_MAX_MINUTES : MAX_STUDY_BLOCK_MINUTES,
      );
      if (desiredDuration < MIN_STUDY_BLOCK_MINUTES) break;

      let slot = findNextAvailableSlot(sessionCursor, desiredDuration, sessionLimitEnd, blocked);
      let actualDuration = desiredDuration;
      if (!slot && desiredDuration > MIN_STUDY_BLOCK_MINUTES) {
        slot = findNextAvailableSlot(sessionCursor, MIN_STUDY_BLOCK_MINUTES, sessionLimitEnd, blocked);
        actualDuration = MIN_STUDY_BLOCK_MINUTES;
      }
      if (!slot) break;

      const { topic, source } = buildSuggestedTopicForCourse(candidate, weakTopics, input.deadlines);
      const sessionLabel =
        session.period === 'morning' ? 'Morning' : session.period === 'afternoon' ? 'Afternoon' : 'Night';

      items.push({
        sortOrder: sortOrder++,
        itemType: 'study',
        sessionPeriod: session.period,
        subjectKey: `course:${candidate.courseCode}`,
        courseCode: candidate.courseCode,
        courseName: candidate.courseName,
        creditValue: candidate.creditValue,
        title: `${candidate.courseCode} — ${candidate.courseName}`,
        startTime: formatMinutesToTime(slot.start),
        endTime: formatMinutesToTime(slot.end),
        durationMinutes: actualDuration,
        priorityScore: candidate.score,
        reason: `${sessionLabel} session · ${candidate.reasons.slice(0, 2).join(' · ')}`,
        suggestedTopic: topic,
        topicSource: source,
      });

      sessionCursor = slot.end;
      cursor = slot.end;
      sessionStudyEnd = slot.end;
      blocksInSession += 1;
      plannedStudyMinutes += actualDuration;
      remainingBudget -= actualDuration;
      sessionBudget -= actualDuration;
      sessionCoursesUsed.add(candidate.courseCode);
      dailyUsageCount.set(candidate.courseCode, (dailyUsageCount.get(candidate.courseCode) ?? 0) + 1);

      // Add a short inside-session break ONLY if another block will follow in this same session
      if (
        blocksInSession < MAX_BLOCKS_PER_SESSION &&
        sessionBudget >= MIN_STUDY_BLOCK_MINUTES &&
        remainingBudget >= MIN_STUDY_BLOCK_MINUTES &&
        plannedStudyMinutes + MIN_STUDY_BLOCK_MINUTES <= capMinutes
      ) {
        const breakSlot = findNextAvailableSlot(
          sessionCursor,
          DEFAULT_BREAK_MINUTES,
          sessionLimitEnd - MIN_STUDY_BLOCK_MINUTES,
          blocked,
        );
        if (!breakSlot) break;
        items.push({
          sortOrder: sortOrder++,
          itemType: 'break',
          sessionPeriod: session.period,
          subjectKey: 'break:short',
          courseCode: null,
          courseName: null,
          creditValue: null,
          title: 'Short reset break (water & stretch)',
          startTime: formatMinutesToTime(breakSlot.start),
          endTime: formatMinutesToTime(breakSlot.end),
          durationMinutes: DEFAULT_BREAK_MINUTES,
          priorityScore: 0,
          reason: `Short ${DEFAULT_BREAK_MINUTES}-min pause inside your ${session.period} session`,
        });
        sessionCursor = breakSlot.end;
        cursor = breakSlot.end;
      }
    }

    if (sessionStudyEnd !== null) {
      lastSessionEnd = sessionStudyEnd;
    }
  }

  // 2. Protected wind-down relaxation activity before bedtime
  const relaxSlot = findNextAvailableSlot(cursor, relaxDur, bedtimeMin, blocked);
  if (relaxSlot) {
    items.push({
      sortOrder: sortOrder++,
      itemType: 'relax',
      sessionPeriod: null,
      subjectKey: `relax:${relaxActivity.label.trim().toLowerCase()}`,
      courseCode: null,
      courseName: null,
      creditValue: null,
      title: relaxActivity.label,
      startTime: formatMinutesToTime(relaxSlot.start),
      endTime: formatMinutesToTime(relaxSlot.end),
      durationMinutes: relaxDur,
      priorityScore: 0,
      reason: 'Protected wind-down before bedtime',
    });
  }

  const dayLabel =
    dayType === 'school_day'
      ? 'School day'
      : dayType === 'weekend'
        ? 'Weekend'
        : dayType === 'holiday'
          ? 'Holiday'
          : 'Free day';
  const sessionCounts = new Set(items.filter((i) => i.itemType === 'study' && i.sessionPeriod).map((i) => i.sessionPeriod));
  const parts: string[] = [
    `${dayLabel} · ${plannedStudyMinutes} min across ${sessionCounts.size} ${sessionCounts.size === 1 ? 'session' : 'sessions'} (max ${Math.round(capMinutes / 60)}h)`,
  ];
  if (adjustmentNote) parts.push(adjustmentNote);
  if (eligibleCourses.length === 0) {
    parts.push('Add a course or exam/assignment to generate study blocks');
  }

  return {
    planDate: checkin.planDate,
    dayType,
    isSchoolDay,
    capMinutes,
    effectiveStudyBudgetMinutes: budgetMinutes,
    plannedStudyMinutes,
    summaryNote: parts.join(' · '),
    whyPlan: parts.join(' · '),
    planSource: 'rules',
    items,
    suppressed: [...suppressedCourses, ...suppressedRelax],
  };
}

/**
 * Server-side schedule validator run on every AI-generated schedule (and testable directly).
 * Rejects overlapping commitments/meals/school hours, past-bedtime blocks, cap violations,
 * marathon sessions (>3 blocks or >3 courses per session), missing long inter-session breaks,
 * or hallucinated courses not in the student's active course scope.
 */
export function validateGeneratedPlanSchedule(
  plan: { items: GeneratedPlanItem[] },
  ctx: PlanValidationContext,
): PlanValidationResult {
  const errors: string[] = [];
  const settings = normalizePlannerSettings(ctx.settings);
  const wakeMin = parseTimeToMinutes(settings.wakeTime) ?? 6 * 60 + 30;
  const bedtimeMin = resolveBedtimeMinutes(settings.bedtime);
  const capMinutes =
    ctx.capMinutes ?? (ctx.dayType === 'school_day' ? SCHOOL_DAY_MAX_MINUTES : FREE_DAY_MAX_MINUTES);
  const allowedSet = new Set(ctx.allowedCourseCodes.map((c) => c.trim().toUpperCase()).filter(Boolean));

  const { school, meals, commitments } = getDayBlockedIntervals({
    settings,
    planDate: ctx.planDate,
    dayType: ctx.dayType,
    returnTimeOverride: ctx.returnTime,
    windowStart: wakeMin,
    windowEnd: bedtimeMin,
  });

  if (!Array.isArray(plan.items)) {
    return { ok: false, errors: ['Schedule items must be an array.'] };
  }

  interface ResolvedItem {
    item: GeneratedPlanItem;
    start: number;
    end: number;
  }

  const resolved: ResolvedItem[] = [];
  let totalStudyMinutes = 0;

  for (let idx = 0; idx < plan.items.length; idx += 1) {
    const item = plan.items[idx];
    const s = toDayTimelineMinutes(item.startTime);
    const eRaw = toDayTimelineMinutes(item.endTime);
    if (s === null || eRaw === null) {
      errors.push(`Item #${idx + 1} has invalid startTime/endTime.`);
      continue;
    }
    const e = eRaw <= s ? eRaw + 1440 : eRaw;
    const duration = e - s;
    if (duration <= 0 || duration > 180) {
      errors.push(`Item #${idx + 1} (${item.title}) has invalid duration ${duration} min.`);
      continue;
    }
    if (s < wakeMin) {
      errors.push(`Item "${item.title}" (${item.startTime}) starts before wake time (${settings.wakeTime}).`);
    }
    if (e > bedtimeMin) {
      errors.push(`Item "${item.title}" (${item.endTime}) finishes past bedtime (${settings.bedtime}).`);
    }

    if (item.itemType === 'study') {
      totalStudyMinutes += duration;
      if (duration < MIN_STUDY_BLOCK_MINUTES || duration > MAX_STUDY_BLOCK_MINUTES) {
        errors.push(
          `Study block "${item.title}" must be between ${MIN_STUDY_BLOCK_MINUTES} and ${MAX_STUDY_BLOCK_MINUTES} min (got ${duration}).`,
        );
      }
      if (!item.sessionPeriod || !SESSION_ORDER.includes(item.sessionPeriod)) {
        errors.push(`Study block "${item.title}" is missing a valid sessionPeriod (morning/afternoon/night).`);
      }
      const code = (item.courseCode ?? '').trim().toUpperCase();
      if (!code || !allowedSet.has(code)) {
        errors.push(`Study block uses unknown or inactive course "${item.courseCode ?? 'none'}".`);
      }
      if (school && s < school.end && e > school.start) {
        errors.push(`Study block "${item.title}" (${item.startTime}-${item.endTime}) overlaps school hours.`);
      }
      for (const meal of meals) {
        if (s < meal.end && e > meal.start) {
          errors.push(`Study block "${item.title}" (${item.startTime}-${item.endTime}) overlaps ${meal.label ?? 'meal'}.`);
        }
      }
      for (const c of commitments) {
        if (s < c.end && e > c.start) {
          errors.push(`Study block "${item.title}" (${item.startTime}-${item.endTime}) overlaps commitment "${c.label}".`);
        }
      }
    } else if (item.itemType === 'break') {
      if (duration < 5 || duration > 25) {
        errors.push(`Short break "${item.title}" must be 5-25 min (got ${duration}).`);
      }
    }

    resolved.push({ item, start: s, end: e });
  }

  if (totalStudyMinutes > capMinutes) {
    errors.push(`Total planned study (${totalStudyMinutes} min) exceeds daily cap (${capMinutes} min).`);
  }

  resolved.sort((a, b) => a.start - b.start);
  for (let i = 1; i < resolved.length; i += 1) {
    if (resolved[i].start < resolved[i - 1].end) {
      errors.push(
        `Items "${resolved[i - 1].item.title}" and "${resolved[i].item.title}" overlap in time.`,
      );
    }
  }

  // Validate per-session grouping rules (1-3 blocks, <=3 courses) and inter-session rest gap (>= 45 min)
  const sessionStats = new Map<SessionPeriod, { blocks: number; courses: Set<string>; firstStart: number; lastEnd: number }>();
  for (const r of resolved) {
    if (r.item.itemType !== 'study' || !r.item.sessionPeriod) continue;
    const p = r.item.sessionPeriod;
    const existing = sessionStats.get(p) ?? {
      blocks: 0,
      courses: new Set<string>(),
      firstStart: r.start,
      lastEnd: r.end,
    };
    existing.blocks += 1;
    if (r.item.courseCode) existing.courses.add(r.item.courseCode.toUpperCase());
    existing.firstStart = Math.min(existing.firstStart, r.start);
    existing.lastEnd = Math.max(existing.lastEnd, r.end);
    sessionStats.set(p, existing);
  }

  for (const [period, stat] of sessionStats.entries()) {
    if (stat.blocks > MAX_BLOCKS_PER_SESSION) {
      errors.push(`${period} session has ${stat.blocks} study blocks (max ${MAX_BLOCKS_PER_SESSION}).`);
    }
    if (stat.courses.size > MAX_COURSES_PER_SESSION) {
      errors.push(`${period} session covers ${stat.courses.size} courses (max ${MAX_COURSES_PER_SESSION}).`);
    }
  }

  const orderedPeriods = SESSION_ORDER.filter((p) => sessionStats.has(p));
  for (let i = 1; i < orderedPeriods.length; i += 1) {
    const prev = sessionStats.get(orderedPeriods[i - 1])!;
    const curr = sessionStats.get(orderedPeriods[i])!;
    if (curr.firstStart - prev.lastEnd < MIN_INTER_SESSION_GAP_MINUTES) {
      errors.push(
        `Gap between ${orderedPeriods[i - 1]} and ${orderedPeriods[i]} sessions must be at least ${MIN_INTER_SESSION_GAP_MINUTES} min.`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Validates a student's manual time edit to an existing plan item.
 */
export function validateEditedPlanItemTime(options: {
  itemId: string;
  itemType: PlanItemType;
  startTime: string;
  endTime: string;
  otherItems: Array<{ id: string; title: string; startTime: string; endTime: string }>;
  settings: PlannerSettingsInput;
  planDate: string;
  dayType: DayType;
  returnTime: string | null;
}): { ok: true; durationMinutes: number; sessionPeriod: SessionPeriod | null } | { ok: false; error: string } {
  const settings = normalizePlannerSettings(options.settings);
  const wakeMin = parseTimeToMinutes(settings.wakeTime) ?? 6 * 60 + 30;
  const bedtimeMin = resolveBedtimeMinutes(settings.bedtime);

  const s = toDayTimelineMinutes(options.startTime);
  const eRaw = toDayTimelineMinutes(options.endTime);
  if (s === null || eRaw === null) {
    return { ok: false, error: 'Start and end time must use HH:MM format.' };
  }
  const e = eRaw <= s ? eRaw + 1440 : eRaw;
  const durationMinutes = e - s;
  if (durationMinutes < 10 || durationMinutes > 120) {
    return { ok: false, error: 'Block duration must be between 10 and 120 minutes.' };
  }
  if (options.itemType === 'study' && (durationMinutes < MIN_STUDY_BLOCK_MINUTES || durationMinutes > MAX_STUDY_BLOCK_MINUTES)) {
    return { ok: false, error: `Study blocks must be between ${MIN_STUDY_BLOCK_MINUTES} and ${MAX_STUDY_BLOCK_MINUTES} minutes.` };
  }
  if (s < wakeMin) {
    return { ok: false, error: `Start time cannot be before your wake time (${settings.wakeTime}).` };
  }
  if (e > bedtimeMin) {
    return { ok: false, error: `End time cannot pass your bedtime (${settings.bedtime}).` };
  }

  const { school, meals, commitments } = getDayBlockedIntervals({
    settings,
    planDate: options.planDate,
    dayType: options.dayType,
    returnTimeOverride: options.returnTime,
    windowStart: wakeMin,
    windowEnd: bedtimeMin,
  });

  if (options.itemType === 'study') {
    if (school && s < school.end && e > school.start) {
      return { ok: false, error: 'That time overlaps your school hours.' };
    }
    for (const meal of meals) {
      if (s < meal.end && e > meal.start) {
        return { ok: false, error: `That time overlaps ${meal.label}.` };
      }
    }
    for (const c of commitments) {
      if (s < c.end && e > c.start) {
        return { ok: false, error: `That time overlaps "${c.label}".` };
      }
    }
  }

  for (const other of options.otherItems) {
    if (other.id === options.itemId) continue;
    const os = toDayTimelineMinutes(other.startTime);
    const oeRaw = toDayTimelineMinutes(other.endTime);
    if (os === null || oeRaw === null) continue;
    const oe = oeRaw <= os ? oeRaw + 1440 : oeRaw;
    if (s < oe && e > os) {
      return { ok: false, error: `That time overlaps "${other.title}" (${other.startTime}–${other.endTime}).` };
    }
  }

  const sessionPeriod: SessionPeriod | null =
    options.itemType === 'study' || options.itemType === 'break'
      ? s < 12 * 60
        ? 'morning'
        : s < 18 * 60
          ? 'afternoon'
          : 'night'
      : null;

  return { ok: true, durationMinutes, sessionPeriod };
}
