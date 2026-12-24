import {
  doualaLocalMidnightUtcMs,
  formatDoualaDateKey,
  getDoualaDateParts,
  getDoualaWeekBounds,
} from '../focus/doualaTime.js';

export const XP_PER_MINUTE = 1;
export const MAX_DAILY_XP = 180;
export const MAX_WEEKLY_XP = MAX_DAILY_XP * 7; // 1260
export const STREAK_MIN_DAILY_MINUTES = 20;
export const STREAK_MIN_DAILY_SECONDS = STREAK_MIN_DAILY_MINUTES * 60;
export const MAX_FREEZES_PER_WEEK = 1;

export const BADGE_WINDOW_MIN_MINUTES = 20;
export const BADGE_WINDOW_MIN_SECONDS = BADGE_WINDOW_MIN_MINUTES * 60;

export type LeagueBadgeId =
  | 'night_owl'
  | 'early_bird'
  | 'seven_day_fire'
  | 'comeback_kid'
  | 'target_crusher';

export interface LeagueSessionSegmentInput {
  startedAtMs: number;
  endedAtMs: number | null;
}

export interface LeagueSessionInput {
  studentId: string;
  startedAtMs: number;
  endedAtMs: number | null;
  countedSeconds: number;
  /** Exact non-paused active intervals. When omitted (legacy rows), falls back to startedAtMs..endedAtMs. */
  segments?: LeagueSessionSegmentInput[];
}

export interface LeagueBadgeDTO {
  id: LeagueBadgeId;
  label: string;
  description: string;
  earned: boolean;
  earnedDetail: string;
}

export interface DailyXpSummary {
  totalXp: number;
  weekXp: number;
  todayXp: number;
  dailySecondsByDate: Map<string, number>;
  dailyXpByDate: Map<string, number>;
}

export interface StreakResult {
  currentStreak: number;
  longestStreak: number;
  weekStreakDays: number;
  todayQualified: boolean;
  todayMinutes: number;
  freezeAvailableThisWeek: boolean;
  freezeUsedDateThisWeek: string | null;
}

export interface LeagueBoardEntry {
  studentId: string;
  displayName: string;
  username: string;
  rank: number;
  tied: boolean;
  value: number;
  displayValue: string;
  gapToNextLabel: string | null;
  detail: string | null;
}

export interface ChampionStanding {
  studentId: string;
  displayName: string;
  username: string;
  rank: number;
  tied: boolean;
  weekXp: number;
  xpPct: number;
  xpComponent: number;
  goalPct: number;
  goalPctCapped: number;
  goalComponent: number;
  weekStreakDays: number;
  streakPct: number;
  streakComponent: number;
  totalScore: number;
  maths: string;
  gapToNextLabel: string | null;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseDateKeyToUtcMidnightMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map((v) => Number.parseInt(v, 10));
  return doualaLocalMidnightUtcMs(y, m, d);
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const baseMs = parseDateKeyToUtcMidnightMs(dateKey);
  return formatDoualaDateKey(baseMs + deltaDays * 24 * 60 * 60 * 1000);
}

export function getWeekStartKeyForUtcMs(utcMs: number): string {
  return getDoualaWeekBounds(utcMs).label.slice(0, 10);
}

export function getWeekStartKeyForDateKey(dateKey: string): string {
  const midMs = parseDateKeyToUtcMidnightMs(dateKey) + 12 * 60 * 60 * 1000;
  return getWeekStartKeyForUtcMs(midMs);
}

export function getWeekEndKeyForStartKey(weekStartKey: string): string {
  return addDaysToDateKey(weekStartKey, 6);
}

export function listDateKeysInWeek(weekStartKey: string): string[] {
  const days: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    days.push(addDaysToDateKey(weekStartKey, i));
  }
  return days;
}

/**
 * Calculates daily study seconds and XP (1 XP/min, strictly capped at 180 XP per Africa/Douala day).
 * Caller MUST pass only non-deleted sessions so deleted sessions contribute 0 XP.
 */
export function computeStudentXp(
  sessions: LeagueSessionInput[],
  nowMs: number,
  weekStartKeyOverride?: string,
): DailyXpSummary {
  const dailySecondsByDate = new Map<string, number>();

  for (const s of sessions) {
    const sec = Math.max(0, Math.floor(s.countedSeconds));
    if (sec <= 0) continue;
    const key = formatDoualaDateKey(s.startedAtMs);
    dailySecondsByDate.set(key, (dailySecondsByDate.get(key) ?? 0) + sec);
  }

  const dailyXpByDate = new Map<string, number>();
  let totalXp = 0;
  for (const [dateKey, sec] of dailySecondsByDate.entries()) {
    const xp = Math.min(MAX_DAILY_XP, Math.floor(sec / 60) * XP_PER_MINUTE);
    dailyXpByDate.set(dateKey, xp);
    totalXp += xp;
  }

  const weekStartKey = weekStartKeyOverride ?? getWeekStartKeyForUtcMs(nowMs);
  const weekDays = listDateKeysInWeek(weekStartKey);
  let weekXp = 0;
  for (const d of weekDays) {
    weekXp += dailyXpByDate.get(d) ?? 0;
  }

  const todayKey = formatDoualaDateKey(nowMs);
  const todayXp = dailyXpByDate.get(todayKey) ?? 0;

  return {
    totalXp,
    weekXp,
    todayXp,
    dailySecondsByDate,
    dailyXpByDate,
  };
}

/**
 * Computes current & longest streak in Africa/Douala:
 * - A day qualifies with 20+ minutes (1200+ seconds) of focus time.
 * - 1 automatic freeze per Mon-Sun week bridges a single missed day without resetting the streak
 *   (it does NOT add to the streak count).
 * - Today is never treated as missed while the day is still in progress.
 */
export function computeStudentStreak(
  dailySecondsByDate: Map<string, number>,
  nowMs: number,
  weekStartKeyOverride?: string,
): StreakResult {
  const todayKey = formatDoualaDateKey(nowMs);
  const targetWeekStartKey = weekStartKeyOverride ?? getWeekStartKeyForUtcMs(nowMs);
  const targetWeekDays = listDateKeysInWeek(targetWeekStartKey);
  const targetWeekDaySet = new Set(targetWeekDays);

  const qualifiedDays = new Set<string>();
  for (const [dateKey, sec] of dailySecondsByDate.entries()) {
    if (sec >= STREAK_MIN_DAILY_SECONDS) {
      qualifiedDays.add(dateKey);
    }
  }

  const todaySeconds = dailySecondsByDate.get(todayKey) ?? 0;
  const todayMinutes = Math.floor(todaySeconds / 60);
  const todayQualified = qualifiedDays.has(todayKey);

  let weekStreakDays = 0;
  for (const d of targetWeekDays) {
    if (qualifiedDays.has(d)) weekStreakDays += 1;
  }

  const sortedQualified = Array.from(qualifiedDays).sort();
  if (sortedQualified.length === 0) {
    return {
      currentStreak: 0,
      longestStreak: 0,
      weekStreakDays,
      todayQualified,
      todayMinutes,
      freezeAvailableThisWeek: true,
      freezeUsedDateThisWeek: null,
    };
  }

  const earliestKey = sortedQualified[0];
  const endKey = earliestKey > todayKey ? earliestKey : todayKey;

  let currentStreak = 0;
  let longestStreak = 0;
  const freezesUsedByWeek = new Map<string, number>();
  let freezeUsedDateThisWeek: string | null = null;

  let cursor = earliestKey;
  while (cursor <= endKey) {
    if (qualifiedDays.has(cursor)) {
      currentStreak += 1;
      if (currentStreak > longestStreak) longestStreak = currentStreak;
    } else if (cursor === todayKey) {
      // Day still in progress — never break streak or spend freeze on today
    } else if (currentStreak > 0) {
      const weekKey = getWeekStartKeyForDateKey(cursor);
      const used = freezesUsedByWeek.get(weekKey) ?? 0;
      if (used < MAX_FREEZES_PER_WEEK) {
        freezesUsedByWeek.set(weekKey, used + 1);
        if (targetWeekDaySet.has(cursor)) {
          freezeUsedDateThisWeek = cursor;
        }
      } else {
        currentStreak = 0;
      }
    }
    cursor = addDaysToDateKey(cursor, 1);
  }

  return {
    currentStreak,
    longestStreak,
    weekStreakDays,
    todayQualified,
    todayMinutes,
    freezeAvailableThisWeek: (freezesUsedByWeek.get(targetWeekStartKey) ?? 0) < MAX_FREEZES_PER_WEEK,
    freezeUsedDateThisWeek,
  };
}

/**
 * Returns total overlap in seconds between [rangeStartMs, rangeEndMs) and a daily Africa/Douala
 * local hour window [startHour, endHour) (e.g. 20..23 for 8pm-11pm, 0..5 for midnight-5am).
 */
export function computeOverlapWithDoualaHourWindow(
  rangeStartMs: number,
  rangeEndMs: number,
  startHour: number,
  endHour: number,
): number {
  if (rangeEndMs <= rangeStartMs) return 0;
  let totalMs = 0;
  let cursorDateKey = formatDoualaDateKey(rangeStartMs);
  const lastDateKey = formatDoualaDateKey(rangeEndMs - 1);

  let guard = 0;
  while (cursorDateKey <= lastDateKey && guard < 10) {
    guard += 1;
    const midnightMs = parseDateKeyToUtcMidnightMs(cursorDateKey);
    const windowStartMs = midnightMs + startHour * 60 * 60 * 1000;
    const windowEndMs = midnightMs + endHour * 60 * 60 * 1000;
    const overlapStart = Math.max(rangeStartMs, windowStartMs);
    const overlapEnd = Math.min(rangeEndMs, windowEndMs);
    if (overlapEnd > overlapStart) {
      totalMs += overlapEnd - overlapStart;
    }
    cursorDateKey = addDaysToDateKey(cursorDateKey, 1);
  }
  return Math.floor(totalMs / 1000);
}

function overlapSecondsExact(
  rangeStartMs: number,
  rangeEndMs: number,
  windowStartMs: number,
  windowEndMs: number,
): number {
  const s = Math.max(rangeStartMs, windowStartMs);
  const e = Math.min(rangeEndMs, windowEndMs);
  return e > s ? (e - s) / 1000 : 0;
}

function resolveActiveIntervals(
  sessions: LeagueSessionInput[],
  fallbackNowMs?: number,
): Array<{ startMs: number; endMs: number }> {
  const intervals: Array<{ startMs: number; endMs: number }> = [];
  for (const s of sessions) {
    if (s.segments && s.segments.length > 0) {
      for (const seg of s.segments) {
        const startMs = seg.startedAtMs;
        const endMs = seg.endedAtMs ?? s.endedAtMs ?? fallbackNowMs ?? startMs;
        if (endMs > startMs) {
          intervals.push({ startMs, endMs });
        }
      }
      continue;
    }

    if (s.countedSeconds <= 0) continue;
    const rawStart = s.startedAtMs;
    const rawEnd = Math.min(
      s.endedAtMs !== null ? s.endedAtMs : rawStart + s.countedSeconds * 1000,
      rawStart + s.countedSeconds * 1000,
    );
    if (rawEnd > rawStart) {
      intervals.push({ startMs: rawStart, endMs: rawEnd });
    }
  }
  return intervals;
}

export interface NightOwlResult {
  earned: boolean;
  bestEveningMinutes: number;
  bestEveningDate: string | null;
  qualifyingEveningCount: number;
}

export interface EarlyBirdResult {
  earned: boolean;
  bestMorningMinutes: number;
  bestMorningDate: string | null;
  qualifyingMorningCount: number;
  blockedDate: string | null;
  blockedPastMidnightMinutes: number;
  blockedMorningMinutes: number;
}

/**
 * Night Owl badge rule:
 * - Window is 20:00 (8pm) to 02:00 (2am) Africa/Douala, crossing midnight.
 * - Attributed to the evening date E when the window started: [E 20:00, E+1 02:00).
 * - Requires 20+ focus minutes inside that evening's window (paused time excluded).
 * - No midnight–5am disqualification.
 */
export function evaluateNightOwl(
  sessions: LeagueSessionInput[],
  weekStartKey: string,
  nowMs?: number,
): NightOwlResult {
  const intervals = resolveActiveIntervals(sessions, nowMs);
  const weekDays = listDateKeysInWeek(weekStartKey);

  let bestEveningSeconds = 0;
  let bestEveningDate: string | null = null;
  let qualifyingEveningCount = 0;

  for (const dateKey of weekDays) {
    const midnightMs = parseDateKeyToUtcMidnightMs(dateKey);
    const windowStartMs = midnightMs + 20 * 60 * 60 * 1000;
    const windowEndMs = midnightMs + 26 * 60 * 60 * 1000; // Next day 02:00 WAT

    let sec = 0;
    for (const iv of intervals) {
      sec += overlapSecondsExact(iv.startMs, iv.endMs, windowStartMs, windowEndMs);
    }

    if (sec >= BADGE_WINDOW_MIN_SECONDS) {
      qualifyingEveningCount += 1;
    }
    if (sec > bestEveningSeconds) {
      bestEveningSeconds = sec;
      bestEveningDate = dateKey;
    }
  }

  return {
    earned: qualifyingEveningCount > 0,
    bestEveningMinutes: Math.floor(bestEveningSeconds / 60),
    bestEveningDate,
    qualifyingEveningCount,
  };
}

/**
 * Early Bird badge rule:
 * - Window is 04:00 (4am) to 08:00 (8am) Africa/Douala.
 * - Requires 20+ focus minutes inside that morning's window (paused time excluded).
 * - Minimum-sleep rule: disqualified for morning M if ANY active focus time occurred
 *   past midnight that night ([M 00:00, M 04:00) Africa/Douala).
 */
export function evaluateEarlyBird(
  sessions: LeagueSessionInput[],
  weekStartKey: string,
  nowMs?: number,
): EarlyBirdResult {
  const intervals = resolveActiveIntervals(sessions, nowMs);
  const weekDays = listDateKeysInWeek(weekStartKey);

  let bestMorningSeconds = 0;
  let bestMorningDate: string | null = null;
  let qualifyingMorningCount = 0;

  let blockedDate: string | null = null;
  let blockedMorningSeconds = 0;
  let blockedPastMidnightSeconds = 0;

  for (const dateKey of weekDays) {
    const midnightMs = parseDateKeyToUtcMidnightMs(dateKey);
    const pastMidnightStartMs = midnightMs;
    const pastMidnightEndMs = midnightMs + 4 * 60 * 60 * 1000; // [00:00, 04:00)
    const morningStartMs = pastMidnightEndMs;
    const morningEndMs = midnightMs + 8 * 60 * 60 * 1000; // [04:00, 08:00)

    let morningSec = 0;
    let pastMidnightSec = 0;
    for (const iv of intervals) {
      morningSec += overlapSecondsExact(iv.startMs, iv.endMs, morningStartMs, morningEndMs);
      pastMidnightSec += overlapSecondsExact(iv.startMs, iv.endMs, pastMidnightStartMs, pastMidnightEndMs);
    }

    if (pastMidnightSec > 0) {
      if (morningSec > blockedMorningSeconds) {
        blockedMorningSeconds = morningSec;
        blockedPastMidnightSeconds = pastMidnightSec;
        blockedDate = dateKey;
      }
      continue;
    }

    if (morningSec >= BADGE_WINDOW_MIN_SECONDS) {
      qualifyingMorningCount += 1;
    }
    if (morningSec > bestMorningSeconds) {
      bestMorningSeconds = morningSec;
      bestMorningDate = dateKey;
    }
  }

  return {
    earned: qualifyingMorningCount > 0,
    bestMorningMinutes: Math.floor(bestMorningSeconds / 60),
    bestMorningDate,
    qualifyingMorningCount,
    blockedDate,
    blockedPastMidnightMinutes: Math.ceil(blockedPastMidnightSeconds / 60),
    blockedMorningMinutes: Math.floor(blockedMorningSeconds / 60),
  };
}

export function evaluateStudentBadges(input: {
  sessions: LeagueSessionInput[];
  weekStartMs: number;
  weekEndMs: number;
  weekStartKey?: string;
  nowMs?: number;
  longestStreak: number;
  currentStreak: number;
  passedResitCount: number;
  goalPercent: number;
}): LeagueBadgeDTO[] {
  const weekStartKey = input.weekStartKey ?? getWeekStartKeyForUtcMs(input.weekStartMs);
  const nightOwl = evaluateNightOwl(input.sessions, weekStartKey, input.nowMs);
  const earlyBird = evaluateEarlyBird(input.sessions, weekStartKey, input.nowMs);
  const bestStreak = Math.max(input.longestStreak, input.currentStreak);
  const fireEarned = bestStreak >= 7;
  const comebackEarned = input.passedResitCount > 0;
  const targetEarned = input.goalPercent >= 100;

  return [
    {
      id: 'night_owl',
      label: 'Night Owl',
      description: '20+ focus min between 8pm and 2am (counted as the evening it started; pauses excluded).',
      earned: nightOwl.earned,
      earnedDetail: nightOwl.earned
        ? `${nightOwl.bestEveningMinutes} min studied 8pm–2am (${nightOwl.bestEveningDate})`
        : nightOwl.bestEveningMinutes > 0
          ? `Best: ${nightOwl.bestEveningMinutes}/${BADGE_WINDOW_MIN_MINUTES} min 8pm–2am`
          : 'No 8pm–2am session yet',
    },
    {
      id: 'early_bird',
      label: 'Early Bird',
      description: '20+ focus min between 4am and 8am with no study past midnight that night (pauses excluded).',
      earned: earlyBird.earned,
      earnedDetail: earlyBird.earned
        ? `${earlyBird.bestMorningMinutes} min studied 4–8am (${earlyBird.bestMorningDate})`
        : earlyBird.blockedDate && earlyBird.blockedMorningMinutes > 0
          ? `Blocked (${earlyBird.blockedDate}): studied ${earlyBird.blockedPastMidnightMinutes} min past midnight`
          : earlyBird.bestMorningMinutes > 0
            ? `Best: ${earlyBird.bestMorningMinutes}/${BADGE_WINDOW_MIN_MINUTES} min 4–8am`
            : 'No 4–8am session yet',
    },
    {
      id: 'seven_day_fire',
      label: '7-day Fire',
      description: 'Reach a 7-day study streak (20+ min/day, 1 freeze/week).',
      earned: fireEarned,
      earnedDetail: fireEarned ? `Best streak: ${bestStreak} days` : `Best so far: ${bestStreak}/7 days`,
    },
    {
      id: 'comeback_kid',
      label: 'Comeback Kid',
      description: 'Pass a resit course after previously not earning credit.',
      earned: comebackEarned,
      earnedDetail: comebackEarned
        ? `${input.passedResitCount} resit${input.passedResitCount === 1 ? '' : 's'} passed`
        : 'No passed resit yet',
    },
    {
      id: 'target_crusher',
      label: 'Target Crusher',
      description: 'Hit 100% or more of your weekly study goal.',
      earned: targetEarned,
      earnedDetail: `${round1(input.goalPercent)}% of weekly goal`,
    },
  ];
}

/**
 * Standard competition ranking (1, 1, 3) with positive "X to next spot" labels
 * and strictly never using the word "last".
 */
export function rankBoardEntries(
  rows: Array<{
    studentId: string;
    displayName: string;
    username: string;
    value: number;
    displayValue: string;
    detail?: string | null;
  }>,
  formatGap: (delta: number) => string,
): LeagueBoardEntry[] {
  if (rows.length === 0) return [];
  const sorted = [...rows].sort(
    (a, b) => b.value - a.value || a.displayName.localeCompare(b.displayName),
  );

  // Count frequencies per exact rounded value to detect ties
  const valueCounts = new Map<number, number>();
  for (const r of sorted) {
    const key = round2(r.value);
    valueCounts.set(key, (valueCounts.get(key) ?? 0) + 1);
  }

  let prevKey: number | null = null;
  let currentRank = 1;
  let prevDistinctValue: number | null = null;

  return sorted.map((row, idx) => {
    const key = round2(row.value);
    const tied = (valueCounts.get(key) ?? 0) > 1;
    let gapToNextLabel: string | null = null;

    if (prevKey === null) {
      currentRank = 1;
      gapToNextLabel = tied ? 'Tied for #1' : 'Leading';
    } else if (key === prevKey) {
      // Same rank as previous; gap stays relative to the distinct tier directly above
      if (currentRank === 1) {
        gapToNextLabel = 'Tied for #1';
      } else if (prevDistinctValue !== null) {
        const diff = round2(prevDistinctValue - row.value);
        gapToNextLabel = `${formatGap(diff)} to next spot`;
      }
    } else {
      prevDistinctValue = prevKey;
      currentRank = idx + 1;
      const diff = round2(prevDistinctValue - row.value);
      gapToNextLabel = `${formatGap(diff)} to next spot`;
    }

    prevKey = key;

    return {
      studentId: row.studentId,
      displayName: row.displayName,
      username: row.username,
      rank: currentRank,
      tied,
      value: round2(row.value),
      displayValue: row.displayValue,
      gapToNextLabel,
      detail: row.detail ?? null,
    };
  });
}

/**
 * Weekly Champion formula:
 * - 40% XP (weekXp / 1260 * 100, capped at 100)
 * - 40% goal % (capped at 100)
 * - 20% streak days (weekStreakDays / 7 * 100, capped at 100)
 * Includes full transparent maths breakdown string.
 */
export function computeWeeklyChampionStandings(
  inputs: Array<{
    studentId: string;
    displayName: string;
    username: string;
    weekXp: number;
    goalPct: number;
    weekStreakDays: number;
  }>,
): ChampionStanding[] {
  if (inputs.length === 0) return [];

  const computed = inputs.map((item) => {
    const xpPct = round1(Math.min(100, (Math.max(0, item.weekXp) / MAX_WEEKLY_XP) * 100));
    const goalPctCapped = round1(Math.min(100, Math.max(0, item.goalPct)));
    const streakPct = round1(Math.min(100, (Math.max(0, item.weekStreakDays) / 7) * 100));

    const xpComponent = round2(xpPct * 0.4);
    const goalComponent = round2(goalPctCapped * 0.4);
    const streakComponent = round2(streakPct * 0.2);
    const totalScore = round2(xpComponent + goalComponent + streakComponent);

    const maths =
      `40%×${xpPct.toFixed(1)}% (${item.weekXp}/${MAX_WEEKLY_XP} XP) ` +
      `+ 40%×${goalPctCapped.toFixed(1)}% goal ` +
      `+ 20%×${streakPct.toFixed(1)}% (${item.weekStreakDays}/7 days) ` +
      `= ${xpComponent.toFixed(1)} + ${goalComponent.toFixed(1)} + ${streakComponent.toFixed(1)} ` +
      `= ${totalScore.toFixed(1)}`;

    return {
      studentId: item.studentId,
      displayName: item.displayName,
      username: item.username,
      weekXp: item.weekXp,
      xpPct,
      xpComponent,
      goalPct: round1(item.goalPct),
      goalPctCapped,
      goalComponent,
      weekStreakDays: item.weekStreakDays,
      streakPct,
      streakComponent,
      totalScore,
      maths,
    };
  });

  const ranked = rankBoardEntries(
    computed.map((c) => ({
      studentId: c.studentId,
      displayName: c.displayName,
      username: c.username,
      value: c.totalScore,
      displayValue: `${c.totalScore.toFixed(1)} pts`,
    })),
    (delta) => `${delta.toFixed(1)} pts`,
  );

  const byId = new Map(computed.map((c) => [c.studentId, c]));
  return ranked.map((r) => {
    const c = byId.get(r.studentId)!;
    return {
      ...c,
      rank: r.rank,
      tied: r.tied,
      gapToNextLabel: r.gapToNextLabel,
    };
  });
}

export function formatDoualaLocalHour(utcMs: number): string {
  const p = getDoualaDateParts(utcMs);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}
