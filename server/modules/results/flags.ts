export type FlagCode =
  | 'CA_EXAM_MISMATCH'
  | 'GPA_MISMATCH'
  | 'MISSING_FIELDS'
  | 'EXAM_ZERO'
  | 'DUPLICATE_COURSE';

export type FlagSeverity = 'warning' | 'error';

export interface ExtractionFlag {
  code: FlagCode;
  severity: FlagSeverity;
  message: string;
  field?: string;
}

export interface GradeFlagInput {
  courseCode: string | null;
  courseName: string | null;
  creditValue: number | null;
  caMark: number | null;
  examMark: number | null;
  finalMark: number | null;
  grade: string | null;
}

export function normalizeGradePointMap(
  raw: Record<string, unknown> | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim().toUpperCase();
    const num = typeof v === 'number' ? v : Number(v);
    if (key && Number.isFinite(num) && num >= 0) {
      out[key] = num;
    }
  }
  return out;
}

export function computeGradeFlags(
  entry: GradeFlagInput,
  options: { expectCaExam?: boolean; expectMark?: boolean } = {},
): ExtractionFlag[] {
  const flags: ExtractionFlag[] = [];
  const missing: string[] = [];

  if (!entry.courseCode || !entry.courseCode.trim()) missing.push('course code');
  if (!entry.courseName || !entry.courseName.trim()) missing.push('course title');
  if (entry.creditValue === null || entry.creditValue === undefined || !Number.isFinite(entry.creditValue)) {
    missing.push('credit value');
  }
  if (options.expectCaExam) {
    if (entry.caMark === null || entry.caMark === undefined || !Number.isFinite(entry.caMark)) {
      missing.push('CA');
    }
    if (entry.examMark === null || entry.examMark === undefined || !Number.isFinite(entry.examMark)) {
      missing.push('exam');
    }
  }
  if (options.expectMark !== false) {
    if (entry.finalMark === null || entry.finalMark === undefined || !Number.isFinite(entry.finalMark)) {
      missing.push('final mark');
    }
  }
  if (!entry.grade || !entry.grade.trim()) missing.push('grade');

  const isPendingExam =
    (entry.examMark === null || entry.examMark === undefined) &&
    (entry.finalMark === null || entry.finalMark === undefined) &&
    (!entry.grade || !entry.grade.trim());

  if (isPendingExam) {
    flags.push({
      code: 'MISSING_FIELDS',
      severity: 'warning',
      message: 'Exam mark and final grade pending.',
    });
    return flags;
  }

  if (missing.length > 0) {
    flags.push({
      code: 'MISSING_FIELDS',
      severity: 'warning',
      message: `Missing: ${missing.join(', ')}.`,
    });
  }

  if (entry.examMark !== null && entry.examMark !== undefined && Number.isFinite(entry.examMark)) {
    if (entry.examMark === 0) {
      flags.push({
        code: 'EXAM_ZERO',
        severity: 'warning',
        field: 'examMark',
        message: 'Exam mark is 0 (check for missed exam or carryover).',
      });
    }
  }

  if (
    entry.caMark !== null &&
    entry.caMark !== undefined &&
    entry.examMark !== null &&
    entry.examMark !== undefined &&
    entry.finalMark !== null &&
    entry.finalMark !== undefined &&
    Number.isFinite(entry.caMark) &&
    Number.isFinite(entry.examMark) &&
    Number.isFinite(entry.finalMark)
  ) {
    const sum = entry.caMark + entry.examMark;
    if (Math.abs(sum - entry.finalMark) > 0.05) {
      const formattedSum = Number.isInteger(sum) ? String(sum) : sum.toFixed(2);
      const formattedFinal = Number.isInteger(entry.finalMark)
        ? String(entry.finalMark)
        : entry.finalMark.toFixed(2);
      flags.push({
        code: 'CA_EXAM_MISMATCH',
        severity: 'error',
        field: 'finalMark',
        message: `CA (${entry.caMark}) + Exam (${entry.examMark}) = ${formattedSum}, which does not match Final (${formattedFinal}).`,
      });
    }
  }

  return flags;
}

export interface GpaRecomputation {
  gpa: number | null;
  creditsUsed: number;
  qualityPoints: number;
  unrecognizedGrades: string[];
}

export function recomputeWeightedGpa(
  rows: Array<{ creditValue: number | null; grade: string | null }>,
  gradePoints: Record<string, number>,
): GpaRecomputation {
  const gpMap = normalizeGradePointMap(gradePoints);
  if (Object.keys(gpMap).length === 0) {
    return { gpa: null, creditsUsed: 0, qualityPoints: 0, unrecognizedGrades: [] };
  }

  let creditsUsed = 0;
  let qualityPoints = 0;
  const unrecognized = new Set<string>();

  for (const row of rows) {
    if (row.creditValue === null || !Number.isFinite(row.creditValue) || row.creditValue <= 0) {
      continue;
    }
    const cleanGrade = row.grade?.trim().toUpperCase() ?? '';
    if (!cleanGrade) continue;
    const pts = gpMap[cleanGrade];
    if (pts === undefined) {
      unrecognized.add(cleanGrade);
      continue;
    }
    creditsUsed += row.creditValue;
    qualityPoints += row.creditValue * pts;
  }

  if (creditsUsed <= 0) {
    return {
      gpa: null,
      creditsUsed: 0,
      qualityPoints: 0,
      unrecognizedGrades: Array.from(unrecognized),
    };
  }

  return {
    gpa: Number((qualityPoints / creditsUsed).toFixed(3)),
    creditsUsed: Number(creditsUsed.toFixed(2)),
    qualityPoints: Number(qualityPoints.toFixed(3)),
    unrecognizedGrades: Array.from(unrecognized),
  };
}

export function computeGpaMismatchFlag(
  printedGpa: number | null,
  printedGpaText: string | null,
  recomputedGpa: number | null,
): ExtractionFlag | null {
  if (printedGpa === null || recomputedGpa === null) return null;
  if (!Number.isFinite(printedGpa) || !Number.isFinite(recomputedGpa)) return null;
  if (Math.abs(recomputedGpa - printedGpa) > 0.02) {
    const printedLabel = printedGpaText?.trim() || printedGpa.toFixed(2);
    return {
      code: 'GPA_MISMATCH',
      severity: 'error',
      field: 'printedGpa',
      message: `Recomputed GPA (${recomputedGpa.toFixed(2)}) does not match printed GPA (${printedLabel}).`,
    };
  }
  return null;
}

export function roundCredit(val: number | null): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  return Number(val.toFixed(2));
}
