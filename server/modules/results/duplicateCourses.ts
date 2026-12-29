export interface DuplicateCourseGroup {
  normalizedCode: string;
  rowNumbers: number[]; // 1-based row positions
}

export function normalizeCourseCode(code: string | null | undefined): string {
  return (code ?? '').trim().toUpperCase();
}

/**
 * Finds all course codes (case-insensitive, trimmed) that appear more than once.
 * Returns 1-based row positions so UI and server messages point straight to the row.
 */
export function findDuplicateCourseRows(
  rows: ReadonlyArray<{ courseCode: string | null | undefined }>,
): {
  groups: DuplicateCourseGroup[];
  rowMessages: Map<number, string>; // 0-based index -> human-readable duplicate message
} {
  const buckets = new Map<string, number[]>();
  rows.forEach((row, idx) => {
    const code = normalizeCourseCode(row.courseCode);
    if (!code) return;
    const list = buckets.get(code) ?? [];
    list.push(idx + 1);
    buckets.set(code, list);
  });

  const groups: DuplicateCourseGroup[] = [];
  const rowMessages = new Map<number, string>();

  for (const [normalizedCode, rowNumbers] of buckets.entries()) {
    if (rowNumbers.length < 2) continue;
    groups.push({ normalizedCode, rowNumbers });
    const firstRow = rowNumbers[0];
    rowNumbers.forEach((rowNum, pos) => {
      const idx = rowNum - 1;
      if (pos === 0) {
        const others = rowNumbers.slice(1).join(', ');
        rowMessages.set(
          idx,
          `Duplicate course code ${normalizedCode} (repeated on row${rowNumbers.length > 2 ? 's' : ''} ${others}).`,
        );
      } else {
        rowMessages.set(
          idx,
          `Duplicate course code ${normalizedCode} (duplicates row ${firstRow}).`,
        );
      }
    });
  }

  return { groups, rowMessages };
}

/**
 * Checks whether a candidate course code collides with an existing row
 * (case-insensitive, trimmed), optionally skipping one row index (for edits).
 */
export function findConflictingCourseRow(
  existingRows: ReadonlyArray<{ id?: string; courseCode: string | null | undefined }>,
  candidateCode: string | null | undefined,
  excludeId?: string,
): { rowNumber: number; normalizedCode: string } | null {
  const target = normalizeCourseCode(candidateCode);
  if (!target) return null;
  for (let i = 0; i < existingRows.length; i += 1) {
    const row = existingRows[i];
    if (excludeId && row.id === excludeId) continue;
    if (normalizeCourseCode(row.courseCode) === target) {
      return { rowNumber: i + 1, normalizedCode: target };
    }
  }
  return null;
}

export function formatDuplicateVerifyError(groups: ReadonlyArray<DuplicateCourseGroup>): string {
  if (groups.length === 0) return '';
  const summary = groups
    .map((g) => `${g.normalizedCode} (rows ${g.rowNumbers.join(', ')})`)
    .join('; ');
  return `Cannot verify result with duplicate course codes: ${summary}. Remove or edit the duplicate row first.`;
}

/**
 * Punctuation/space-insensitive key so "CSC 201" matches "CSC201" when merging PDF imports
 * onto courses synced from Academics.
 */
export function courseCodeMatchKey(code: string | null | undefined): string {
  return (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export interface ExistingGradeForMerge {
  id: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
}

export interface IncomingGradeForMerge {
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark?: number | null;
  examMark?: number | null;
  mark: number | null;
  grade: string;
}

export type PlannedGradeMergeOp =
  | {
      kind: 'update';
      existingId: string;
      values: {
        courseCode: string;
        courseName: string;
        creditValue: number;
        caMark: number | null;
        examMark: number | null;
        mark: number | null;
        grade: string;
      };
    }
  | {
      kind: 'insert';
      values: {
        courseCode: string;
        courseName: string;
        creditValue: number;
        caMark: number | null;
        examMark: number | null;
        mark: number | null;
        grade: string;
      };
    };

/**
 * Matches incoming PDF rows against existing semester courses by normalized code.
 * - Duplicates inside the incoming batch itself are rejected.
 * - Matches against an existing course produce an 'update' op that overwrites CA/exam/final/grade
 *   (preserving an existing CA/exam/final value only when the incoming PDF row leaves it null).
 * - Unmatched rows produce an 'insert' op.
 */
export function planExtractedGradeUpserts(
  existing: ReadonlyArray<ExistingGradeForMerge>,
  incoming: ReadonlyArray<IncomingGradeForMerge>,
): { ok: true; ops: PlannedGradeMergeOp[] } | { ok: false; error: string } {
  const seenBatch = new Map<string, number>();
  for (let i = 0; i < incoming.length; i += 1) {
    const key = courseCodeMatchKey(incoming[i].courseCode);
    if (!key) {
      return { ok: false, error: `Incoming row ${i + 1} is missing a course code.` };
    }
    const prev = seenBatch.get(key);
    if (prev !== undefined) {
      return {
        ok: false,
        error: `Duplicate course code ${normalizeCourseCode(incoming[i].courseCode)} in import batch (rows ${prev + 1} and ${i + 1}).`,
      };
    }
    seenBatch.set(key, i);
  }

  const existingByKey = new Map<string, ExistingGradeForMerge>();
  for (const row of existing) {
    const key = courseCodeMatchKey(row.courseCode);
    if (key && !existingByKey.has(key)) {
      existingByKey.set(key, row);
    }
  }

  const ops: PlannedGradeMergeOp[] = incoming.map((item) => {
    const key = courseCodeMatchKey(item.courseCode);
    const matched = existingByKey.get(key);
    const normalizedCode = normalizeCourseCode(item.courseCode);
    if (matched) {
      return {
        kind: 'update',
        existingId: matched.id,
        values: {
          courseCode: matched.courseCode || normalizedCode,
          courseName: item.courseName.trim() || matched.courseName,
          creditValue: item.creditValue >= 0 ? item.creditValue : matched.creditValue,
          caMark: item.caMark !== undefined && item.caMark !== null ? item.caMark : matched.caMark,
          examMark:
            item.examMark !== undefined && item.examMark !== null ? item.examMark : matched.examMark,
          mark: item.mark !== undefined && item.mark !== null ? item.mark : matched.mark,
          grade: item.grade.trim() || matched.grade,
        },
      };
    }
    return {
      kind: 'insert',
      values: {
        courseCode: normalizedCode,
        courseName: item.courseName.trim(),
        creditValue: item.creditValue,
        caMark: item.caMark ?? null,
        examMark: item.examMark ?? null,
        mark: item.mark,
        grade: item.grade.trim(),
      },
    };
  });

  return { ok: true, ops };
}

/**
 * Ensures enrolled_courses.ca_max_mark is always at least as large as a synced CA mark
 * (e.g., bumps default 30 up to 40 when a school scores CA out of 40).
 */
export function resolveCaMaxMarkForSync(existingMax: number, incomingCaMark: number): number {
  const baseMax = Number.isFinite(existingMax) && existingMax > 0 ? existingMax : 30;
  if (incomingCaMark <= baseMax) return baseMax;
  if (incomingCaMark <= 40) return 40;
  return 100;
}

export interface EnrolledCourseCaCandidate {
  id: string;
  courseCode: string;
  caMark: number | null;
  caMaxMark: number;
}

export interface ResultCaSyncInput {
  courseCode: string;
  caMark: number | null;
}

export interface PlannedCaSyncUpdate {
  enrolledCourseId: string;
  previousCaMark: number | null;
  newCaMark: number;
  newCaMaxMark: number;
}

/**
 * Plans inverse CA updates from Result grades back into Academics enrolled_courses.
 * Matches courses by punctuation/space/case-insensitive courseCodeMatchKey.
 * - forceOverwrite=false: fills only empty enrolled_courses.ca_mark slots (safe for backfill on read).
 * - forceOverwrite=true: overwrites differing CA marks (used on explicit Result PDF import / grade edits).
 */
export function planResultCaToEnrolledUpdates(
  enrolledCourses: ReadonlyArray<EnrolledCourseCaCandidate>,
  resultRows: ReadonlyArray<ResultCaSyncInput>,
  options: { forceOverwrite: boolean },
): PlannedCaSyncUpdate[] {
  const resultCaByKey = new Map<string, number>();
  for (const r of resultRows) {
    if (r.caMark === null || r.caMark === undefined || !Number.isFinite(r.caMark) || r.caMark < 0) {
      continue;
    }
    const key = courseCodeMatchKey(r.courseCode);
    if (key) {
      resultCaByKey.set(key, r.caMark);
    }
  }

  const updates: PlannedCaSyncUpdate[] = [];
  for (const ec of enrolledCourses) {
    const key = courseCodeMatchKey(ec.courseCode);
    const incomingCa = resultCaByKey.get(key);
    if (incomingCa === undefined) continue;
    if (!options.forceOverwrite && ec.caMark !== null) continue;
    if (ec.caMark !== null && Math.abs(ec.caMark - incomingCa) <= 0.001) continue;
    updates.push({
      enrolledCourseId: ec.id,
      previousCaMark: ec.caMark,
      newCaMark: incomingCa,
      newCaMaxMark: resolveCaMaxMarkForSync(ec.caMaxMark, incomingCa),
    });
  }
  return updates;
}

/**
 * A result is "Awaiting results" when it has not been deleted, is unverified,
 * has no PDF attached, has no recorded exam/final/grade marks on any course row,
 * and has no printed GPA recorded yet.
 */
export function isResultAwaitingResults(input: {
  deletedAt: string | null;
  status: 'unverified' | 'verified';
  hasDocument: boolean;
  hasRecordedMarks: boolean;
  printedGpa: number | null;
}): boolean {
  if (input.deletedAt !== null) return false;
  if (input.status !== 'unverified') return false;
  if (input.hasDocument) return false;
  if (input.hasRecordedMarks) return false;
  if (input.printedGpa !== null) return false;
  return true;
}

