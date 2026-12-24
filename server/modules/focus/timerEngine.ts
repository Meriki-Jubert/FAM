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

export interface SuggestedCourseInput {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  percentMark: number | null;
  earnsCredit: boolean | null;
  currentWeekSeconds: number;
}

export interface CourseStudySuggestion {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  isWeak: boolean;
  suggestedHours: number;
  currentWeekHours: number;
  reason: string;
}

function roundHalfHour(hours: number): number {
  return Math.max(0.5, Math.round(hours * 2) / 2);
}

/**
 * Simple transparent weekly study-hour suggestion rule:
 * Higher credit value + weaker grade = more suggested hours per week.
 */
export function computeSuggestedWeeklyHours(
  courses: SuggestedCourseInput[],
  weeklyTargetMinutes: number,
): CourseStudySuggestion[] {
  if (courses.length === 0) return [];
  const totalTargetHours = Math.max(0.5, weeklyTargetMinutes / 60);

  const weighted = courses.map((c) => {
    const cr = Number.isFinite(c.creditValue) && c.creditValue > 0 ? c.creditValue : 3;
    const g = c.grade ? c.grade.trim().toUpperCase() : '';
    let multiplier = 1.2;
    let isWeak = false;
    let reason = `Current course (${cr} cr, no grade yet) — steady foundation`;

    const isFailLetter = g === 'F' || g === 'D' || g === 'D+' || g === 'FAIL' || g === 'ABS';
    const isBorderlineLetter = g === 'C' || g === 'C+';
    const isSolidLetter = g === 'B' || g === 'B+';
    const isStrongLetter = g === 'A' || g === 'A+' || g === 'A-';

    if (c.earnsCredit === false || isFailLetter || (c.percentMark !== null && c.percentMark < 50)) {
      multiplier = 2.0;
      isWeak = true;
      const gradeLabel = g || (c.percentMark !== null ? `${Math.round(c.percentMark)}%` : 'low');
      reason = `Weak grade (${gradeLabel}) + ${cr} cr — extra practice needed`;
    } else if (isBorderlineLetter || (c.percentMark !== null && c.percentMark < 65)) {
      multiplier = 1.4;
      const gradeLabel = g || `${Math.round(c.percentMark ?? 0)}%`;
      reason = `Borderline grade (${gradeLabel}) + ${cr} cr — reinforce key topics`;
    } else if (isSolidLetter || (c.percentMark !== null && c.percentMark < 80)) {
      multiplier = 1.0;
      const gradeLabel = g || `${Math.round(c.percentMark ?? 0)}%`;
      reason = `Solid grade (${gradeLabel}) + ${cr} cr — maintain steady pace`;
    } else if (isStrongLetter || (c.percentMark !== null && c.percentMark >= 80)) {
      multiplier = 0.75;
      const gradeLabel = g || `${Math.round(c.percentMark ?? 0)}%`;
      reason = `Strong grade (${gradeLabel}) + ${cr} cr — light revision`;
    }

    return {
      course: c,
      cr,
      weight: cr * multiplier,
      isWeak,
      reason,
    };
  });

  const totalWeight = weighted.reduce((acc, w) => acc + w.weight, 0);
  if (totalWeight <= 0) return [];

  return weighted
    .map((w) => ({
      courseCode: w.course.courseCode.trim().toUpperCase(),
      courseName: w.course.courseName,
      creditValue: w.cr,
      grade: w.course.grade,
      isWeak: w.isWeak,
      suggestedHours: roundHalfHour((w.weight / totalWeight) * totalTargetHours),
      currentWeekHours: Number((w.course.currentWeekSeconds / 3600).toFixed(2)),
      reason: w.reason,
    }))
    .sort((a, b) => Number(b.isWeak) - Number(a.isWeak) || b.suggestedHours - a.suggestedHours || a.courseCode.localeCompare(b.courseCode));
}
