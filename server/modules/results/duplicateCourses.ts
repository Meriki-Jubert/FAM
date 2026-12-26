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
