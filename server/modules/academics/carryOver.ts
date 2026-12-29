/**
 * Pure, deterministic Carry-over logic for Part 3.
 * Zero DB, zero network, zero AI.
 */

import {
  courseCodeMatchKey,
  normalizeCourseCode,
  normalizeSemesterName,
  type SemesterName,
} from './academicsEngine.js';

export const CARRY_OVER_WEEKLY_TARGET_MAX = 2;
export const CARRY_OVER_LIGHT_BLOCK_MAX_MINUTES = 35;
export const CARRY_OVER_LIGHT_PRIORITY_SCORE = 4;
export const CARRY_OVER_EXAM_URGENT_DAYS = 14;

export interface CarryOverCandidate {
  courseCode: string;
  courseName: string;
  creditValue: number;
  originAcademicYear: string;
  originSemester: string;
  originSemesterLabel?: string | null;
}

export interface ExistingEnrollmentRef {
  academicYear: string;
  semester: string;
  courseCode: string;
}

export interface CarryOverPlacementPlan {
  courseCode: string;
  courseName: string;
  creditValue: number;
  targetAcademicYear: string;
  targetSemester: SemesterName;
  enrollmentType: 'carry_over';
  originSemesterLabel: string;
}

function parseStartYear(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = /(19|20)\d{2}/.exec(raw.trim());
  if (!m) return null;
  const yr = Number.parseInt(m[0], 10);
  return Number.isFinite(yr) ? yr : null;
}

export function normalizeYearSlash(raw: string | null | undefined): string | null {
  const start = parseStartYear(raw);
  if (start === null) return null;
  return `${start}/${start + 1}`;
}

export function getNextAcademicYear(academicYear: string): string | null {
  const start = parseStartYear(academicYear);
  if (start === null) return null;
  return `${start + 1}/${start + 2}`;
}

export function getOppositeSemester(semester: SemesterName): SemesterName {
  return semester === 'First Semester' ? 'Second Semester' : 'First Semester';
}

/**
 * Plans auto-adding failed courses (from either First or Second Semester) into
 * First Semester of the next academic year labelled "carry_over".
 *
 * Never duplicates: skips any course already enrolled in the target academic year
 * in EITHER First or Second Semester (so moving a carry-over to Second Semester
 * will never re-add it to First Semester), and deduplicates within the batch.
 */
export function planCarryOverAutoAdd(
  failedCandidates: CarryOverCandidate[],
  existingEnrollments: ExistingEnrollmentRef[],
): CarryOverPlacementPlan[] {
  const existingKeysByYear = new Map<string, Set<string>>();
  for (const e of existingEnrollments) {
    const yearKey = normalizeYearSlash(e.academicYear);
    const codeKey = courseCodeMatchKey(e.courseCode);
    if (!yearKey || !codeKey) continue;
    const set = existingKeysByYear.get(yearKey) ?? new Set<string>();
    set.add(codeKey);
    existingKeysByYear.set(yearKey, set);
  }

  const plannedByYearAndCode = new Map<string, CarryOverPlacementPlan>();

  for (const candidate of failedCandidates) {
    const targetYear = getNextAcademicYear(candidate.originAcademicYear);
    const codeKey = courseCodeMatchKey(candidate.courseCode);
    if (!targetYear || !codeKey) continue;

    // Never duplicate if already present in EITHER semester of the target academic year
    const yearExisting = existingKeysByYear.get(targetYear);
    if (yearExisting?.has(codeKey)) continue;

    const normalizedOriginYear = normalizeYearSlash(candidate.originAcademicYear) ?? candidate.originAcademicYear.trim();
    const normalizedOriginSem =
      normalizeSemesterName(candidate.originSemester) ?? candidate.originSemester.trim();
    const originLabel =
      candidate.originSemesterLabel?.trim() ||
      `${normalizedOriginYear} · ${normalizedOriginSem}`;

    const planKey = `${targetYear}::${codeKey}`;
    // If the same course failed in both Sem 1 and Sem 2 of the same year, keep only one entry
    // (latest candidate wins for updated name/credits/origin label).
    plannedByYearAndCode.set(planKey, {
      courseCode: normalizeCourseCode(candidate.courseCode),
      courseName: candidate.courseName.trim() || normalizeCourseCode(candidate.courseCode),
      creditValue: Number.isFinite(candidate.creditValue) && candidate.creditValue >= 0
        ? candidate.creditValue
        : 0,
      targetAcademicYear: targetYear,
      targetSemester: 'First Semester',
      enrollmentType: 'carry_over',
      originSemesterLabel: originLabel,
    });
  }

  return Array.from(plannedByYearAndCode.values()).sort((a, b) => {
    const yc = a.targetAcademicYear.localeCompare(b.targetAcademicYear);
    if (yc !== 0) return yc;
    return a.courseCode.localeCompare(b.courseCode);
  });
}

/**
 * Deterministic pair of weekdays (0=Sun..6=Sat) spaced 3–4 days apart so each
 * non-active carry-over gets 1–2 gentle review sessions per week without piling up.
 */
export function carryOverTargetDays(courseCode: string): [number, number] {
  const key = courseCodeMatchKey(courseCode);
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) % 997;
  }
  const pairs: Array<[number, number]> = [
    [1, 4], // Mon / Thu
    [2, 5], // Tue / Fri
    [3, 6], // Wed / Sat
  ];
  return pairs[hash % pairs.length];
}

export function shouldIncludeCarryOverToday(input: {
  dayOfWeek: number; // 0=Sun..6=Sat
  courseCode: string;
  weeklyCarryOverSessions: number;
  hasUrgentExam: boolean;
  isSpareTimeDay: boolean; // free day, weekend, or holiday with breathing room
}): boolean {
  if (input.hasUrgentExam) return true;
  if (input.weeklyCarryOverSessions >= CARRY_OVER_WEEKLY_TARGET_MAX) return false;
  const targets = carryOverTargetDays(input.courseCode);
  if (targets.includes(input.dayOfWeek)) return true;
  if (input.isSpareTimeDay && input.weeklyCarryOverSessions < CARRY_OVER_WEEKLY_TARGET_MAX) {
    return true;
  }
  return false;
}
