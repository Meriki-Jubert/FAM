/**
 * Pure, deterministic rule engine for Phase 9 Semester Wrapped.
 * Zero DB, zero network, zero AI. Timezone: Africa/Douala (UTC+1).
 *
 * Core rules:
 * - Period covers [startDate 00:00:00 WAT, endDate + 1 day 00:00:00 WAT) inclusive.
 * - Unlocks strictly after endDate (todayDateKey > endDate in Africa/Douala).
 * - Missing/zero data = skip that card completely. Never show zeros or "worst" stats.
 */

import {
  doualaLocalMidnightUtcMs,
  FOCUS_TIMEZONE,
  formatDoualaDateKey,
  getDoualaDateParts,
} from '../focus/doualaTime.js';
import {
  BADGE_WINDOW_MIN_SECONDS,
  MAX_FREEZES_PER_WEEK,
  STREAK_MIN_DAILY_SECONDS,
  getWeekStartKeyForDateKey,
} from '../league/leagueEngine.js';

export type WrappedCardType =
  | 'intro'
  | 'total_hours'
  | 'top_course'
  | 'longest_session'
  | 'best_streak'
  | 'favourite_time'
  | 'best_month'
  | 'study_personality'
  | 'achievements'
  | 'gpa'
  | 'year_gpa'
  | 'sem_comparison'
  | 'course_jump'
  | 'biggest_growth'
  | 'resit_comebacks'
  | 'resits_cleared'
  | 'quiz_topics'
  | 'self_comparison'
  | 'family_hours'
  | 'recap';

export type WrappedCardTheme =
  | 'midnight'
  | 'emerald'
  | 'ocean'
  | 'amber'
  | 'plum'
  | 'slate'
  | 'teal'
  | 'copper';

export interface WrappedTimeBucket {
  id: 'early_morning' | 'morning' | 'afternoon' | 'evening' | 'night' | 'late_night';
  label: string;
  rangeLabel: string;
  seconds: number;
  percent: number;
}

export interface WrappedCardDTO {
  id: string;
  type: WrappedCardType;
  theme: WrappedCardTheme;
  kicker: string;
  title: string;
  heroValue: string;
  heroUnit?: string;
  subtitle: string;
  details: Array<{ label: string; value: string }>;
  bars?: Array<{ label: string; valueLabel: string; percent: number }>;
  items?: string[];
  periodLabel: string;
  studentName: string;
  dateRangeLabel: string;
}

export interface WrappedPeriodBounds {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  startMs: number; // inclusive UTC epoch ms
  endMs: number; // exclusive UTC epoch ms
}

export interface WrappedSessionSegment {
  startedAtMs: number;
  endedAtMs: number;
}

export interface WrappedSessionInput {
  id: string;
  studentId: string;
  courseCode: string;
  courseName: string;
  startedAtMs: number;
  endedAtMs: number | null;
  countedSeconds: number;
  segments?: WrappedSessionSegment[];
}

export interface WrappedVerifiedCourse {
  courseCode: string;
  courseName: string;
  grade: string;
  gradePoint: number | null;
  mark: number | null;
  creditValue: number;
  earnsCredit: boolean;
}

export interface WrappedVerifiedSemester {
  resultId: string;
  academicYear: string;
  semester: string;
  label: string;
  scaleName: string;
  maxGpa: number | null;
  gpa: number | null;
  creditsEarned: number;
  totalGradePoints?: number;
  creditsAttempted?: number;
  creditsForGpa?: number;
  verifiedAtMs: number | null;
  courses: WrappedVerifiedCourse[];
}

export interface WrappedResitComeback {
  courseCode: string;
  courseName: string;
  fromGrade: string;
  toGrade: string;
  fromSemesterLabel: string;
  toSemesterLabel: string;
  kind?: 'resit' | 'carry_over';
}

export interface WrappedQuizTopicFixed {
  topic: string;
  courseCode: string;
  resolvedAtMs: number;
  previousMissCount: number;
}

export interface WrappedQuizSummary {
  completedCount: number;
  totalQuestions: number;
  totalCorrect: number;
}

export interface WrappedComputeInput {
  studentId: string;
  studentName: string;
  periodLabel: string;
  startDate: string;
  endDate: string;
  /** Student's non-deleted focus sessions overlapping or inside the period. */
  studentSessions: WrappedSessionInput[];
  /** All active students' non-deleted sessions overlapping or inside the period (for family total). */
  allFamilySessions: WrappedSessionInput[];
  /** Student's weekly target in minutes (for Target Crusher badge check). */
  weeklyTargetMinutes: number;
  /** Weekly champion wins overlapping the period. */
  crownsWon: Array<{ weekLabel: string; totalScore: number }>;
  /** Matched verified semester GPA summary (verified results only). */
  matchedSemester: WrappedVerifiedSemester | null;
  /** Immediately preceding verified semester on the same scale, if available. */
  previousSemester: WrappedVerifiedSemester | null;
  /** Prior verified course attempts on the same scale (for biggest course jump). */
  priorCourseAttempts: Array<{
    courseCode: string;
    courseName: string;
    semesterLabel: string;
    grade: string;
    gradePoint: number | null;
    mark: number | null;
  }>;
  /** Count of resits auto-passed or marked passed. */
  passedResitCount: number;
  /** Verified failed -> passed comebacks cleared in this semester (real data only). */
  resitComebacks?: WrappedResitComeback[];
  /** Quiz weak topics resolved during this semester (real data only). */
  quizTopicsFixed?: WrappedQuizTopicFixed[];
  /** Completed quiz summary during this semester (optional). */
  quizSummary?: WrappedQuizSummary | null;
  /** Student's own previous semester focus seconds (self-only comparison). */
  previousSemesterFocusSeconds?: number | null;
  /** Student's own previous semester active study days (self-only comparison). */
  previousSemesterActiveDays?: number | null;
}

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDateKeyParts(dateKey: string): { year: number; month: number; day: number } | null {
  const m = DATE_KEY_RE.exec(dateKey.trim());
  if (!m) return null;
  const year = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10);
  const day = Number.parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function addDaysDateKey(dateKey: string, deltaDays: number): string {
  const p = parseDateKeyParts(dateKey);
  if (!p) return dateKey;
  const ms = doualaLocalMidnightUtcMs(p.year, p.month, p.day) + deltaDays * 24 * 60 * 60 * 1000;
  return formatDoualaDateKey(ms);
}

/**
 * Converts inclusive Africa/Douala dates [startDate, endDate] into UTC epoch ms bounds
 * [startMs, endMs) where endMs is 00:00 WAT on (endDate + 1 day).
 */
export function getWrappedPeriodBounds(startDate: string, endDate: string): WrappedPeriodBounds {
  const s = parseDateKeyParts(startDate);
  const e = parseDateKeyParts(endDate);
  if (!s || !e) {
    throw new Error('Semester dates must use valid YYYY-MM-DD format.');
  }
  const startMs = doualaLocalMidnightUtcMs(s.year, s.month, s.day);
  const endMs = doualaLocalMidnightUtcMs(e.year, e.month, e.day) + 24 * 60 * 60 * 1000;
  if (endMs <= startMs) {
    throw new Error('Semester end date must be on or after the start date.');
  }
  return {
    startDate: startDate.trim(),
    endDate: endDate.trim(),
    startMs,
    endMs,
  };
}

/**
 * Returns true strictly after the semester end date in Africa/Douala timezone.
 * Example: endDate "2026-12-24" unlocks starting "2026-12-25 00:00 WAT".
 */
export function isWrappedUnlocked(endDate: string, nowMs: number = Date.now()): boolean {
  const todayKey = formatDoualaDateKey(nowMs);
  return todayKey > endDate.trim();
}

/**
 * Days remaining until unlock (0 if already unlocked).
 */
export function getDaysUntilUnlock(endDate: string, nowMs: number = Date.now()): number {
  const todayKey = formatDoualaDateKey(nowMs);
  if (todayKey > endDate.trim()) return 0;
  const t = parseDateKeyParts(todayKey);
  const e = parseDateKeyParts(endDate);
  if (!t || !e) return 0;
  const todayMs = Date.UTC(t.year, t.month - 1, t.day);
  const unlockMs = Date.UTC(e.year, e.month - 1, e.day) + 24 * 60 * 60 * 1000;
  return Math.max(1, Math.round((unlockMs - todayMs) / (24 * 60 * 60 * 1000)));
}

export function formatWrappedHours(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }
  const hours = seconds / 3600;
  if (hours >= 10) {
    const rounded = Math.round(hours * 10) / 10;
    return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(1)}h`;
  }
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function formatWrappedDateShort(dateKey: string): string {
  const p = parseDateKeyParts(dateKey);
  if (!p) return dateKey;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[p.month - 1]} ${p.day}, ${p.year}`;
}

export function formatDateRangeLabel(startDate: string, endDate: string): string {
  return `${formatWrappedDateShort(startDate)} – ${formatWrappedDateShort(endDate)}`;
}

function getClippedIntervals(
  session: WrappedSessionInput,
  bounds: WrappedPeriodBounds,
): WrappedSessionSegment[] {
  const raw: WrappedSessionSegment[] = [];
  if (session.segments && session.segments.length > 0) {
    for (const seg of session.segments) {
      if (seg.endedAtMs > seg.startedAtMs) {
        raw.push({ startedAtMs: seg.startedAtMs, endedAtMs: seg.endedAtMs });
      }
    }
  } else if (session.countedSeconds > 0) {
    const endMs = Math.min(
      session.endedAtMs ?? session.startedAtMs + session.countedSeconds * 1000,
      session.startedAtMs + session.countedSeconds * 1000,
    );
    if (endMs > session.startedAtMs) {
      raw.push({ startedAtMs: session.startedAtMs, endedAtMs: endMs });
    }
  }

  const clipped: WrappedSessionSegment[] = [];
  for (const seg of raw) {
    const s = Math.max(seg.startedAtMs, bounds.startMs);
    const e = Math.min(seg.endedAtMs, bounds.endMs);
    if (e > s) {
      clipped.push({ startedAtMs: s, endedAtMs: e });
    }
  }
  return clipped;
}

function sessionSecondsInBounds(session: WrappedSessionInput, bounds: WrappedPeriodBounds): number {
  if (session.countedSeconds <= 0) return 0;
  // Fast path: fully inside bounds
  const rawEnd = session.endedAtMs ?? session.startedAtMs + session.countedSeconds * 1000;
  if (session.startedAtMs >= bounds.startMs && rawEnd <= bounds.endMs) {
    return Math.max(0, Math.floor(session.countedSeconds));
  }
  const clipped = getClippedIntervals(session, bounds);
  if (clipped.length === 0) return 0;
  const sumSec = Math.floor(clipped.reduce((acc, iv) => acc + (iv.endedAtMs - iv.startedAtMs) / 1000, 0));
  return Math.min(sumSec, Math.floor(session.countedSeconds));
}

function bucketSecondsByDoualaTimeOfDay(
  sessions: WrappedSessionInput[],
  bounds: WrappedPeriodBounds,
): WrappedTimeBucket[] {
  const buckets: Array<Omit<WrappedTimeBucket, 'percent'>> = [
    { id: 'early_morning', label: 'Early Morning', rangeLabel: '4am – 8am', seconds: 0 },
    { id: 'morning', label: 'Morning', rangeLabel: '8am – 12pm', seconds: 0 },
    { id: 'afternoon', label: 'Afternoon', rangeLabel: '12pm – 5pm', seconds: 0 },
    { id: 'evening', label: 'Evening', rangeLabel: '5pm – 8pm', seconds: 0 },
    { id: 'night', label: 'Night', rangeLabel: '8pm – 2am', seconds: 0 },
    { id: 'late_night', label: 'Late Night', rangeLabel: '2am – 4am', seconds: 0 },
  ];

  const byId = new Map(buckets.map((b) => [b.id, b]));

  for (const s of sessions) {
    const intervals = getClippedIntervals(s, bounds);
    for (const iv of intervals) {
      // Slice interval into 5-minute aligned steps or exact hour boundaries in Africa/Douala
      let cursor = iv.startedAtMs;
      let guard = 0;
      while (cursor < iv.endedAtMs && guard < 1000) {
        guard += 1;
        const p = getDoualaDateParts(cursor);
        const dayMidnight = doualaLocalMidnightUtcMs(p.year, p.month, p.day);
        const nextHourMs = dayMidnight + (p.hour + 1) * 60 * 60 * 1000;
        const stepEnd = Math.min(iv.endedAtMs, nextHourMs);
        const sec = (stepEnd - cursor) / 1000;

        let bucketId: WrappedTimeBucket['id'];
        if (p.hour >= 4 && p.hour < 8) bucketId = 'early_morning';
        else if (p.hour >= 8 && p.hour < 12) bucketId = 'morning';
        else if (p.hour >= 12 && p.hour < 17) bucketId = 'afternoon';
        else if (p.hour >= 17 && p.hour < 20) bucketId = 'evening';
        else if (p.hour >= 20 || p.hour < 2) bucketId = 'night';
        else bucketId = 'late_night';

        byId.get(bucketId)!.seconds += sec;
        cursor = stepEnd;
      }
    }
  }

  const total = buckets.reduce((acc, b) => acc + b.seconds, 0);
  if (total <= 0) return [];

  return buckets
    .map((b) => ({
      ...b,
      seconds: Math.round(b.seconds),
      percent: Math.round((b.seconds / total) * 100),
    }))
    .filter((b) => b.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds);
}

/**
 * Longest streak strictly within [startDate, endDate] in Africa/Douala.
 * Rules match Family League: 20+ min/day, 1 automatic freeze per Mon-Sun week.
 */
export function computeBestStreakInPeriod(
  dailySeconds: Map<string, number>,
  startDate: string,
  endDate: string,
): number {
  const qualified = Array.from(dailySeconds.entries())
    .filter(([dateKey, sec]) => dateKey >= startDate && dateKey <= endDate && sec >= STREAK_MIN_DAILY_SECONDS)
    .map(([dateKey]) => dateKey)
    .sort();

  if (qualified.length === 0) return 0;

  const qualifiedSet = new Set(qualified);
  let cursor = qualified[0];
  const last = qualified[qualified.length - 1];
  let current = 0;
  let best = 0;
  const freezesByWeek = new Map<string, number>();

  while (cursor <= last) {
    if (qualifiedSet.has(cursor)) {
      current += 1;
      if (current > best) best = current;
    } else if (current > 0) {
      const wk = getWeekStartKeyForDateKey(cursor);
      const used = freezesByWeek.get(wk) ?? 0;
      if (used < MAX_FREEZES_PER_WEEK) {
        freezesByWeek.set(wk, used + 1);
      } else {
        current = 0;
      }
    }
    cursor = addDaysDateKey(cursor, 1);
  }
  return best;
}

function evaluateEarnedBadgesInPeriod(input: {
  sessions: WrappedSessionInput[];
  bounds: WrappedPeriodBounds;
  bestStreak: number;
  weeklyTargetMinutes: number;
  dailySeconds: Map<string, number>;
  passedResitCount: number;
}): string[] {
  const earned: string[] = [];
  const allIntervals = input.sessions.flatMap((s) => getClippedIntervals(s, input.bounds));

  // Check Night Owl (8pm-2am) and Early Bird (4am-8am with no 00:00-04:00 study) per date in period
  let hasNightOwl = false;
  let hasEarlyBird = false;

  if (allIntervals.length > 0) {
    let cursorDate = input.bounds.startDate;
    let guard = 0;
    while (cursorDate <= input.bounds.endDate && guard < 400 && (!hasNightOwl || !hasEarlyBird)) {
      guard += 1;
      const p = parseDateKeyParts(cursorDate)!;
      const midnight = doualaLocalMidnightUtcMs(p.year, p.month, p.day);

      if (!hasNightOwl) {
        const ws = midnight + 20 * 3600_000;
        const we = midnight + 26 * 3600_000;
        let sec = 0;
        for (const iv of allIntervals) {
          const s = Math.max(iv.startedAtMs, ws);
          const e = Math.min(iv.endedAtMs, we);
          if (e > s) sec += (e - s) / 1000;
        }
        if (sec >= BADGE_WINDOW_MIN_SECONDS) hasNightOwl = true;
      }

      if (!hasEarlyBird) {
        const pmS = midnight;
        const pmE = midnight + 4 * 3600_000;
        const amS = pmE;
        const amE = midnight + 8 * 3600_000;
        let pastMidSec = 0;
        let morningSec = 0;
        for (const iv of allIntervals) {
          const ps = Math.max(iv.startedAtMs, pmS);
          const pe = Math.min(iv.endedAtMs, pmE);
          if (pe > ps) pastMidSec += (pe - ps) / 1000;
          const ms = Math.max(iv.startedAtMs, amS);
          const me = Math.min(iv.endedAtMs, amE);
          if (me > ms) morningSec += (me - ms) / 1000;
        }
        if (pastMidSec === 0 && morningSec >= BADGE_WINDOW_MIN_SECONDS) {
          hasEarlyBird = true;
        }
      }

      cursorDate = addDaysDateKey(cursorDate, 1);
    }
  }

  if (hasNightOwl) earned.push('Night Owl');
  if (hasEarlyBird) earned.push('Early Bird');
  if (input.bestStreak >= 7) earned.push('7-day Fire');
  if (input.passedResitCount > 0) earned.push('Comeback Kid');

  if (input.weeklyTargetMinutes > 0 && input.dailySeconds.size > 0) {
    const secByWeek = new Map<string, number>();
    for (const [dateKey, sec] of input.dailySeconds.entries()) {
      const wk = getWeekStartKeyForDateKey(dateKey);
      secByWeek.set(wk, (secByWeek.get(wk) ?? 0) + sec);
    }
    const targetSec = input.weeklyTargetMinutes * 60;
    const hitAnyWeek = Array.from(secByWeek.values()).some((sec) => sec >= targetSec);
    if (hitAnyWeek) earned.push('Target Crusher');
  }

  return earned;
}

export function findBiggestCourseJump(
  currentSemester: WrappedVerifiedSemester | null,
  priorAttempts: WrappedComputeInput['priorCourseAttempts'],
): {
  courseCode: string;
  courseName: string;
  previousLabel: string;
  currentLabel: string;
  previousSemesterLabel: string;
  jumpLabel: string;
  score: number;
} | null {
  if (!currentSemester || priorAttempts.length === 0) return null;

  // Keep the most recent prior attempt per course code
  const priorByCode = new Map<string, (typeof priorAttempts)[number]>();
  for (const p of priorAttempts) {
    const code = p.courseCode.trim().toUpperCase();
    priorByCode.set(code, p);
  }

  let best: {
    courseCode: string;
    courseName: string;
    previousLabel: string;
    currentLabel: string;
    previousSemesterLabel: string;
    jumpLabel: string;
    score: number;
  } | null = null;

  for (const cur of currentSemester.courses) {
    const code = cur.courseCode.trim().toUpperCase();
    const prev = priorByCode.get(code);
    if (!prev) continue;

    // Prefer numeric mark delta when both marks exist
    if (cur.mark !== null && prev.mark !== null && cur.mark > prev.mark) {
      const deltaMark = Math.round((cur.mark - prev.mark) * 10) / 10;
      const candidate = {
        courseCode: code,
        courseName: cur.courseName,
        previousLabel: `${prev.grade} (${prev.mark})`,
        currentLabel: `${cur.grade} (${cur.mark})`,
        previousSemesterLabel: prev.semesterLabel,
        jumpLabel: `+${deltaMark} pts`,
        score: deltaMark,
      };
      if (!best || candidate.score > best.score) best = candidate;
      continue;
    }

    // Fallback to grade point delta
    if (cur.gradePoint !== null && prev.gradePoint !== null && cur.gradePoint > prev.gradePoint) {
      const deltaGp = Math.round((cur.gradePoint - prev.gradePoint) * 100) / 100;
      const candidate = {
        courseCode: code,
        courseName: cur.courseName,
        previousLabel: prev.grade,
        currentLabel: cur.grade,
        previousSemesterLabel: prev.semesterLabel,
        jumpLabel: `+${deltaGp.toFixed(2)} GP`,
        score: deltaGp * 20,
      };
      if (!best || candidate.score > best.score) best = candidate;
    }
  }

  return best;
}

const MONTH_NAMES_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export function formatMonthKeyLabel(monthKey: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!m) return monthKey;
  const year = m[1];
  const monthIdx = Number.parseInt(m[2], 10) - 1;
  const name = MONTH_NAMES_SHORT[monthIdx] ?? m[2];
  return `${name} ${year}`;
}

/**
 * Groups recorded daily focus seconds strictly within [startDate, endDate] by Africa/Douala month.
 * Returns null if no positive focus time was logged.
 */
export function computeBestMonthInPeriod(
  dailySeconds: Map<string, number>,
  startDate: string,
  endDate: string,
): {
  bestMonth: { monthKey: string; monthLabel: string; seconds: number; percent: number };
  months: Array<{ monthKey: string; monthLabel: string; seconds: number; percent: number }>;
} | null {
  const byMonth = new Map<string, number>();
  let total = 0;
  for (const [dateKey, sec] of dailySeconds.entries()) {
    if (dateKey < startDate || dateKey > endDate || sec <= 0) continue;
    const monthKey = dateKey.slice(0, 7);
    byMonth.set(monthKey, (byMonth.get(monthKey) ?? 0) + sec);
    total += sec;
  }
  if (total <= 0 || byMonth.size === 0) return null;

  const sorted = Array.from(byMonth.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([monthKey, seconds]) => ({
      monthKey,
      monthLabel: formatMonthKeyLabel(monthKey),
      seconds: Math.round(seconds),
      percent: Math.round((seconds / total) * 100),
    }));

  return {
    bestMonth: sorted[0],
    months: sorted.slice(0, 4),
  };
}

/**
 * Deterministic study personality computed strictly from real focus session metrics.
 * Returns null if fewer than 2 sessions or zero recorded seconds.
 */
export function computeStudyPersonality(input: {
  totalSeconds: number;
  sessionCount: number;
  activeDays: number;
  bestStreak: number;
  dailySeconds: Map<string, number>;
  timeBuckets: WrappedTimeBucket[];
}): { label: string; tagline: string; traits: string[] } | null {
  if (input.totalSeconds <= 0 || input.sessionCount < 2) return null;

  const avgSessionMin = Math.max(1, Math.round(input.totalSeconds / 60 / input.sessionCount));
  const topBucket = input.timeBuckets[0] ?? null;

  let weekendSec = 0;
  let totalDailySec = 0;
  for (const [dateKey, sec] of input.dailySeconds.entries()) {
    if (sec <= 0) continue;
    const p = parseDateKeyParts(dateKey);
    if (!p) continue;
    const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    totalDailySec += sec;
    if (dow === 0 || dow === 6) weekendSec += sec;
  }
  const weekendShare = totalDailySec > 0 ? Math.round((weekendSec / totalDailySec) * 100) : 0;

  let label = 'Daytime Scholar';
  let tagline = 'Focused, balanced study blocks during the day.';

  if (topBucket && topBucket.id === 'early_morning' && topBucket.percent >= 35) {
    label = 'Dawn Scholar';
    tagline = 'Your sharpest focus starts early before the day gets busy.';
  } else if (
    topBucket &&
    (topBucket.id === 'night' || topBucket.id === 'late_night') &&
    topBucket.percent >= 40 &&
    avgSessionMin >= 60
  ) {
    label = 'Night Owl Deep Diver';
    tagline = 'Long, uninterrupted sessions when the house is quiet.';
  } else if (
    topBucket &&
    (topBucket.id === 'night' || topBucket.id === 'late_night') &&
    topBucket.percent >= 40
  ) {
    label = 'Night Strategist';
    tagline = 'You find your best study rhythm in the evening and night.';
  } else if (weekendShare >= 50 && input.sessionCount >= 3) {
    label = 'Weekend Strategist';
    tagline = 'Strong weekend study pushes keep your courses moving forward.';
  } else if (avgSessionMin >= 90) {
    label = 'Marathon Builder';
    tagline = 'You thrive on long, deep study blocks that cover real ground.';
  } else if (input.bestStreak >= 7) {
    label = 'Consistent Climber';
    tagline = 'Steady daily habits compound into lasting progress.';
  } else if (avgSessionMin <= 45) {
    label = 'Steady Sprinter';
    tagline = 'Crisp, focused sprints keep your momentum sharp.';
  }

  const traits: string[] = [`Avg session: ${avgSessionMin}m`];
  if (topBucket) {
    traits.push(`Peak: ${topBucket.label} (${topBucket.percent}%)`);
  }
  if (input.bestStreak >= 2) {
    traits.push(`Best streak: ${input.bestStreak}d`);
  } else if (weekendShare >= 40) {
    traits.push(`Weekend share: ${weekendShare}%`);
  }

  return { label, tagline, traits };
}

/**
 * Builds the ordered list of Semester Wrapped cards for one student.
 * Strictly skips any card without positive/meaningful data. Never emits zero values or "worst" copy.
 */
export function buildSemesterWrappedCards(input: WrappedComputeInput): {
  timezone: string;
  bounds: WrappedPeriodBounds;
  hasAnyData: boolean;
  cards: WrappedCardDTO[];
} {
  const bounds = getWrappedPeriodBounds(input.startDate, input.endDate);
  const dateRangeLabel = formatDateRangeLabel(bounds.startDate, bounds.endDate);
  const dataCards: WrappedCardDTO[] = [];
  const recapHighlights: Array<{ label: string; value: string }> = [];

  // Aggregate student study sessions strictly inside the period bounds
  let totalStudentSeconds = 0;
  let sessionCount = 0;
  const dailySeconds = new Map<string, number>();
  const courseTotals = new Map<string, { courseCode: string; courseName: string; seconds: number }>();
  let longestSession: {
    courseCode: string;
    courseName: string;
    seconds: number;
    dateKey: string;
  } | null = null;

  for (const s of input.studentSessions) {
    const sec = sessionSecondsInBounds(s, bounds);
    if (sec <= 0) continue;

    totalStudentSeconds += sec;
    sessionCount += 1;

    const dateKey = formatDoualaDateKey(Math.max(s.startedAtMs, bounds.startMs));
    dailySeconds.set(dateKey, (dailySeconds.get(dateKey) ?? 0) + sec);

    const code = s.courseCode.trim().toUpperCase();
    const cur = courseTotals.get(code) ?? { courseCode: code, courseName: s.courseName, seconds: 0 };
    cur.seconds += sec;
    courseTotals.set(code, cur);

    if (!longestSession || sec > longestSession.seconds) {
      longestSession = {
        courseCode: code,
        courseName: s.courseName,
        seconds: sec,
        dateKey,
      };
    }
  }

  const activeDays = dailySeconds.size;

  // 1. Total study hours card
  if (totalStudentSeconds > 0) {
    const totalLabel = formatWrappedHours(totalStudentSeconds);
    dataCards.push({
      id: 'total_hours',
      type: 'total_hours',
      theme: 'emerald',
      kicker: 'Total Focus Time',
      title: 'Hours you put in',
      heroValue: totalLabel,
      subtitle: `Across ${sessionCount} focused session${sessionCount === 1 ? '' : 's'} on ${activeDays} study day${activeDays === 1 ? '' : 's'}.`,
      details: [
        { label: 'Sessions', value: String(sessionCount) },
        { label: 'Active days', value: String(activeDays) },
      ],
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Focus time', value: totalLabel });
  }

  // 2. Top course card
  const sortedCourses = Array.from(courseTotals.values()).sort((a, b) => b.seconds - a.seconds);
  if (sortedCourses.length > 0 && sortedCourses[0].seconds > 0) {
    const top = sortedCourses[0];
    const topShare = Math.round((top.seconds / totalStudentSeconds) * 100);
    const bars = sortedCourses.slice(0, 4).map((c) => ({
      label: c.courseCode,
      valueLabel: formatWrappedHours(c.seconds),
      percent: Math.max(8, Math.round((c.seconds / top.seconds) * 100)),
    }));
    dataCards.push({
      id: 'top_course',
      type: 'top_course',
      theme: 'ocean',
      kicker: 'Top Course',
      title: top.courseName,
      heroValue: top.courseCode,
      subtitle: `${formatWrappedHours(top.seconds)} focused — ${topShare}% of your semester study time.`,
      details: [
        { label: 'Course time', value: formatWrappedHours(top.seconds) },
        { label: 'Share', value: `${topShare}%` },
      ],
      bars,
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Top course', value: top.courseCode });
  }

  // 3. Longest session card
  if (longestSession && longestSession.seconds >= 60) {
    dataCards.push({
      id: 'longest_session',
      type: 'longest_session',
      theme: 'amber',
      kicker: 'Longest Session',
      title: 'Deepest focus run',
      heroValue: formatWrappedHours(longestSession.seconds),
      subtitle: `${longestSession.courseCode} · ${longestSession.courseName} on ${formatWrappedDateShort(longestSession.dateKey)}.`,
      details: [
        { label: 'Course', value: longestSession.courseCode },
        { label: 'Date', value: formatWrappedDateShort(longestSession.dateKey) },
      ],
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 4. Best streak card
  const bestStreak = computeBestStreakInPeriod(dailySeconds, bounds.startDate, bounds.endDate);
  if (bestStreak >= 1) {
    dataCards.push({
      id: 'best_streak',
      type: 'best_streak',
      theme: 'copper',
      kicker: 'Best Streak',
      title: 'Days of steady momentum',
      heroValue: String(bestStreak),
      heroUnit: bestStreak === 1 ? 'day' : 'days',
      subtitle: 'Counted with 20+ focus minutes per day (1 automatic weekly freeze).',
      details: [{ label: 'Study days logged', value: String(activeDays) }],
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Best streak', value: `${bestStreak}d` });
  }

  // 5. Favourite study time card
  const timeBuckets = bucketSecondsByDoualaTimeOfDay(input.studentSessions, bounds);
  if (timeBuckets.length > 0 && timeBuckets[0].seconds > 0) {
    const fav = timeBuckets[0];
    dataCards.push({
      id: 'favourite_time',
      type: 'favourite_time',
      theme: 'plum',
      kicker: 'Favourite Study Time',
      title: `Peak window: ${fav.rangeLabel}`,
      heroValue: fav.label,
      subtitle: `${formatWrappedHours(fav.seconds)} (${fav.percent}% of your study time, Africa/Douala).`,
      details: [
        { label: 'Window', value: fav.rangeLabel },
        { label: 'Share', value: `${fav.percent}%` },
      ],
      bars: timeBuckets.slice(0, 4).map((b) => ({
        label: b.label,
        valueLabel: `${b.percent}%`,
        percent: Math.max(8, b.percent),
      })),
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 5b. Best month card (from real Africa/Douala monthly focus seconds)
  const bestMonthData = computeBestMonthInPeriod(dailySeconds, bounds.startDate, bounds.endDate);
  if (bestMonthData) {
    const bm = bestMonthData.bestMonth;
    dataCards.push({
      id: 'best_month',
      type: 'best_month',
      theme: 'ocean',
      kicker: 'Best Month',
      title: 'Peak focus month',
      heroValue: bm.monthLabel,
      subtitle: `${formatWrappedHours(bm.seconds)} logged — ${bm.percent}% of your semester study time.`,
      details: [
        { label: 'Focus time', value: formatWrappedHours(bm.seconds) },
        { label: 'Share', value: `${bm.percent}%` },
      ],
      bars: bestMonthData.months.map((m) => ({
        label: m.monthLabel,
        valueLabel: formatWrappedHours(m.seconds),
        percent: Math.max(8, Math.round((m.seconds / bm.seconds) * 100)),
      })),
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 5c. Study personality card (deterministic from real habits, requires >= 2 sessions)
  const personality = computeStudyPersonality({
    totalSeconds: totalStudentSeconds,
    sessionCount,
    activeDays,
    bestStreak,
    dailySeconds,
    timeBuckets,
  });
  if (personality) {
    dataCards.push({
      id: 'study_personality',
      type: 'study_personality',
      theme: 'plum',
      kicker: 'Study Personality',
      title: 'Built from your real habits',
      heroValue: personality.label,
      subtitle: personality.tagline,
      details: [],
      items: personality.traits,
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Style', value: personality.label });
  }

  // 6. Badges & Weekly Crowns card (skip if neither earned)
  const earnedBadges = evaluateEarnedBadgesInPeriod({
    sessions: input.studentSessions,
    bounds,
    bestStreak,
    weeklyTargetMinutes: input.weeklyTargetMinutes,
    dailySeconds,
    passedResitCount: input.passedResitCount,
  });
  const crownsCount = input.crownsWon.length;
  if (earnedBadges.length > 0 || crownsCount > 0) {
    const items: string[] = [...earnedBadges];
    for (const c of input.crownsWon.slice(0, 3)) {
      items.push(`Weekly Crown · ${c.weekLabel}`);
    }
    const heroValue =
      crownsCount > 0
        ? `${crownsCount} ${crownsCount === 1 ? 'crown' : 'crowns'}`
        : `${earnedBadges.length} ${earnedBadges.length === 1 ? 'badge' : 'badges'}`;
    const subtitleParts: string[] = [];
    if (earnedBadges.length > 0) {
      subtitleParts.push(`${earnedBadges.length} badge${earnedBadges.length === 1 ? '' : 's'} unlocked`);
    }
    if (crownsCount > 0) {
      subtitleParts.push(`${crownsCount} Weekly Champion ${crownsCount === 1 ? 'win' : 'wins'}`);
    }
    dataCards.push({
      id: 'achievements',
      type: 'achievements',
      theme: 'midnight',
      kicker: 'Badges & Crowns',
      title: 'Moments earned',
      heroValue,
      subtitle: subtitleParts.join(' · '),
      details: [
        ...(earnedBadges.length > 0 ? [{ label: 'Badges', value: String(earnedBadges.length) }] : []),
        ...(crownsCount > 0 ? [{ label: 'Weekly crowns', value: String(crownsCount) }] : []),
      ],
      items,
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 7. Verified GPA card
  if (input.matchedSemester && input.matchedSemester.gpa !== null) {
    const ms = input.matchedSemester;
    const prevGpa = input.previousSemester?.gpa ?? null;
    const gpaDelta =
      prevGpa !== null && ms.gpa !== null ? Math.round((ms.gpa - prevGpa) * 100) / 100 : null;
    const details: Array<{ label: string; value: string }> = [
      { label: 'Scale', value: ms.scaleName },
    ];
    if (ms.creditsEarned > 0) {
      details.push({ label: 'Credits earned', value: String(ms.creditsEarned) });
    }
    if (gpaDelta !== null && gpaDelta > 0) {
      details.push({ label: 'Change', value: `+${gpaDelta.toFixed(2)} vs last` });
    }

    dataCards.push({
      id: 'gpa',
      type: 'gpa',
      theme: 'teal',
      kicker: 'Verified Semester GPA',
      title: ms.label,
      heroValue: ms.gpa!.toFixed(2),
      heroUnit: ms.maxGpa !== null ? `/ ${ms.maxGpa}` : undefined,
      subtitle:
        gpaDelta !== null && gpaDelta > 0
          ? `Up +${gpaDelta.toFixed(2)} from ${input.previousSemester!.label}. Verified results only.`
          : 'Based on verified official results only.',
      details,
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({
      label: 'GPA',
      value: ms.maxGpa !== null ? `${ms.gpa!.toFixed(2)}/${ms.maxGpa}` : ms.gpa!.toFixed(2),
    });
  }

  // 8. Biggest course jump card (positive improvement only)
  const jump = findBiggestCourseJump(input.matchedSemester, input.priorCourseAttempts);
  if (jump) {
    dataCards.push({
      id: 'course_jump',
      type: 'course_jump',
      theme: 'emerald',
      kicker: 'Biggest Course Jump',
      title: jump.courseName,
      heroValue: jump.jumpLabel,
      subtitle: `${jump.courseCode}: ${jump.previousLabel} → ${jump.currentLabel} vs ${jump.previousSemesterLabel}.`,
      details: [
        { label: 'Before', value: jump.previousLabel },
        { label: 'After', value: jump.currentLabel },
      ],
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 8b. Resit comebacks card (verified failed -> passed courses only)
  const comebacks = (input.resitComebacks ?? []).filter(
    (c) => c.courseCode.trim() && c.fromGrade.trim() && c.toGrade.trim(),
  );
  if (comebacks.length > 0) {
    const count = comebacks.length;
    dataCards.push({
      id: 'resit_comebacks',
      type: 'resit_comebacks',
      theme: 'emerald',
      kicker: 'Resit Comebacks',
      title: count === 1 ? 'Course turned around' : 'Courses turned around',
      heroValue: String(count),
      heroUnit: count === 1 ? 'comeback' : 'comebacks',
      subtitle: 'Verified failed courses cleared through resit or carry-over.',
      details: [{ label: 'Cleared', value: String(count) }],
      items: comebacks
        .slice(0, 5)
        .map((c) => `${c.courseCode}: ${c.fromGrade} → ${c.toGrade}`),
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Comebacks', value: String(count) });
  }

  // 8c. Quiz topics fixed card (real resolved quiz_weak_topics only)
  const quizFixed = (input.quizTopicsFixed ?? []).filter((t) => t.topic.trim());
  if (quizFixed.length > 0) {
    const count = quizFixed.length;
    const quizAcc =
      input.quizSummary && input.quizSummary.totalQuestions > 0
        ? Math.round((input.quizSummary.totalCorrect / input.quizSummary.totalQuestions) * 100)
        : null;
    dataCards.push({
      id: 'quiz_topics',
      type: 'quiz_topics',
      theme: 'teal',
      kicker: 'Quiz Topics Fixed',
      title: 'Weak spots mastered',
      heroValue: String(count),
      heroUnit: count === 1 ? 'topic' : 'topics',
      subtitle:
        quizAcc !== null
          ? `${input.quizSummary!.completedCount} quiz${input.quizSummary!.completedCount === 1 ? '' : 'zes'} completed with ${quizAcc}% accuracy.`
          : 'Previously missed quiz topics cleared through practice.',
      details: [
        { label: 'Topics cleared', value: String(count) },
        ...(quizAcc !== null ? [{ label: 'Quiz accuracy', value: `${quizAcc}%` }] : []),
      ],
      items: quizFixed
        .slice(0, 5)
        .map((t) => (t.courseCode ? `${t.courseCode} · ${t.topic}` : t.topic)),
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 8d. Self-only comparison card (compares ONLY to student's own previous semester)
  const prevSec = input.previousSemesterFocusSeconds ?? null;
  if (totalStudentSeconds > 0 && prevSec !== null && prevSec > 0) {
    const deltaSec = totalStudentSeconds - prevSec;
    const absDeltaLabel = formatWrappedHours(Math.abs(deltaSec));
    const improved = deltaSec > 0;
    const barMax = Math.max(totalStudentSeconds, prevSec);
    dataCards.push({
      id: 'self_comparison',
      type: 'self_comparison',
      theme: 'midnight',
      kicker: 'vs Your Last Semester',
      title: improved ? 'More focus time than last term' : 'Your own study pace',
      heroValue: improved ? `+${absDeltaLabel}` : formatWrappedHours(totalStudentSeconds),
      subtitle: improved
        ? `Up from ${formatWrappedHours(prevSec)} in your previous semester. Progress against your own pace.`
        : `Logged ${formatWrappedHours(totalStudentSeconds)} this semester compared to ${formatWrappedHours(prevSec)} last term.`,
      details: [
        { label: 'This term', value: formatWrappedHours(totalStudentSeconds) },
        { label: 'Last term', value: formatWrappedHours(prevSec) },
      ],
      bars: [
        {
          label: 'This semester',
          valueLabel: formatWrappedHours(totalStudentSeconds),
          percent: Math.max(8, Math.round((totalStudentSeconds / barMax) * 100)),
        },
        {
          label: 'Previous semester',
          valueLabel: formatWrappedHours(prevSec),
          percent: Math.max(8, Math.round((prevSec / barMax) * 100)),
        },
      ],
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 9. Family total hours card
  let familyTotalSeconds = 0;
  const contributingStudents = new Set<string>();
  for (const s of input.allFamilySessions) {
    const sec = sessionSecondsInBounds(s, bounds);
    if (sec <= 0) continue;
    familyTotalSeconds += sec;
    contributingStudents.add(s.studentId);
  }
  if (familyTotalSeconds > 0) {
    dataCards.push({
      id: 'family_hours',
      type: 'family_hours',
      theme: 'slate',
      kicker: 'Family Total',
      title: 'Studied together',
      heroValue: formatWrappedHours(familyTotalSeconds),
      subtitle: `Combined focus time across ${contributingStudents.size} student${contributingStudents.size === 1 ? '' : 's'} this semester.`,
      details: [
        { label: 'Family hours', value: formatWrappedHours(familyTotalSeconds) },
        { label: 'Students', value: String(contributingStudents.size) },
      ],
      periodLabel: input.periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  if (dataCards.length === 0) {
    return {
      timezone: FOCUS_TIMEZONE,
      bounds,
      hasAnyData: false,
      cards: [],
    };
  }

  const introCard: WrappedCardDTO = {
    id: 'intro',
    type: 'intro',
    theme: 'midnight',
    kicker: 'Semester Wrapped',
    title: input.periodLabel,
    heroValue: input.studentName,
    subtitle: `${dateRangeLabel} · Your verified results and focus highlights.`,
    details: [],
    periodLabel: input.periodLabel,
    studentName: input.studentName,
    dateRangeLabel,
  };

  const recapCard: WrappedCardDTO = {
    id: 'recap',
    type: 'recap',
    theme: 'ocean',
    kicker: 'Semester Recap',
    title: 'Keep building',
    heroValue: input.periodLabel,
    subtitle: `Highlights from ${dateRangeLabel}. Save any card to share with family.`,
    details: recapHighlights.slice(0, 4),
    periodLabel: input.periodLabel,
    studentName: input.studentName,
    dateRangeLabel,
  };

  return {
    timezone: FOCUS_TIMEZONE,
    bounds,
    hasAnyData: true,
    cards: [introCard, ...dataCards, recapCard],
  };
}

export type CanonicalSemesterName = 'First Semester' | 'Second Semester';
export const CANONICAL_SEMESTERS: readonly CanonicalSemesterName[] = [
  'First Semester',
  'Second Semester',
] as const;

/**
 * Normalizes academic year strings like "2025-2026", "2025 / 2026", or "2025-26"
 * into the canonical "2025/2026" form. Returns null if no valid year is present.
 */
export function normalizeAcademicYearKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fullRange = /((?:19|20)\d{2})\s*[-/]\s*((?:19|20)\d{2})/.exec(trimmed);
  if (fullRange) {
    return `${fullRange[1]}/${fullRange[2]}`;
  }

  const shortRange = /((?:19|20)\d{2})\s*[-/]\s*(\d{2})(?!\d)/.exec(trimmed);
  if (shortRange) {
    const startYear = Number(shortRange[1]);
    const century = Math.floor(startYear / 100) * 100;
    const endTwo = Number(shortRange[2]);
    let endYear = century + endTwo;
    if (endYear < startYear) endYear += 100;
    return `${startYear}/${endYear}`;
  }

  const singleYear = /((?:19|20)\d{2})/.exec(trimmed);
  if (singleYear) {
    const startYear = Number(singleYear[1]);
    return `${startYear}/${startYear + 1}`;
  }

  return trimmed.replace(/\s+/g, '');
}

/**
 * Maps semester text into strictly one of the 2 semesters per academic year.
 * Returns null if unrecognized.
 */
export function canonicalSemesterName(
  raw: string | null | undefined,
): CanonicalSemesterName | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (
    /(^|\b)(second|2nd|sem(?:ester)?\s*2|s\s*2|ii|two|spring)(\b|$)/.test(s)
  ) {
    return 'Second Semester';
  }
  if (
    /(^|\b)(first|1st|sem(?:ester)?\s*1|s\s*1|i|one|fall|autumn)(\b|$)/.test(s)
  ) {
    return 'First Semester';
  }
  return null;
}

export function academicYearStartValue(raw: string | null | undefined): number {
  const norm = normalizeAcademicYearKey(raw);
  if (!norm) return 0;
  const m = /^(\d{4})/.exec(norm);
  return m ? Number(m[1]) : 0;
}

export function semesterOrderRank(raw: string | null | undefined): number {
  const sem = canonicalSemesterName(raw);
  if (sem === 'First Semester') return 1;
  if (sem === 'Second Semester') return 2;
  return 9;
}

export function compareAcademicTerms(
  a: { academicYear: string; semester: string },
  b: { academicYear: string; semester: string },
): number {
  const ya = academicYearStartValue(a.academicYear);
  const yb = academicYearStartValue(b.academicYear);
  if (ya !== yb) return ya - yb;
  const ra = semesterOrderRank(a.semester);
  const rb = semesterOrderRank(b.semester);
  if (ra !== rb) return ra - rb;
  return a.semester.localeCompare(b.semester);
}

export interface WrappedGpaSemesterLike {
  resultId: string;
  academicYear: string;
  semester: string;
  label: string;
  gpa: number | null;
  creditsEarned: number;
  totalGradePoints?: number;
  creditsAttempted?: number;
  creditsForGpa?: number;
  courses: Array<{
    courseCode: string;
    courseName: string;
    grade: string;
    gradePoint: number | null;
    mark: number | null;
    creditValue: number;
    earnsCredit: boolean;
  }>;
}

export interface WrappedGpaReportLike {
  scale: { name: string };
  maxGpa: number | null;
  semesters: WrappedGpaSemesterLike[];
  resits: Array<{ courseCode: string; effectiveStatus: string }>;
}

function toWrappedSemester(
  sem: WrappedGpaSemesterLike,
  rep: WrappedGpaReportLike,
): WrappedVerifiedSemester {
  return {
    resultId: sem.resultId,
    academicYear: sem.academicYear,
    semester: sem.semester,
    label: sem.label,
    scaleName: rep.scale.name,
    maxGpa: rep.maxGpa,
    gpa: sem.gpa,
    creditsEarned: sem.creditsEarned,
    totalGradePoints: sem.totalGradePoints,
    creditsAttempted: sem.creditsAttempted,
    creditsForGpa: sem.creditsForGpa,
    verifiedAtMs: null,
    courses: sem.courses.map((c) => ({
      courseCode: c.courseCode,
      courseName: c.courseName,
      grade: c.grade,
      gradePoint: c.gradePoint,
      mark: c.mark,
      creditValue: c.creditValue,
      earnsCredit: c.earnsCredit,
    })),
  };
}

/**
 * Strictly matches a Wrapped period to a single verified semester result.
 * When academicYear + semesterName are set, NEVER falls back to verified_at
 * date windows or compiles unrelated semesters together.
 */
export function matchWrappedSemesterStrict(
  reports: WrappedGpaReportLike[],
  period: {
    startDate: string;
    endDate: string;
    academicYear: string | null;
    semesterName: string | null;
  },
  verifiedAtByResultId: Map<string, number>,
): {
  matchedSemester: WrappedVerifiedSemester | null;
  previousSemester: WrappedVerifiedSemester | null;
  priorCourseAttempts: Array<{
    courseCode: string;
    courseName: string;
    semesterLabel: string;
    grade: string;
    gradePoint: number | null;
    mark: number | null;
  }>;
  passedResitCount: number;
} {
  const passedCodes = new Set<string>();
  for (const rep of reports) {
    for (const r of rep.resits) {
      if (r.effectiveStatus === 'passed') passedCodes.add(r.courseCode);
    }
  }
  const passedResitCount = passedCodes.size;

  const targetYear = normalizeAcademicYearKey(period.academicYear);
  const targetSem = canonicalSemesterName(period.semesterName);

  // 1. Strict match by canonical (academicYear, semester)
  if (targetYear && targetSem) {
    for (const rep of reports) {
      const sorted = [...rep.semesters]
        .filter((s) => s.courses.length > 0 || s.gpa !== null)
        .sort((a, b) => {
          const cmp = compareAcademicTerms(a, b);
          if (cmp !== 0) return cmp;
          const ka = (a as { resultKind?: string }).resultKind === 'resit' ? 1 : 0;
          const kb = (b as { resultKind?: string }).resultKind === 'resit' ? 1 : 0;
          return ka - kb;
        });
      const idx = sorted.findIndex(
        (s) =>
          normalizeAcademicYearKey(s.academicYear) === targetYear &&
          canonicalSemesterName(s.semester) === targetSem,
      );
      if (idx >= 0) {
        const current = sorted[idx];
        const matched = toWrappedSemester(current, rep);
        matched.verifiedAtMs = verifiedAtByResultId.get(current.resultId) ?? null;

        const earlier = sorted.filter((s) => compareAcademicTerms(s, current) < 0);
        const prev = earlier.length > 0 ? toWrappedSemester(earlier[earlier.length - 1], rep) : null;
        const priorAttempts = earlier.flatMap((sem) =>
          sem.courses.map((c) => ({
            courseCode: c.courseCode,
            courseName: c.courseName,
            semesterLabel: sem.label,
            grade: c.grade,
            gradePoint: c.gradePoint,
            mark: c.mark,
          })),
        );
        return {
          matchedSemester: matched,
          previousSemester: prev,
          priorCourseAttempts: priorAttempts,
          passedResitCount,
        };
      }
    }
    // Never fall back to unrelated semesters by date window when year/semester are set.
    return {
      matchedSemester: null,
      previousSemester: null,
      priorCourseAttempts: [],
      passedResitCount,
    };
  }

  // 2. Legacy periods without year/semester metadata: match single verified result inside date window
  const bounds = getWrappedPeriodBounds(period.startDate, period.endDate);
  const verifiedEndMs = bounds.endMs + 60 * 24 * 60 * 60 * 1000;
  let bestMatch: {
    rep: WrappedGpaReportLike;
    sorted: WrappedGpaSemesterLike[];
    idx: number;
    verifiedAtMs: number;
  } | null = null;

  for (const rep of reports) {
    const sorted = [...rep.semesters]
      .filter((s) => s.courses.length > 0 || s.gpa !== null)
      .sort(compareAcademicTerms);
    for (let idx = 0; idx < sorted.length; idx += 1) {
      const sem = sorted[idx];
      const vMs = verifiedAtByResultId.get(sem.resultId);
      if (vMs === undefined) continue;
      if (vMs >= bounds.startMs && vMs <= verifiedEndMs) {
        if (!bestMatch || vMs > bestMatch.verifiedAtMs) {
          bestMatch = { rep, sorted, idx, verifiedAtMs: vMs };
        }
      }
    }
  }

  if (bestMatch) {
    const current = bestMatch.sorted[bestMatch.idx];
    const matched = toWrappedSemester(current, bestMatch.rep);
    matched.verifiedAtMs = bestMatch.verifiedAtMs;
    const earlier = bestMatch.sorted.filter((s) => compareAcademicTerms(s, current) < 0);
    const prev =
      earlier.length > 0 ? toWrappedSemester(earlier[earlier.length - 1], bestMatch.rep) : null;
    const priorAttempts = earlier.flatMap((sem) =>
      sem.courses.map((c) => ({
        courseCode: c.courseCode,
        courseName: c.courseName,
        semesterLabel: sem.label,
        grade: c.grade,
        gradePoint: c.gradePoint,
        mark: c.mark,
      })),
    );
    return {
      matchedSemester: matched,
      previousSemester: prev,
      priorCourseAttempts: priorAttempts,
      passedResitCount,
    };
  }

  return {
    matchedSemester: null,
    previousSemester: null,
    priorCourseAttempts: [],
    passedResitCount,
  };
}

// ============================================================================
// Part 5: Yearly Wrapped (Pure Engine & Strict Unlock Evaluator)
// ============================================================================

export interface YearlyWrappedUnlockResult {
  unlocked: boolean;
  sem1HasDates: boolean;
  sem2HasDates: boolean;
  sem1Ended: boolean;
  sem2Ended: boolean;
  sem1Verified: boolean;
  sem2Verified: boolean;
  sem1EndDate: string | null;
  sem2EndDate: string | null;
  reasons: string[];
}

/**
 * Yearly Wrapped unlocks strictly when BOTH semesters of the academic year
 * have configured dates that have ended (Africa/Douala) AND BOTH have verified results.
 */
export function evaluateYearlyWrappedUnlock(input: {
  academicYear: string;
  sem1Period: { endDate: string } | null;
  sem2Period: { endDate: string } | null;
  hasSem1VerifiedResults: boolean;
  hasSem2VerifiedResults: boolean;
  nowMs?: number;
}): YearlyWrappedUnlockResult {
  const nowMs = input.nowMs ?? Date.now();
  const sem1HasDates = Boolean(input.sem1Period?.endDate);
  const sem2HasDates = Boolean(input.sem2Period?.endDate);
  const sem1Ended = sem1HasDates ? isWrappedUnlocked(input.sem1Period!.endDate, nowMs) : false;
  const sem2Ended = sem2HasDates ? isWrappedUnlocked(input.sem2Period!.endDate, nowMs) : false;
  const sem1Verified = input.hasSem1VerifiedResults;
  const sem2Verified = input.hasSem2VerifiedResults;

  const reasons: string[] = [];
  if (!sem1HasDates) reasons.push(`First Semester dates are not set for ${input.academicYear}.`);
  else if (!sem1Ended) reasons.push(`First Semester has not ended yet (ends ${input.sem1Period!.endDate}).`);
  if (!sem1Verified) reasons.push(`First Semester verified results are missing for ${input.academicYear}.`);

  if (!sem2HasDates) reasons.push(`Second Semester dates are not set for ${input.academicYear}.`);
  else if (!sem2Ended) reasons.push(`Second Semester has not ended yet (ends ${input.sem2Period!.endDate}).`);
  if (!sem2Verified) reasons.push(`Second Semester verified results are missing for ${input.academicYear}.`);

  const unlocked = sem1HasDates && sem2HasDates && sem1Ended && sem2Ended && sem1Verified && sem2Verified;
  return {
    unlocked,
    sem1HasDates,
    sem2HasDates,
    sem1Ended,
    sem2Ended,
    sem1Verified,
    sem2Verified,
    sem1EndDate: input.sem1Period?.endDate ?? null,
    sem2EndDate: input.sem2Period?.endDate ?? null,
    reasons,
  };
}

/**
 * Computes combined weighted Year GPA across verified First and Second Semester results
 * on the same grading scale. Returns null when scales differ or GPA data is missing.
 */
export function computeCombinedYearGpa(
  sem1: WrappedVerifiedSemester | null,
  sem2: WrappedVerifiedSemester | null,
): {
  gpa: number;
  maxGpa: number | null;
  scaleName: string;
  creditsEarned: number;
  creditsForGpa: number;
  totalGradePoints: number;
  method: 'weighted' | 'average';
} | null {
  if (!sem1 || !sem2) return null;
  if (sem1.scaleName !== sem2.scaleName) return null;

  const creditsEarned = (sem1.creditsEarned ?? 0) + (sem2.creditsEarned ?? 0);
  const s1Pts = sem1.totalGradePoints ?? null;
  const s2Pts = sem2.totalGradePoints ?? null;
  const s1Cred = sem1.creditsForGpa ?? null;
  const s2Cred = sem2.creditsForGpa ?? null;

  if (
    s1Pts !== null &&
    s2Pts !== null &&
    s1Cred !== null &&
    s2Cred !== null &&
    s1Cred + s2Cred > 0
  ) {
    const totalGradePoints = Math.round((s1Pts + s2Pts) * 100) / 100;
    const creditsForGpa = s1Cred + s2Cred;
    return {
      gpa: Math.round((totalGradePoints / creditsForGpa) * 100) / 100,
      maxGpa: sem1.maxGpa ?? sem2.maxGpa ?? null,
      scaleName: sem1.scaleName,
      creditsEarned,
      creditsForGpa,
      totalGradePoints,
      method: 'weighted',
    };
  }

  // Fallback: compute quality points directly from graded courses
  let coursePoints = 0;
  let courseCredits = 0;
  for (const sem of [sem1, sem2]) {
    for (const c of sem.courses) {
      if (c.gradePoint !== null && c.creditValue > 0) {
        coursePoints += c.gradePoint * c.creditValue;
        courseCredits += c.creditValue;
      }
    }
  }
  if (courseCredits > 0) {
    const totalGradePoints = Math.round(coursePoints * 100) / 100;
    return {
      gpa: Math.round((totalGradePoints / courseCredits) * 100) / 100,
      maxGpa: sem1.maxGpa ?? sem2.maxGpa ?? null,
      scaleName: sem1.scaleName,
      creditsEarned,
      creditsForGpa: courseCredits,
      totalGradePoints,
      method: 'weighted',
    };
  }

  if (sem1.gpa !== null && sem2.gpa !== null) {
    return {
      gpa: Math.round(((sem1.gpa + sem2.gpa) / 2) * 100) / 100,
      maxGpa: sem1.maxGpa ?? sem2.maxGpa ?? null,
      scaleName: sem1.scaleName,
      creditsEarned,
      creditsForGpa: 0,
      totalGradePoints: 0,
      method: 'average',
    };
  }

  return null;
}

export interface YearlyWrappedComputeInput {
  studentId: string;
  studentName: string;
  academicYear: string;
  sem1Bounds: WrappedPeriodBounds;
  sem2Bounds: WrappedPeriodBounds;
  studentSessions: WrappedSessionInput[];
  allFamilySessions: WrappedSessionInput[];
  weeklyTargetMinutes: number;
  crownsWon: Array<{ weekLabel: string; totalScore: number }>;
  sem1Verified: WrappedVerifiedSemester | null;
  sem2Verified: WrappedVerifiedSemester | null;
  priorCourseAttempts: WrappedComputeInput['priorCourseAttempts'];
  resitComebacks: WrappedResitComeback[];
  resitsClearedCodes: string[];
  quizTopicsFixed: WrappedQuizTopicFixed[];
  quizSummary?: WrappedQuizSummary | null;
}

function secondsInEitherBounds(
  session: WrappedSessionInput,
  b1: WrappedPeriodBounds,
  b2: WrappedPeriodBounds,
): { sem1Sec: number; sem2Sec: number; totalSec: number } {
  const sem1Sec = sessionSecondsInBounds(session, b1);
  // Avoid double counting if Sem 2 dates overlap Sem 1
  const nonOverlapB2: WrappedPeriodBounds | null =
    b2.startMs < b1.endMs && b2.endMs > b1.endMs
      ? { ...b2, startMs: b1.endMs }
      : b2.startMs >= b1.endMs || b2.endMs <= b1.startMs
        ? b2
        : null;
  const sem2Sec = nonOverlapB2 ? sessionSecondsInBounds(session, nonOverlapB2) : 0;
  return { sem1Sec, sem2Sec, totalSec: sem1Sec + sem2Sec };
}

/**
 * Builds the ordered list of Yearly Wrapped cards combining First & Second Semesters.
 * Strictly skips empty cards. Never emits "worst"/"lowest" or student-vs-student rankings.
 */
export function buildYearlyWrappedCards(input: YearlyWrappedComputeInput): {
  timezone: string;
  dateRangeLabel: string;
  hasAnyData: boolean;
  cards: WrappedCardDTO[];
} {
  const overallStartDate =
    input.sem1Bounds.startDate <= input.sem2Bounds.startDate
      ? input.sem1Bounds.startDate
      : input.sem2Bounds.startDate;
  const overallEndDate =
    input.sem1Bounds.endDate >= input.sem2Bounds.endDate
      ? input.sem1Bounds.endDate
      : input.sem2Bounds.endDate;
  const overallBounds = getWrappedPeriodBounds(overallStartDate, overallEndDate);
  const dateRangeLabel = formatDateRangeLabel(overallStartDate, overallEndDate);
  const periodLabel = input.academicYear;

  const dataCards: WrappedCardDTO[] = [];
  const recapHighlights: Array<{ label: string; value: string }> = [];

  let sem1TotalSec = 0;
  let sem2TotalSec = 0;
  let totalSec = 0;
  let sessionCount = 0;
  const dailySeconds = new Map<string, number>();
  const sem1Days = new Set<string>();
  const sem2Days = new Set<string>();
  const courseTotals = new Map<string, { courseCode: string; courseName: string; seconds: number }>();

  for (const s of input.studentSessions) {
    const { sem1Sec, sem2Sec, totalSec: sec } = secondsInEitherBounds(
      s,
      input.sem1Bounds,
      input.sem2Bounds,
    );
    if (sec <= 0) continue;
    sem1TotalSec += sem1Sec;
    sem2TotalSec += sem2Sec;
    totalSec += sec;
    sessionCount += 1;

    const dateKey = formatDoualaDateKey(Math.max(s.startedAtMs, overallBounds.startMs));
    dailySeconds.set(dateKey, (dailySeconds.get(dateKey) ?? 0) + sec);
    if (sem1Sec > 0) sem1Days.add(dateKey);
    if (sem2Sec > 0) sem2Days.add(dateKey);

    const code = s.courseCode.trim().toUpperCase();
    const cur = courseTotals.get(code) ?? { courseCode: code, courseName: s.courseName, seconds: 0 };
    cur.seconds += sec;
    courseTotals.set(code, cur);
  }

  const activeDays = dailySeconds.size;

  // 1. Total hours across the academic year
  if (totalSec > 0) {
    const totalLabel = formatWrappedHours(totalSec);
    dataCards.push({
      id: 'total_hours',
      type: 'total_hours',
      theme: 'emerald',
      kicker: 'Total Year Focus',
      title: 'Hours logged all year',
      heroValue: totalLabel,
      subtitle: `Across ${sessionCount} focused session${sessionCount === 1 ? '' : 's'} on ${activeDays} study day${activeDays === 1 ? '' : 's'}.`,
      details: [
        { label: 'Sessions', value: String(sessionCount) },
        { label: 'Active days', value: String(activeDays) },
      ],
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Total hours', value: totalLabel });
  }

  // 2. Sem 1 vs Sem 2 comparison
  const s1Gpa = input.sem1Verified?.gpa ?? null;
  const s2Gpa = input.sem2Verified?.gpa ?? null;
  const hasSemHours = sem1TotalSec > 0 || sem2TotalSec > 0;
  const hasSemGpas = s1Gpa !== null || s2Gpa !== null;
  if (hasSemHours || hasSemGpas) {
    const details: Array<{ label: string; value: string }> = [];
    if (s1Gpa !== null) details.push({ label: 'Sem 1 GPA', value: s1Gpa.toFixed(2) });
    if (s2Gpa !== null) details.push({ label: 'Sem 2 GPA', value: s2Gpa.toFixed(2) });
    if (input.sem1Verified && input.sem1Verified.creditsEarned > 0) {
      details.push({ label: 'Sem 1 credits', value: String(input.sem1Verified.creditsEarned) });
    }
    if (input.sem2Verified && input.sem2Verified.creditsEarned > 0) {
      details.push({ label: 'Sem 2 credits', value: String(input.sem2Verified.creditsEarned) });
    }

    const bars: Array<{ label: string; valueLabel: string; percent: number }> = [];
    if (hasSemHours) {
      const maxH = Math.max(sem1TotalSec, sem2TotalSec);
      bars.push(
        {
          label: 'First Semester',
          valueLabel: formatWrappedHours(sem1TotalSec),
          percent: sem1TotalSec > 0 ? Math.max(8, Math.round((sem1TotalSec / maxH) * 100)) : 0,
        },
        {
          label: 'Second Semester',
          valueLabel: formatWrappedHours(sem2TotalSec),
          percent: sem2TotalSec > 0 ? Math.max(8, Math.round((sem2TotalSec / maxH) * 100)) : 0,
        },
      );
    }

    const heroValue =
      s1Gpa !== null && s2Gpa !== null
        ? `${s1Gpa.toFixed(2)} → ${s2Gpa.toFixed(2)}`
        : `${formatWrappedHours(sem1TotalSec)} / ${formatWrappedHours(sem2TotalSec)}`;

    const gpaDiff =
      s1Gpa !== null && s2Gpa !== null ? Math.round((s2Gpa - s1Gpa) * 100) / 100 : null;
    const subtitle =
      gpaDiff !== null && gpaDiff > 0
        ? `Strong climb: GPA rose +${gpaDiff.toFixed(2)} from First to Second Semester.`
        : 'Side-by-side look at your two semesters in this academic year.';

    dataCards.push({
      id: 'sem_comparison',
      type: 'sem_comparison',
      theme: 'ocean',
      kicker: 'Sem 1 vs Sem 2',
      title: 'How your year unfolded',
      heroValue,
      subtitle,
      details: details.slice(0, 4),
      bars: bars.length > 0 ? bars : undefined,
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 3. Combined Year GPA
  const yearGpa = computeCombinedYearGpa(input.sem1Verified, input.sem2Verified);
  if (yearGpa) {
    const details: Array<{ label: string; value: string }> = [
      { label: 'Scale', value: yearGpa.scaleName },
      { label: 'Credits earned', value: String(yearGpa.creditsEarned) },
    ];
    if (s1Gpa !== null) details.push({ label: 'Sem 1 GPA', value: s1Gpa.toFixed(2) });
    if (s2Gpa !== null) details.push({ label: 'Sem 2 GPA', value: s2Gpa.toFixed(2) });
    dataCards.push({
      id: 'year_gpa',
      type: 'year_gpa',
      theme: 'teal',
      kicker: 'Year GPA',
      title: `${input.academicYear} combined GPA`,
      heroValue: yearGpa.gpa.toFixed(2),
      heroUnit: yearGpa.maxGpa !== null ? `/ ${yearGpa.maxGpa}` : undefined,
      subtitle:
        yearGpa.method === 'weighted'
          ? `Weighted across ${yearGpa.creditsForGpa} GPA credits from verified Sem 1 & Sem 2 results.`
          : 'Combined from your verified First and Second Semester GPAs.',
      details,
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({
      label: 'Year GPA',
      value: yearGpa.maxGpa !== null ? `${yearGpa.gpa.toFixed(2)}/${yearGpa.maxGpa}` : yearGpa.gpa.toFixed(2),
    });
  }

  // 4. Best month of the year
  const bestMonthData = computeBestMonthInPeriod(dailySeconds, overallStartDate, overallEndDate);
  if (bestMonthData) {
    const bm = bestMonthData.bestMonth;
    dataCards.push({
      id: 'best_month',
      type: 'best_month',
      theme: 'amber',
      kicker: 'Best Month of the Year',
      title: 'Peak focus month',
      heroValue: bm.monthLabel,
      subtitle: `${formatWrappedHours(bm.seconds)} logged — ${bm.percent}% of your total year focus time.`,
      details: [
        { label: 'Focus time', value: formatWrappedHours(bm.seconds) },
        { label: 'Share', value: `${bm.percent}%` },
      ],
      bars: bestMonthData.months.map((m) => ({
        label: m.monthLabel,
        valueLabel: formatWrappedHours(m.seconds),
        percent: Math.max(8, Math.round((m.seconds / bm.seconds) * 100)),
      })),
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 5. Year-long Study Personality
  const bestStreak = computeBestStreakInPeriod(dailySeconds, overallStartDate, overallEndDate);
  const timeBuckets = bucketSecondsByDoualaTimeOfDay(input.studentSessions, overallBounds);
  const personality = computeStudyPersonality({
    totalSeconds: totalSec,
    sessionCount,
    activeDays,
    bestStreak,
    dailySeconds,
    timeBuckets,
  });
  if (personality) {
    dataCards.push({
      id: 'study_personality',
      type: 'study_personality',
      theme: 'plum',
      kicker: 'Study Personality',
      title: 'Your year-long rhythm',
      heroValue: personality.label,
      subtitle: personality.tagline,
      details: [],
      items: personality.traits,
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Style', value: personality.label });
  }

  // 6. Biggest growth (Sem 1 -> Sem 2 course jump, prior year course jump, or GPA jump)
  const priorForSem2 = [
    ...input.priorCourseAttempts,
    ...(input.sem1Verified
      ? input.sem1Verified.courses.map((c) => ({
          courseCode: c.courseCode,
          courseName: c.courseName,
          semesterLabel: input.sem1Verified!.label,
          grade: c.grade,
          gradePoint: c.gradePoint,
          mark: c.mark,
        }))
      : []),
  ];
  const sem2Jump = findBiggestCourseJump(input.sem2Verified, priorForSem2);
  const sem1Jump = findBiggestCourseJump(input.sem1Verified, input.priorCourseAttempts);
  const bestJump =
    sem2Jump && (!sem1Jump || sem2Jump.score >= sem1Jump.score) ? sem2Jump : sem1Jump;

  if (bestJump) {
    dataCards.push({
      id: 'biggest_growth',
      type: 'biggest_growth',
      theme: 'emerald',
      kicker: 'Biggest Growth',
      title: bestJump.courseName,
      heroValue: bestJump.jumpLabel,
      subtitle: `${bestJump.courseCode}: ${bestJump.previousLabel} → ${bestJump.currentLabel} vs ${bestJump.previousSemesterLabel}.`,
      details: [
        { label: 'Before', value: bestJump.previousLabel },
        { label: 'After', value: bestJump.currentLabel },
      ],
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  } else if (s1Gpa !== null && s2Gpa !== null && s2Gpa > s1Gpa) {
    const gpaJump = Math.round((s2Gpa - s1Gpa) * 100) / 100;
    dataCards.push({
      id: 'biggest_growth',
      type: 'biggest_growth',
      theme: 'emerald',
      kicker: 'Biggest Growth',
      title: 'Semester GPA climbed',
      heroValue: `+${gpaJump.toFixed(2)}`,
      heroUnit: 'GPA',
      subtitle: `Moved from ${s1Gpa.toFixed(2)} in First Semester to ${s2Gpa.toFixed(2)} in Second Semester.`,
      details: [
        { label: 'First Semester', value: s1Gpa.toFixed(2) },
        { label: 'Second Semester', value: s2Gpa.toFixed(2) },
      ],
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 7. Comebacks (failed -> passed cleared during the year)
  const comebacks = input.resitComebacks.filter(
    (c) => c.courseCode.trim() && c.fromGrade.trim() && c.toGrade.trim(),
  );
  if (comebacks.length > 0) {
    dataCards.push({
      id: 'resit_comebacks',
      type: 'resit_comebacks',
      theme: 'copper',
      kicker: 'Comebacks',
      title: comebacks.length === 1 ? 'Course turned around' : 'Courses turned around',
      heroValue: String(comebacks.length),
      heroUnit: comebacks.length === 1 ? 'comeback' : 'comebacks',
      subtitle: 'Failed courses turned into verified passes during the year.',
      details: [{ label: 'Cleared', value: String(comebacks.length) }],
      items: comebacks.slice(0, 5).map((c) => `${c.courseCode}: ${c.fromGrade} → ${c.toGrade}`),
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 8. Resits cleared
  const uniqueResits = Array.from(
    new Set(input.resitsClearedCodes.map((code) => code.trim().toUpperCase()).filter(Boolean)),
  );
  if (uniqueResits.length > 0) {
    dataCards.push({
      id: 'resits_cleared',
      type: 'resits_cleared',
      theme: 'teal',
      kicker: 'Resits Cleared',
      title: 'Passed and moved forward',
      heroValue: String(uniqueResits.length),
      heroUnit: uniqueResits.length === 1 ? 'course' : 'courses',
      subtitle: 'Verified resit passes earned during this academic year.',
      details: [{ label: 'Resits cleared', value: String(uniqueResits.length) }],
      items: uniqueResits.slice(0, 6),
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
    recapHighlights.push({ label: 'Resits cleared', value: String(uniqueResits.length) });
  }

  // 9. Quiz topics fixed across the year
  const quizFixed = input.quizTopicsFixed.filter((t) => t.topic.trim());
  if (quizFixed.length > 0) {
    const quizAcc =
      input.quizSummary && input.quizSummary.totalQuestions > 0
        ? Math.round((input.quizSummary.totalCorrect / input.quizSummary.totalQuestions) * 100)
        : null;
    dataCards.push({
      id: 'quiz_topics',
      type: 'quiz_topics',
      theme: 'ocean',
      kicker: 'Quiz Topics Fixed',
      title: 'Weak spots mastered',
      heroValue: String(quizFixed.length),
      heroUnit: quizFixed.length === 1 ? 'topic' : 'topics',
      subtitle:
        quizAcc !== null
          ? `${input.quizSummary!.completedCount} quiz${input.quizSummary!.completedCount === 1 ? '' : 'zes'} completed with ${quizAcc}% accuracy.`
          : 'Previously missed quiz topics cleared during the year.',
      details: [
        { label: 'Topics cleared', value: String(quizFixed.length) },
        ...(quizAcc !== null ? [{ label: 'Quiz accuracy', value: `${quizAcc}%` }] : []),
      ],
      items: quizFixed
        .slice(0, 5)
        .map((t) => (t.courseCode ? `${t.courseCode} · ${t.topic}` : t.topic)),
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 10. Badges & Weekly Crowns across the year
  const earnedBadges = evaluateEarnedBadgesInPeriod({
    sessions: input.studentSessions,
    bounds: overallBounds,
    bestStreak,
    weeklyTargetMinutes: input.weeklyTargetMinutes,
    dailySeconds,
    passedResitCount: uniqueResits.length + comebacks.length,
  });
  const crownsCount = input.crownsWon.length;
  if (earnedBadges.length > 0 || crownsCount > 0) {
    const items: string[] = [...earnedBadges];
    for (const c of input.crownsWon.slice(0, 3)) {
      items.push(`Weekly Crown · ${c.weekLabel}`);
    }
    dataCards.push({
      id: 'achievements',
      type: 'achievements',
      theme: 'midnight',
      kicker: 'Year Achievements',
      title: 'Moments earned',
      heroValue:
        crownsCount > 0
          ? `${crownsCount} ${crownsCount === 1 ? 'crown' : 'crowns'}`
          : `${earnedBadges.length} ${earnedBadges.length === 1 ? 'badge' : 'badges'}`,
      subtitle: [
        earnedBadges.length > 0 ? `${earnedBadges.length} badge${earnedBadges.length === 1 ? '' : 's'} unlocked` : '',
        crownsCount > 0 ? `${crownsCount} Weekly Champion ${crownsCount === 1 ? 'win' : 'wins'}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      details: [
        ...(earnedBadges.length > 0 ? [{ label: 'Badges', value: String(earnedBadges.length) }] : []),
        ...(crownsCount > 0 ? [{ label: 'Weekly crowns', value: String(crownsCount) }] : []),
      ],
      items,
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  // 11. Family Total (aggregate combined focus time ONLY — no ranking or student names)
  let familyTotalSec = 0;
  let familyCount = 0;
  const familySet = new Set<string>();
  for (const s of input.allFamilySessions) {
    const { totalSec: sec } = secondsInEitherBounds(s, input.sem1Bounds, input.sem2Bounds);
    if (sec <= 0) continue;
    familyTotalSec += sec;
    familySet.add(s.studentId);
  }
  familyCount = familySet.size;
  if (familyTotalSec > 0) {
    dataCards.push({
      id: 'family_hours',
      type: 'family_hours',
      theme: 'slate',
      kicker: 'Family Total',
      title: 'A whole year together',
      heroValue: formatWrappedHours(familyTotalSec),
      subtitle: `Combined focus time across ${familyCount} student${familyCount === 1 ? '' : 's'} this academic year.`,
      details: [
        { label: 'Family hours', value: formatWrappedHours(familyTotalSec) },
        { label: 'Students', value: String(familyCount) },
      ],
      periodLabel,
      studentName: input.studentName,
      dateRangeLabel,
    });
  }

  if (dataCards.length === 0) {
    return {
      timezone: FOCUS_TIMEZONE,
      dateRangeLabel,
      hasAnyData: false,
      cards: [],
    };
  }

  const introCard: WrappedCardDTO = {
    id: 'yearly_intro',
    type: 'intro',
    theme: 'midnight',
    kicker: 'Yearly Wrapped',
    title: input.academicYear,
    heroValue: input.studentName,
    subtitle: `${dateRangeLabel} · Both semesters together in one story.`,
    details: [],
    periodLabel,
    studentName: input.studentName,
    dateRangeLabel,
  };

  const recapCard: WrappedCardDTO = {
    id: 'yearly_recap',
    type: 'recap',
    theme: 'ocean',
    kicker: 'Year Recap',
    title: 'Proud of the journey',
    heroValue: input.academicYear,
    subtitle: `Highlights from ${dateRangeLabel}. Save a shareable summary for family.`,
    details: recapHighlights.slice(0, 4),
    periodLabel,
    studentName: input.studentName,
    dateRangeLabel,
  };

  return {
    timezone: FOCUS_TIMEZONE,
    dateRangeLabel,
    hasAnyData: true,
    cards: [introCard, ...dataCards, recapCard],
  };
}
