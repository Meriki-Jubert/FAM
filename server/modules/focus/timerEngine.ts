import { getDoualaPeriodBounds } from './doualaTime.js';

export const CHECKIN_INTERVAL_SECONDS = 45 * 60; // 45 minutes
export const CHECKIN_GRACE_SECONDS = 5 * 60; // 5 minutes to respond
export const MAX_SESSION_SECONDS = 3 * 60 * 60; // 3 hours hard cap

export type FocusSessionStatus = 'running' | 'paused' | 'completed';
export type FocusPauseReason = 'manual' | 'checkin_timeout' | null;
export type FocusEndReason = 'manual' | 'auto_3h' | null;
export type FocusCourseSource = 'result' | 'custom';

export interface FocusSessionStateInput {
  id: string;
  studentId: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  source: FocusCourseSource;
  status: FocusSessionStatus;
  startedAtMs: number;
  lastResumedAtMs: number | null;
  accumulatedSeconds: number;
  lastCheckinAtMs: number | null;
  checkinPromptedAtMs: number | null;
  pauseReason: FocusPauseReason;
  endedAtMs: number | null;
  endReason: FocusEndReason;
  durationSeconds: number;
}

export interface ReconciledSessionResult {
  changed: boolean;
  status: FocusSessionStatus;
  accumulatedSeconds: number;
  durationSeconds: number;
  lastResumedAtMs: number | null;
  lastCheckinAtMs: number | null;
  checkinPromptedAtMs: number | null;
  checkinDeadlineAtMs: number | null;
  checkinPending: boolean;
  pauseReason: FocusPauseReason;
  endedAtMs: number | null;
  endReason: FocusEndReason;
  /** Exact timestamp when a running segment was auto-paused (e.g. promptAtMs on checkin_timeout). */
  pausedAtMs: number | null;
  /** Seconds counted right now (for live UI display & reports). */
  liveElapsedSeconds: number;
  /** Timestamp when running session would hit 3h cap (if running). */
  capAtMs: number | null;
  /** Timestamp when next 45-min check-in prompt fires (if running). */
  nextCheckinAtMs: number | null;
  /** Event triggered by reconciliation, if any (for audit logging). */
  event: 'auto_3h' | 'checkin_timeout' | 'checkin_prompted' | null;
}

/**
 * Pure, server-authoritative anti-cheat state reconciliation:
 * - "Still studying?" check-in prompt triggers after 45 min continuous running.
 * - If unanswered for 5 min (now >= prompt + 5 min), session auto-pauses and time
 *   is counted ONLY up to the prompt timestamp (never the 5 min grace window).
 * - Session auto-stops at exactly 3 hours (10,800 s) total counted study time,
 *   even if the browser/phone was closed long past 3 hours.
 */
export function reconcileTimerState(
  session: FocusSessionStateInput,
  nowMs: number,
): ReconciledSessionResult {
  const baseAccumulated = Math.min(MAX_SESSION_SECONDS, Math.max(0, Math.floor(session.accumulatedSeconds)));

  if (session.status !== 'running' || session.lastResumedAtMs === null) {
    return {
      changed: false,
      status: session.status,
      accumulatedSeconds: baseAccumulated,
      durationSeconds: session.status === 'completed' ? session.durationSeconds : baseAccumulated,
      lastResumedAtMs: null,
      lastCheckinAtMs: session.lastCheckinAtMs,
      checkinPromptedAtMs: null,
      checkinDeadlineAtMs: null,
      checkinPending: false,
      pauseReason: session.pauseReason,
      endedAtMs: session.endedAtMs,
      endReason: session.endReason,
      pausedAtMs: null,
      liveElapsedSeconds: session.status === 'completed' ? session.durationSeconds : baseAccumulated,
      capAtMs: null,
      nextCheckinAtMs: null,
      event: null,
    };
  }

  const resumeMs = session.lastResumedAtMs;
  const effectiveNowMs = Math.max(nowMs, resumeMs);
  const remainingToCapSec = Math.max(0, MAX_SESSION_SECONDS - baseAccumulated);
  const capAtMs = resumeMs + remainingToCapSec * 1000;

  const checkinAnchorMs = session.lastCheckinAtMs ?? resumeMs;
  const promptAtMs = checkinAnchorMs + CHECKIN_INTERVAL_SECONDS * 1000;
  const deadlineAtMs = promptAtMs + CHECKIN_GRACE_SECONDS * 1000;

  // 1) If 3h cap is reached at or before the prompt timestamp, auto-stop at capAtMs.
  if (capAtMs <= promptAtMs && effectiveNowMs >= capAtMs) {
    return {
      changed: true,
      status: 'completed',
      accumulatedSeconds: MAX_SESSION_SECONDS,
      durationSeconds: MAX_SESSION_SECONDS,
      lastResumedAtMs: null,
      lastCheckinAtMs: checkinAnchorMs,
      checkinPromptedAtMs: null,
      checkinDeadlineAtMs: null,
      checkinPending: false,
      pauseReason: null,
      endedAtMs: capAtMs,
      endReason: 'auto_3h',
      pausedAtMs: null,
      liveElapsedSeconds: MAX_SESSION_SECONDS,
      capAtMs: null,
      nextCheckinAtMs: null,
      event: 'auto_3h',
    };
  }

  // 2) If unanswered past prompt + 5 min grace window, auto-pause and count ONLY up to promptAtMs.
  if (effectiveNowMs >= deadlineAtMs && promptAtMs < capAtMs) {
    const countedSegmentSec = Math.max(0, Math.floor((promptAtMs - resumeMs) / 1000));
    const nextAccumulated = Math.min(MAX_SESSION_SECONDS, baseAccumulated + countedSegmentSec);
    return {
      changed: true,
      status: 'paused',
      accumulatedSeconds: nextAccumulated,
      durationSeconds: nextAccumulated,
      lastResumedAtMs: null,
      lastCheckinAtMs: checkinAnchorMs,
      checkinPromptedAtMs: null,
      checkinDeadlineAtMs: null,
      checkinPending: false,
      pauseReason: 'checkin_timeout',
      endedAtMs: null,
      endReason: null,
      pausedAtMs: promptAtMs,
      liveElapsedSeconds: nextAccumulated,
      capAtMs: null,
      nextCheckinAtMs: null,
      event: 'checkin_timeout',
    };
  }

  // 3) If 3h cap reached while within the grace window (before timeout), auto-stop at capAtMs.
  if (effectiveNowMs >= capAtMs) {
    return {
      changed: true,
      status: 'completed',
      accumulatedSeconds: MAX_SESSION_SECONDS,
      durationSeconds: MAX_SESSION_SECONDS,
      lastResumedAtMs: null,
      lastCheckinAtMs: checkinAnchorMs,
      checkinPromptedAtMs: null,
      checkinDeadlineAtMs: null,
      checkinPending: false,
      pauseReason: null,
      endedAtMs: capAtMs,
      endReason: 'auto_3h',
      pausedAtMs: null,
      liveElapsedSeconds: MAX_SESSION_SECONDS,
      capAtMs: null,
      nextCheckinAtMs: null,
      event: 'auto_3h',
    };
  }

  // 4) Prompt is open (45 min elapsed, within 5 min grace window).
  const currentSegmentSec = Math.max(0, Math.floor((effectiveNowMs - resumeMs) / 1000));
  const liveElapsedSeconds = Math.min(MAX_SESSION_SECONDS, baseAccumulated + currentSegmentSec);

  if (effectiveNowMs >= promptAtMs) {
    const alreadyPersisted = session.checkinPromptedAtMs === promptAtMs;
    return {
      changed: !alreadyPersisted,
      status: 'running',
      accumulatedSeconds: baseAccumulated,
      durationSeconds: baseAccumulated,
      lastResumedAtMs: resumeMs,
      lastCheckinAtMs: checkinAnchorMs,
      checkinPromptedAtMs: promptAtMs,
      checkinDeadlineAtMs: deadlineAtMs,
      checkinPending: true,
      pauseReason: null,
      endedAtMs: null,
      endReason: null,
      pausedAtMs: null,
      liveElapsedSeconds,
      capAtMs,
      nextCheckinAtMs: promptAtMs,
      event: alreadyPersisted ? null : 'checkin_prompted',
    };
  }

  // 5) Normal running state before next check-in prompt.
  return {
    changed: session.checkinPromptedAtMs !== null,
    status: 'running',
    accumulatedSeconds: baseAccumulated,
    durationSeconds: baseAccumulated,
    lastResumedAtMs: resumeMs,
    lastCheckinAtMs: checkinAnchorMs,
    checkinPromptedAtMs: null,
    checkinDeadlineAtMs: null,
    checkinPending: false,
    pauseReason: null,
    endedAtMs: null,
    endReason: null,
    pausedAtMs: null,
    liveElapsedSeconds,
    capAtMs,
    nextCheckinAtMs: promptAtMs,
    event: null,
  };
}

/**
 * Computes manual pause/stop banked seconds safely capped at 3 hours.
 */
export function computeBankedSecondsOnAction(
  session: FocusSessionStateInput,
  nowMs: number,
): { accumulatedSeconds: number; endedAtMs: number; cappedBy3h: boolean } {
  const baseAccumulated = Math.min(MAX_SESSION_SECONDS, Math.max(0, Math.floor(session.accumulatedSeconds)));
  if (session.status !== 'running' || session.lastResumedAtMs === null) {
    return { accumulatedSeconds: baseAccumulated, endedAtMs: nowMs, cappedBy3h: false };
  }
  const resumeMs = session.lastResumedAtMs;
  const elapsedSec = Math.max(0, Math.floor((Math.max(nowMs, resumeMs) - resumeMs) / 1000));
  const rawTotal = baseAccumulated + elapsedSec;
  if (rawTotal >= MAX_SESSION_SECONDS) {
    const remainingSec = Math.max(0, MAX_SESSION_SECONDS - baseAccumulated);
    return {
      accumulatedSeconds: MAX_SESSION_SECONDS,
      endedAtMs: resumeMs + remainingSec * 1000,
      cappedBy3h: true,
    };
  }
  return { accumulatedSeconds: rawTotal, endedAtMs: nowMs, cappedBy3h: false };
}

export interface CourseAggregationRow {
  courseCode: string;
  courseName: string;
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  sessionCount: number;
}

export interface FocusPeriodTotals {
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  dayLabel: string;
  weekLabel: string;
  monthLabel: string;
  courses: CourseAggregationRow[];
}

export function aggregateFocusReports(
  sessions: Array<{
    courseCode: string;
    courseName: string;
    startedAtMs: number;
    countedSeconds: number;
  }>,
  nowMs: number,
): FocusPeriodTotals {
  const bounds = getDoualaPeriodBounds(nowMs);
  let todaySeconds = 0;
  let weekSeconds = 0;
  let monthSeconds = 0;
  const byCourse = new Map<string, CourseAggregationRow>();

  for (const s of sessions) {
    const sec = Math.max(0, Math.floor(s.countedSeconds));
    const inDay = s.startedAtMs >= bounds.day.startMs && s.startedAtMs < bounds.day.endMs;
    const inWeek = s.startedAtMs >= bounds.week.startMs && s.startedAtMs < bounds.week.endMs;
    const inMonth = s.startedAtMs >= bounds.month.startMs && s.startedAtMs < bounds.month.endMs;

    if (!inDay && !inWeek && !inMonth) continue;

    if (inDay) todaySeconds += sec;
    if (inWeek) weekSeconds += sec;
    if (inMonth) monthSeconds += sec;

    const code = s.courseCode.trim().toUpperCase();
    const existing = byCourse.get(code) ?? {
      courseCode: code,
      courseName: s.courseName,
      todaySeconds: 0,
      weekSeconds: 0,
      monthSeconds: 0,
      sessionCount: 0,
    };
    if (inDay) existing.todaySeconds += sec;
    if (inWeek) existing.weekSeconds += sec;
    if (inMonth) existing.monthSeconds += sec;
    existing.sessionCount += 1;
    byCourse.set(code, existing);
  }

  const courses = Array.from(byCourse.values()).sort(
    (a, b) => b.weekSeconds - a.weekSeconds || b.monthSeconds - a.monthSeconds || a.courseCode.localeCompare(b.courseCode),
  );

  return {
    todaySeconds,
    weekSeconds,
    monthSeconds,
    dayLabel: bounds.day.label,
    weekLabel: bounds.week.label,
    monthLabel: bounds.month.label,
    courses,
  };
}

export const DEFAULT_MAX_WEEKLY_STUDY_HOURS = 21;

export interface SuggestedCourseInput {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  percentMark: number | null;
  earnsCredit: boolean | null;
  currentWeekSeconds: number;
  excluded?: boolean;
}

export interface CourseStudySuggestion {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  factor: number;
  rawSuggestedHours: number;
  suggestedHours: number;
  trimmedHours: number;
  currentWeekHours: number;
  isWeak: boolean;
  excluded: boolean;
  reason: string;
}

export interface FocusSuggestionSummary {
  rawTotalHours: number;
  totalSuggestedHours: number;
  targetWeeklyHours: number;
  maxWeeklyHours: number;
  wasCapped: boolean;
  belowTarget: boolean;
  excludedCount: number;
}

function roundHours(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}

function formatHourNum(hours: number): string {
  const r = roundHours(hours);
  return Number.isInteger(r) ? String(r) : String(r);
}

function formatFactorNum(factor: number): string {
  if (factor === 1) return '1.0';
  return String(factor);
}

function creditLabel(cr: number): string {
  return `${cr} ${cr === 1 ? 'credit' : 'credits'}`;
}

/**
 * Classifies a course into its weekly-hour factor and trim priority:
 * - F = 1.0 (trimTier 4 — cut last)
 * - D / D+ = 0.75 (trimTier 3)
 * - C / C+ = 0.5 (trimTier 1)
 * - No grade yet = 0.5 (trimTier 2)
 * - B and above = 0.25 (trimTier 0 — cut first)
 */
function classifyCourseFactor(input: SuggestedCourseInput): {
  factor: number;
  label: string;
  isWeak: boolean;
  trimTier: number;
} {
  const g = input.grade ? input.grade.trim().toUpperCase() : '';
  const hasGrade = g.length > 0;
  const pct = input.percentMark;

  if (g === 'F' || g === 'FAIL' || g === 'ABS') {
    return { factor: 1.0, label: g, isWeak: true, trimTier: 4 };
  }
  if (g === 'D' || g === 'D+') {
    return { factor: 0.75, label: g, isWeak: true, trimTier: 3 };
  }
  if (g === 'C' || g === 'C+') {
    return { factor: 0.5, label: g, isWeak: false, trimTier: 1 };
  }
  if (g.startsWith('A') || g.startsWith('B')) {
    return { factor: 0.25, label: g, isWeak: false, trimTier: 0 };
  }

  // Fallback for numeric-only grades without standard letters
  if (pct !== null && Number.isFinite(pct)) {
    const pctLabel = `${Math.round(pct)}%`;
    if (input.earnsCredit === false || pct < 40) {
      return { factor: 1.0, label: hasGrade ? g : pctLabel, isWeak: true, trimTier: 4 };
    }
    if (pct < 50) {
      return { factor: 0.75, label: hasGrade ? g : pctLabel, isWeak: true, trimTier: 3 };
    }
    if (pct < 65) {
      return { factor: 0.5, label: hasGrade ? g : pctLabel, isWeak: false, trimTier: 1 };
    }
    return { factor: 0.25, label: hasGrade ? g : pctLabel, isWeak: false, trimTier: 0 };
  }

  if (input.earnsCredit === false) {
    return { factor: 1.0, label: hasGrade ? g : 'Failed', isWeak: true, trimTier: 4 };
  }

  return {
    factor: 0.5,
    label: hasGrade ? g : 'No grade yet',
    isWeak: false,
    trimTier: 2,
  };
}

/**
 * Deterministic credit × grade-factor study suggestion engine:
 * - Weekly hours = credit value × factor
 * - F = 1.0, D/D+ = 0.75, C/C+ = 0.5, B and above = 0.25, no grade yet = 0.5
 * - Excluded courses contribute 0h and are skipped from capping
 * - Caps total at maxWeeklyHours (default 21h); trims strong courses first, failed last
 */
export function computeSuggestedWeeklyHours(
  courses: SuggestedCourseInput[],
  weeklyTargetMinutes: number,
  maxWeeklyHours: number = DEFAULT_MAX_WEEKLY_STUDY_HOURS,
): {
  suggestions: CourseStudySuggestion[];
  summary: FocusSuggestionSummary;
} {
  const safeCap =
    Number.isFinite(maxWeeklyHours) && maxWeeklyHours > 0
      ? roundHours(maxWeeklyHours)
      : DEFAULT_MAX_WEEKLY_STUDY_HOURS;
  const targetWeeklyHours = roundHours(Math.max(0, weeklyTargetMinutes) / 60);

  if (courses.length === 0) {
    return {
      suggestions: [],
      summary: {
        rawTotalHours: 0,
        totalSuggestedHours: 0,
        targetWeeklyHours,
        maxWeeklyHours: safeCap,
        wasCapped: false,
        belowTarget: false,
        excludedCount: 0,
      },
    };
  }

  const working = courses.map((c) => {
    const cr = Number.isFinite(c.creditValue) && c.creditValue >= 0 ? roundHours(c.creditValue) : 0;
    const code = c.courseCode.trim().toUpperCase();
    const isExcluded = Boolean(c.excluded);
    const { factor, label, isWeak, trimTier } = classifyCourseFactor(c);
    const rawHours = isExcluded ? 0 : roundHours(cr * factor);
    return {
      courseCode: code,
      courseName: c.courseName,
      creditValue: cr,
      grade: c.grade,
      factor,
      label,
      isWeak,
      excluded: isExcluded,
      trimTier,
      rawSuggestedHours: rawHours,
      suggestedHours: rawHours,
      currentWeekHours: Number((c.currentWeekSeconds / 3600).toFixed(2)),
    };
  });

  const included = working.filter((w) => !w.excluded);
  const excludedCount = working.length - included.length;
  const rawTotalHours = roundHours(included.reduce((acc, w) => acc + w.rawSuggestedHours, 0));

  let excess = roundHours(Math.max(0, rawTotalHours - safeCap));
  const wasCapped = excess > 0;

  if (excess > 0) {
    // Cut strongest courses first (tier 0: B+ and above), failed last (tier 4: F).
    // Within the same tier, trim lower-credit courses first so heavier core courses retain priority.
    const trimOrder = [...included].sort(
      (a, b) =>
        a.trimTier - b.trimTier ||
        a.creditValue - b.creditValue ||
        a.courseCode.localeCompare(b.courseCode),
    );
    for (const item of trimOrder) {
      if (excess <= 0) break;
      const cut = roundHours(Math.min(item.suggestedHours, excess));
      if (cut > 0) {
        item.suggestedHours = roundHours(item.suggestedHours - cut);
        excess = roundHours(Math.max(0, excess - cut));
      }
    }
  }

  const totalSuggestedHours = roundHours(included.reduce((acc, w) => acc + w.suggestedHours, 0));
  const belowTarget = targetWeeklyHours < totalSuggestedHours;

  const suggestions: CourseStudySuggestion[] = working
    .map((w) => {
      const trimmedHours = w.excluded ? 0 : roundHours(w.rawSuggestedHours - w.suggestedHours);
      let reason: string;
      if (w.excluded) {
        reason = 'Excluded from weekly suggestions';
      } else {
        const baseMath = `${w.label}, ${creditLabel(w.creditValue)} × ${formatFactorNum(w.factor)} = ${formatHourNum(w.rawSuggestedHours)}h`;
        if (trimmedHours > 0) {
          reason = `${baseMath} (trimmed to ${formatHourNum(w.suggestedHours)}h for ${formatHourNum(safeCap)}h cap)`;
        } else {
          reason = baseMath;
        }
      }
      return {
        courseCode: w.courseCode,
        courseName: w.courseName,
        creditValue: w.creditValue,
        grade: w.grade,
        factor: w.factor,
        rawSuggestedHours: w.rawSuggestedHours,
        suggestedHours: w.suggestedHours,
        trimmedHours,
        currentWeekHours: w.currentWeekHours,
        isWeak: w.isWeak,
        excluded: w.excluded,
        reason,
      };
    })
    .sort(
      (a, b) =>
        Number(a.excluded) - Number(b.excluded) ||
        Number(b.isWeak) - Number(a.isWeak) ||
        b.suggestedHours - a.suggestedHours ||
        b.rawSuggestedHours - a.rawSuggestedHours ||
        a.courseCode.localeCompare(b.courseCode),
    );

  return {
    suggestions,
    summary: {
      rawTotalHours,
      totalSuggestedHours,
      targetWeeklyHours,
      maxWeeklyHours: safeCap,
      wasCapped,
      belowTarget,
      excludedCount,
    },
  };
}
