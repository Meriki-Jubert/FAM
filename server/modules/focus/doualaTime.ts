/**
 * Timezone helpers for Africa/Douala (UTC+1, no DST) with weeks starting on Monday.
 * Pure functions with zero DB dependency so boundaries are deterministically unit-testable.
 */

export const FOCUS_TIMEZONE = 'Africa/Douala';
const DOUALA_OFFSET_MS = 60 * 60 * 1000; // WAT = UTC+1 year-round

export interface DoualaDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  dayOfWeek: number; // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  hour: number;
  minute: number;
}

export interface PeriodBounds {
  startMs: number;
  endMs: number; // exclusive
  label: string;
}

export function getDoualaDateParts(utcMs: number): DoualaDateParts {
  const shifted = new Date(utcMs + DOUALA_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    dayOfWeek: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/** Converts a local Africa/Douala calendar date (00:00:00.000) to UTC epoch ms. */
export function doualaLocalMidnightUtcMs(year: number, month1Based: number, day: number): number {
  return Date.UTC(year, month1Based - 1, day, 0, 0, 0, 0) - DOUALA_OFFSET_MS;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDoualaDateKey(utcMs: number): string {
  const p = getDoualaDateParts(utcMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function getDoualaDayBounds(nowMs: number): PeriodBounds {
  const p = getDoualaDateParts(nowMs);
  const startMs = doualaLocalMidnightUtcMs(p.year, p.month, p.day);
  const endMs = startMs + 24 * 60 * 60 * 1000;
  return {
    startMs,
    endMs,
    label: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`,
  };
}

/** Monday 00:00 Africa/Douala through next Monday 00:00 Africa/Douala. */
export function getDoualaWeekBounds(nowMs: number): PeriodBounds {
  const p = getDoualaDateParts(nowMs);
  // Convert JS dayOfWeek (0=Sun..6=Sat) to days since Monday (Mon=0..Sun=6)
  const daysSinceMonday = (p.dayOfWeek + 6) % 7;
  const todayStartMs = doualaLocalMidnightUtcMs(p.year, p.month, p.day);
  const startMs = todayStartMs - daysSinceMonday * 24 * 60 * 60 * 1000;
  const endMs = startMs + 7 * 24 * 60 * 60 * 1000;
  const startParts = getDoualaDateParts(startMs);
  const endInclusiveParts = getDoualaDateParts(endMs - 1000);
  return {
    startMs,
    endMs,
    label: `${startParts.year}-${pad2(startParts.month)}-${pad2(startParts.day)} to ${endInclusiveParts.year}-${pad2(endInclusiveParts.month)}-${pad2(endInclusiveParts.day)}`,
  };
}

export function getDoualaMonthBounds(nowMs: number): PeriodBounds {
  const p = getDoualaDateParts(nowMs);
  const startMs = doualaLocalMidnightUtcMs(p.year, p.month, 1);
  const nextMonthYear = p.month === 12 ? p.year + 1 : p.year;
  const nextMonth = p.month === 12 ? 1 : p.month + 1;
  const endMs = doualaLocalMidnightUtcMs(nextMonthYear, nextMonth, 1);
  return {
    startMs,
    endMs,
    label: `${p.year}-${pad2(p.month)}`,
  };
}

export function getDoualaPeriodBounds(nowMs: number): {
  day: PeriodBounds;
  week: PeriodBounds;
  month: PeriodBounds;
} {
  return {
    day: getDoualaDayBounds(nowMs),
    week: getDoualaWeekBounds(nowMs),
    month: getDoualaMonthBounds(nowMs),
  };
}

export function getCurrentSemesterLabel(nowMs: number = Date.now()): string {
  const p = getDoualaDateParts(nowMs);
  // Academic year heuristic: Sep-Aug
  if (p.month >= 9) {
    return `${p.year}-${p.year + 1} · First Semester`;
  }
  if (p.month <= 2) {
    return `${p.year - 1}-${p.year} · First Semester`;
  }
  return `${p.year - 1}-${p.year} · Second Semester`;
}
