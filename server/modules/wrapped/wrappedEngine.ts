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
  | 'achievements'
  | 'gpa'
  | 'course_jump'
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
  verifiedAtMs: number | null;
  courses: WrappedVerifiedCourse[];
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
