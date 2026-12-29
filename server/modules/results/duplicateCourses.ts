export interface DuplicateCourseGroup {
  normalizedCode: string;
  rowNumbers: number[]; // 1-based row positions
}

export interface MissingRowsWarning {
  detected: boolean;
  reason: string;
  extractedRowCount: number;
  savedRowCount: number;
  missingDuplicateCodes: string[];
  printedAttemptedCredits: number | null;
  savedAttemptedCredits: number;
}

export function normalizeCourseCode(code: string | null | undefined): string {
  return (code ?? '').trim().toUpperCase();
}

function formatRepeatPhrase(count: number): string {
  if (count === 2) return 'listed twice on your slip';
  return `listed ${count} times on your slip`;
}

/**
 * Finds all course codes (case/space/punctuation-insensitive) that appear more than once.
 * Returns 1-based row positions so UI and server messages point straight to the row.
 */
export function findDuplicateCourseRows(
  rows: ReadonlyArray<{ courseCode: string | null | undefined }>,
): {
  groups: DuplicateCourseGroup[];
  rowMessages: Map<number, string>; // 0-based index -> human-readable warning message
} {
  const buckets = new Map<string, { displayCode: string; rowNumbers: number[] }>();
  rows.forEach((row, idx) => {
    const key = courseCodeMatchKey(row.courseCode);
    const display = normalizeCourseCode(row.courseCode);
    if (!key || !display) return;
    const existing = buckets.get(key);
    if (existing) {
      existing.rowNumbers.push(idx + 1);
    } else {
      buckets.set(key, { displayCode: display, rowNumbers: [idx + 1] });
    }
  });

  const groups: DuplicateCourseGroup[] = [];
  const rowMessages = new Map<number, string>();

  for (const { displayCode, rowNumbers } of buckets.values()) {
    if (rowNumbers.length < 2) continue;
    groups.push({ normalizedCode: displayCode, rowNumbers });
    const phrase = formatRepeatPhrase(rowNumbers.length);
    const rowsLabel = `rows ${rowNumbers.join(', ')}`;
    rowNumbers.forEach((rowNum) => {
      rowMessages.set(
        rowNum - 1,
        `${displayCode} is ${phrase} (${rowsLabel}). Confirm to keep every printed row.`,
      );
    });
  }

  return { groups, rowMessages };
}

/**
 * Checks whether a candidate course code collides with an existing row
 * (case/space/punctuation-insensitive), optionally skipping one row id (for edits).
 */
export function findConflictingCourseRow(
  existingRows: ReadonlyArray<{ id?: string; courseCode: string | null | undefined }>,
  candidateCode: string | null | undefined,
  excludeId?: string,
): { rowNumber: number; normalizedCode: string } | null {
  const targetKey = courseCodeMatchKey(candidateCode);
  const targetDisplay = normalizeCourseCode(candidateCode);
  if (!targetKey || !targetDisplay) return null;
  for (let i = 0; i < existingRows.length; i += 1) {
    const row = existingRows[i];
    if (excludeId && row.id === excludeId) continue;
    if (courseCodeMatchKey(row.courseCode) === targetKey) {
      return { rowNumber: i + 1, normalizedCode: targetDisplay };
    }
  }
  return null;
}

export function formatDuplicateVerifyError(groups: ReadonlyArray<DuplicateCourseGroup>): string {
  if (groups.length === 0) return '';
  const summary = groups
    .map((g) => `${g.normalizedCode} (${formatRepeatPhrase(g.rowNumbers.length)}, rows ${g.rowNumbers.join(', ')})`)
    .join('; ');
  return `Repeated course code(s) found: ${summary}. Confirm that all repeated rows match your official slip before verifying.`;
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
 * Matches incoming PDF rows against existing semester courses by normalized code 1-to-1.
 * - Never merges or overwrites one printed incoming row with another.
 * - If the incoming batch contains repeated course codes and confirmDuplicates is not true,
 *   returns DUPLICATE_CONFIRMATION_REQUIRED with the duplicate groups so the UI asks the student to confirm.
 * - When confirmDuplicates is true, every printed row is preserved (1st row can fill/update an
 *   existing matching row, remaining printed rows are inserted as separate rows).
 */
export function planExtractedGradeUpserts(
  existing: ReadonlyArray<ExistingGradeForMerge>,
  incoming: ReadonlyArray<IncomingGradeForMerge>,
  options?: { confirmDuplicates?: boolean },
):
  | { ok: true; ops: PlannedGradeMergeOp[]; duplicateGroups: DuplicateCourseGroup[] }
  | {
      ok: false;
      code: 'MISSING_CODE' | 'DUPLICATE_CONFIRMATION_REQUIRED';
      error: string;
      duplicateGroups?: DuplicateCourseGroup[];
    } {
  for (let i = 0; i < incoming.length; i += 1) {
    const key = courseCodeMatchKey(incoming[i].courseCode);
    if (!key) {
      return {
        ok: false,
        code: 'MISSING_CODE',
        error: `Incoming row ${i + 1} is missing a course code.`,
      };
    }
  }

  const dupInfo = findDuplicateCourseRows(incoming);
  if (dupInfo.groups.length > 0 && !options?.confirmDuplicates) {
    const detail = dupInfo.groups
      .map(
        (g) =>
          `${g.normalizedCode} is ${formatRepeatPhrase(g.rowNumbers.length)} (rows ${g.rowNumbers.join(', ')})`,
      )
      .join('; ');
    return {
      ok: false,
      code: 'DUPLICATE_CONFIRMATION_REQUIRED',
      duplicateGroups: dupInfo.groups,
      error: `${detail}. Confirm that you want to keep every printed row as shown on your slip.`,
    };
  }

  // Keep existing rows in an ordered queue per code so each incoming row matches at most ONE existing row.
  const existingQueues = new Map<string, ExistingGradeForMerge[]>();
  for (const row of existing) {
    const key = courseCodeMatchKey(row.courseCode);
    if (!key) continue;
    const list = existingQueues.get(key) ?? [];
    list.push(row);
    existingQueues.set(key, list);
  }

  const ops: PlannedGradeMergeOp[] = incoming.map((item) => {
    const key = courseCodeMatchKey(item.courseCode);
    const queue = existingQueues.get(key);
    const matched = queue && queue.length > 0 ? queue.shift() : undefined;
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

  return { ok: true, ops, duplicateGroups: dupInfo.groups };
}

/**
 * Flags existing results that appear to have lost one or more rows compared to
 * the last extracted PDF summary or printed attempted credits.
 */
export function detectPossibleMissingRows(input: {
  extractedRows: ReadonlyArray<{ courseCode: string | null | undefined }> | null | undefined;
  savedCourseCodes: ReadonlyArray<string | null | undefined>;
  printedAttemptedCredits: number | null;
  savedAttemptedCredits: number;
}): MissingRowsWarning | null {
  const savedRowCount = input.savedCourseCodes.length;
  const extractedRows = Array.isArray(input.extractedRows) ? input.extractedRows : [];
  const extractedRowCount = extractedRows.length;
  const printedAttempted =
    input.printedAttemptedCredits !== null && Number.isFinite(input.printedAttemptedCredits)
      ? Number(input.printedAttemptedCredits)
      : null;
  const savedAttempted = Number.isFinite(input.savedAttemptedCredits)
    ? Number(input.savedAttemptedCredits.toFixed(2))
    : 0;

  if (savedRowCount === 0) return null;

  const extractedCounts = new Map<string, { display: string; count: number }>();
  for (const r of extractedRows) {
    const key = courseCodeMatchKey(r.courseCode);
    const display = normalizeCourseCode(r.courseCode);
    if (!key || !display) continue;
    const prev = extractedCounts.get(key);
    if (prev) prev.count += 1;
    else extractedCounts.set(key, { display, count: 1 });
  }

  const savedCounts = new Map<string, number>();
  for (const code of input.savedCourseCodes) {
    const key = courseCodeMatchKey(code);
    if (!key) continue;
    savedCounts.set(key, (savedCounts.get(key) ?? 0) + 1);
  }

  const missingDuplicateCodes: string[] = [];
  for (const [key, ext] of extractedCounts.entries()) {
    if (ext.count >= 2 && (savedCounts.get(key) ?? 0) < ext.count) {
      missingDuplicateCodes.push(ext.display);
    }
  }

  const reasons: string[] = [];
  if (missingDuplicateCodes.length > 0) {
    reasons.push(
      `Repeated course code${missingDuplicateCodes.length === 1 ? '' : 's'} on your PDF (${missingDuplicateCodes.join(', ')}) appear fewer times in saved rows.`,
    );
  } else if (extractedRowCount > savedRowCount) {
    reasons.push(
      `PDF extraction found ${extractedRowCount} rows, but only ${savedRowCount} rows are saved.`,
    );
  }

  if (printedAttempted !== null && printedAttempted > 0 && printedAttempted - savedAttempted > 0.01) {
    reasons.push(
      `Printed attempted credits (${printedAttempted}) exceed saved row credits (${savedAttempted}).`,
    );
  }

  if (reasons.length === 0) return null;

  return {
    detected: true,
    reason: reasons.join(' '),
    extractedRowCount,
    savedRowCount,
    missingDuplicateCodes,
    printedAttemptedCredits: printedAttempted,
    savedAttemptedCredits: savedAttempted,
  };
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

