import { courseCodeMatchKey } from './duplicateCourses.js';

export interface PreviousFailedAttemptRef {
  resultId: string;
  academicYear: string;
  semester: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  earnsCredit: boolean;
}

export interface ResitCandidateRow {
  courseCode: string | null | undefined;
  courseName?: string | null;
}

export interface ResitRowMatch {
  rowIndex: number;
  courseCode: string;
  matched: boolean;
  previousAttempt: PreviousFailedAttemptRef | null;
  reason: string;
}

export interface ResitMatchPlan {
  matches: ResitRowMatch[];
  unmatchedRows: ResitRowMatch[];
  unmatchedCodes: string[];
}

/**
 * Matches course rows on a resit result slip against the student's earlier failed
 * verified attempts (where earnsCredit === false) using punctuation-insensitive
 * course code keys. When multiple earlier failed attempts exist for the same code,
 * picks the most recent failed attempt passed in chronological order (last wins).
 */
export function matchResitRowsToFailedAttempts(
  rows: ResitCandidateRow[],
  failedAttempts: PreviousFailedAttemptRef[],
): ResitMatchPlan {
  const latestFailedByKey = new Map<string, PreviousFailedAttemptRef>();
  for (const attempt of failedAttempts) {
    if (attempt.earnsCredit) continue;
    const key = courseCodeMatchKey(attempt.courseCode);
    if (!key) continue;
    latestFailedByKey.set(key, attempt);
  }

  const matches: ResitRowMatch[] = [];
  const unmatchedRows: ResitRowMatch[] = [];
  const unmatchedCodeSet = new Set<string>();

  rows.forEach((row, rowIndex) => {
    const displayCode = (row.courseCode ?? '').trim().toUpperCase();
    const key = courseCodeMatchKey(displayCode);
    const prev = key ? latestFailedByKey.get(key) ?? null : null;

    if (prev) {
      matches.push({
        rowIndex,
        courseCode: displayCode,
        matched: true,
        previousAttempt: prev,
        reason: `Matches earlier failed attempt from ${prev.academicYear} · ${prev.semester} (${prev.grade}).`,
      });
    } else {
      const entry: ResitRowMatch = {
        rowIndex,
        courseCode: displayCode || `ROW-${rowIndex + 1}`,
        matched: false,
        previousAttempt: null,
        reason: displayCode
          ? `No earlier failed attempt found for ${displayCode}. Confirm to keep it on this resit slip or fix the course code.`
          : 'Course code is missing, so it could not be matched to an earlier failed attempt.',
      };
      matches.push(entry);
      unmatchedRows.push(entry);
      if (displayCode) unmatchedCodeSet.add(displayCode);
    }
  });

  return {
    matches,
    unmatchedRows,
    unmatchedCodes: Array.from(unmatchedCodeSet),
  };
}

export function formatUnmatchedResitError(unmatchedRows: ResitRowMatch[]): string {
  const codes = Array.from(new Set(unmatchedRows.map((r) => r.courseCode)));
  const label = codes.join(', ');
  if (codes.length === 1) {
    return `${label} does not match any earlier failed attempt. Confirm to keep it on this resit slip, or check the course code first.`;
  }
  return `${label} do not match any earlier failed attempts. Confirm to keep them on this resit slip, or check the course codes first.`;
}
