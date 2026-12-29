import crypto from 'node:crypto';
import type pg from 'pg';
import type { PublicUser } from '../../types.js';
import {
  courseCodeMatchKey,
  detectPossibleMissingRows,
  findConflictingCourseRow,
  findDuplicateCourseRows,
  formatDuplicateVerifyError,
  isResultAwaitingResults,
  planExtractedGradeUpserts,
  planResultCaToEnrolledUpdates,
  type DuplicateCourseGroup,
  type IncomingGradeForMerge,
  type MissingRowsWarning,
  type ResultCaSyncInput,
} from './duplicateCourses.js';
import {
  computeGpaMismatchFlag,
  computeGradeFlags,
  normalizeGradePointMap,
  recomputeWeightedGpa,
  type ExtractionFlag,
} from './flags.js';
import {
  formatUnmatchedResitError,
  matchResitRowsToFailedAttempts,
  type PreviousFailedAttemptRef,
  type ResitRowMatch,
} from './resitMatching.js';
import {
  doesGradeEarnCredit,
  normalizeEarnsCreditMap,
  resolveGradePoint,
  type GpaScaleConfig,
} from '../gpa/gpaEngine.js';
import type { GradingScaleType } from './gradingScales.service.js';
import type { ExtractionSource, PdfExtractionResult } from './pdfExtractor.js';
import {
  canonicalSemesterName,
  normalizeAcademicYearKey,
} from '../wrapped/wrappedEngine.js';

export type ResultStatus = 'unverified' | 'verified';
export type ResultKind = 'regular' | 'resit';
export type StoredExtractionStatus = 'none' | 'extracted' | 'scanned' | 'failed';

export interface ResultDocumentRecord {
  id: string;
  resultId: string;
  studentId: string;
  uploadedBy: string | null;
  uploadedByUsername: string | null;
  originalFilename: string;
  storedFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Hash: string;
  versionNumber: number;
  isActive: boolean;
  replacedAt: string | null;
  deletedAt: string | null;
  uploadedAt: string;
}

export interface ResultGradeRecord {
  id: string;
  resultId: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  flags: ExtractionFlag[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface AcademicResultSummary {
  id: string;
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  institution: string;
  academicYear: string;
  semester: string;
  resultKind: ResultKind;
  status: ResultStatus;
  verifiedAt: string | null;
  verifiedByUsername: string | null;
  deletedAt: string | null;
  gradingScaleId: string | null;
  gradingScaleName: string | null;
  gradingScaleType: GradingScaleType | null;
  gradingScaleMaxScore: number | null;
  gradingScaleLetterGrades: string[];
  gradingScaleGradePoints: Record<string, number>;
  attemptedCredits: number | null;
  creditsEarned: number | null;
  printedGpa: number | null;
  printedGpaText: string | null;
  recomputedGpa: number | null;
  gpaMismatchFlag: ExtractionFlag | null;
  extractionStatus: StoredExtractionStatus;
  extractionSource: ExtractionSource | null;
  extractionSummary: PdfExtractionResult | null;
  gradeCount: number;
  awaitingResults: boolean;
  missingRowsWarning: MissingRowsWarning | null;
  currentDocument: {
    id: string;
    originalFilename: string;
    fileSizeBytes: number;
    sha256Hash: string;
    versionNumber: number;
    uploadedAt: string;
    uploadedByUsername: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface AcademicResultDetail extends AcademicResultSummary {
  grades: ResultGradeRecord[];
  documents: ResultDocumentRecord[];
  flags: ExtractionFlag[];
  duplicateGroups: DuplicateCourseGroup[];
  resitMatches: ResitRowMatch[];
  extractedResitMatches: ResitRowMatch[];
  unmatchedResitCodes: string[];
}

export async function findDuplicateActiveDocument(
  pool: pg.Pool,
  studentId: string,
  sha256Hash: string,
  excludeResultId?: string,
): Promise<{
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  originalFilename: string;
} | null> {
  const values: unknown[] = [studentId, sha256Hash];
  let excludeSql = '';
  if (excludeResultId) {
    values.push(excludeResultId);
    excludeSql = `AND d.result_id <> $3`;
  }
  const res = await pool.query<{
    result_id: string;
    institution: string;
    academic_year: string;
    semester: string;
    original_filename: string;
  }>(
    `SELECT d.result_id, r.institution, r.academic_year, r.semester, d.original_filename
     FROM result_documents d
     INNER JOIN academic_results r ON r.id = d.result_id
     WHERE d.student_id = $1
       AND d.sha256_hash = $2
       AND d.is_active = TRUE
       AND d.deleted_at IS NULL
       AND r.deleted_at IS NULL
       ${excludeSql}
     LIMIT 1`,
    values,
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    resultId: row.result_id,
    institution: row.institution,
    academicYear: row.academic_year,
    semester: row.semester,
    originalFilename: row.original_filename,
  };
}

export async function createResultWithDocument(
  pool: pg.Pool,
  input: {
    studentId: string;
    uploadedBy: string;
    institution: string;
    academicYear: string;
    semester: string;
    resultKind?: ResultKind;
    gradingScaleId: string | null;
    originalFilename: string;
    storedFilename: string;
    fileSizeBytes: number;
    sha256Hash: string;
  },
): Promise<{ resultId: string; documentId: string }> {
  const resultId = crypto.randomUUID();
  const documentId = crypto.randomUUID();
  const resultKind: ResultKind = input.resultKind === 'resit' ? 'resit' : 'regular';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO academic_results
         (id, student_id, institution, academic_year, semester, grading_scale_id, result_kind, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'unverified')`,
      [
        resultId,
        input.studentId,
        input.institution.trim(),
        input.academicYear.trim(),
        input.semester.trim(),
        input.gradingScaleId,
        resultKind,
      ],
    );
    await client.query(
      `INSERT INTO result_documents
         (id, result_id, student_id, uploaded_by, original_filename, stored_filename,
          mime_type, file_size_bytes, sha256_hash, version_number, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $7, $8, 1, TRUE)`,
      [
        documentId,
        resultId,
        input.studentId,
        input.uploadedBy,
        input.originalFilename,
        input.storedFilename,
        input.fileSizeBytes,
        input.sha256Hash,
      ],
    );
    await client.query(
      'UPDATE academic_results SET current_document_id = $2 WHERE id = $1',
      [resultId, documentId],
    );
    await client.query('COMMIT');
    return { resultId, documentId };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function replaceResultDocument(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    uploadedBy: string;
    originalFilename: string;
    storedFilename: string;
    fileSizeBytes: number;
    sha256Hash: string;
  },
): Promise<{
  newDocumentId: string;
  versionNumber: number;
  previousDocument: { id: string; originalFilename: string; sha256Hash: string; versionNumber: number } | null;
  wasVerified: boolean;
}> {
  const newDocumentId = crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const resRow = await client.query<{ status: ResultStatus; current_document_id: string | null }>(
      'SELECT status, current_document_id FROM academic_results WHERE id = $1 FOR UPDATE',
      [input.resultId],
    );
    if (!resRow.rows[0]) {
      throw new Error('RESULT_NOT_FOUND');
    }
    const wasVerified = resRow.rows[0].status === 'verified';

    const prevDocRes = await client.query<{
      id: string;
      original_filename: string;
      sha256_hash: string;
      version_number: number;
    }>(
      `SELECT id, original_filename, sha256_hash, version_number
       FROM result_documents
       WHERE result_id = $1 AND is_active = TRUE
       ORDER BY version_number DESC
       LIMIT 1`,
      [input.resultId],
    );
    const prevDoc = prevDocRes.rows[0] ?? null;

    const maxVerRes = await client.query<{ max_ver: number }>(
      'SELECT COALESCE(MAX(version_number), 0)::int AS max_ver FROM result_documents WHERE result_id = $1',
      [input.resultId],
    );
    const versionNumber = (maxVerRes.rows[0]?.max_ver ?? 0) + 1;

    // Keep replaced PDF row & file intact; mark archived (is_active = FALSE).
    await client.query(
      `UPDATE result_documents
       SET is_active = FALSE, replaced_at = NOW()
       WHERE result_id = $1 AND is_active = TRUE`,
      [input.resultId],
    );

    await client.query(
      `INSERT INTO result_documents
         (id, result_id, student_id, uploaded_by, original_filename, stored_filename,
          mime_type, file_size_bytes, sha256_hash, version_number, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $7, $8, $9, TRUE)`,
      [
        newDocumentId,
        input.resultId,
        input.studentId,
        input.uploadedBy,
        input.originalFilename,
        input.storedFilename,
        input.fileSizeBytes,
        input.sha256Hash,
        versionNumber,
      ],
    );

    // Replacing PDF on a verified result returns it to unverified until re-verified.
    await client.query(
      `UPDATE academic_results
       SET current_document_id = $2,
           status = 'unverified',
           verified_at = NULL,
           verified_by = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [input.resultId, newDocumentId],
    );

    await client.query('COMMIT');
    return {
      newDocumentId,
      versionNumber,
      previousDocument: prevDoc
        ? {
            id: prevDoc.id,
            originalFilename: prevDoc.original_filename,
            sha256Hash: prevDoc.sha256_hash,
            versionNumber: prevDoc.version_number,
          }
        : null,
      wasVerified,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function softDeleteResult(
  pool: pg.Pool,
  resultId: string,
  deletedBy: string,
): Promise<{
  id: string;
  studentId: string;
  institution: string;
  academicYear: string;
  semester: string;
  status: ResultStatus;
  documentCount: number;
} | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<{
      id: string;
      student_id: string;
      institution: string;
      academic_year: string;
      semester: string;
      status: ResultStatus;
    }>(
      `UPDATE academic_results
       SET deleted_at = NOW(), deleted_by = $2, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, student_id, institution, academic_year, semester, status`,
      [resultId, deletedBy],
    );
    const row = res.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return null;
    }

    // Mark documents soft-deleted in DB while keeping files on disk permanently.
    const docRes = await client.query(
      `UPDATE result_documents
       SET is_active = FALSE, deleted_at = NOW()
       WHERE result_id = $1 AND deleted_at IS NULL`,
      [resultId],
    );

    await client.query('COMMIT');
    return {
      id: row.id,
      studentId: row.student_id,
      institution: row.institution,
      academicYear: row.academic_year,
      semester: row.semester,
      status: row.status,
      documentCount: docRes.rowCount ?? 0,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

interface ResultSummaryRow {
  id: string;
  student_id: string;
  student_username: string;
  student_display_name: string;
  institution: string;
  academic_year: string;
  semester: string;
  result_kind: ResultKind | null;
  status: ResultStatus;
  verified_at: Date | null;
  verified_by_username: string | null;
  deleted_at: Date | null;
  grading_scale_id: string | null;
  grading_scale_name: string | null;
  grading_scale_type: GradingScaleType | null;
  grading_scale_max_score: string | null;
  grading_scale_letter_grades: string[] | null;
  grading_scale_grade_points: Record<string, unknown> | null;
  attempted_credits: string | null;
  credits_earned: string | null;
  printed_gpa: string | null;
  printed_gpa_text: string | null;
  extraction_status: StoredExtractionStatus | null;
  extraction_source: ExtractionSource | null;
  extraction_summary: PdfExtractionResult | null;
  grade_count: string;
  saved_credits_sum: string;
  saved_course_codes: string[] | null;
  has_recorded_marks: boolean;
  doc_id: string | null;
  doc_original_filename: string | null;
  doc_file_size_bytes: string | null;
  doc_sha256_hash: string | null;
  doc_version_number: number | null;
  doc_uploaded_at: Date | null;
  doc_uploaded_by_username: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapSummary(row: ResultSummaryRow): AcademicResultSummary {
  const printedGpa = row.printed_gpa !== null ? Number(row.printed_gpa) : null;
  const attemptedCredits = row.attempted_credits !== null ? Number(row.attempted_credits) : null;
  const savedCourseCodes = Array.isArray(row.saved_course_codes) ? row.saved_course_codes : [];
  const savedAttemptedCredits = Number(row.saved_credits_sum ?? '0') || 0;
  return {
    id: row.id,
    studentId: row.student_id,
    studentUsername: row.student_username,
    studentDisplayName: row.student_display_name,
    institution: row.institution,
    academicYear: row.academic_year,
    semester: row.semester,
    resultKind: row.result_kind === 'resit' ? 'resit' : 'regular',
    status: row.status,
    verifiedAt: row.verified_at ? row.verified_at.toISOString() : null,
    verifiedByUsername: row.verified_by_username,
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null,
    gradingScaleId: row.grading_scale_id,
    gradingScaleName: row.grading_scale_name,
    gradingScaleType: row.grading_scale_type,
    gradingScaleMaxScore: row.grading_scale_max_score !== null ? Number(row.grading_scale_max_score) : null,
    gradingScaleLetterGrades: Array.isArray(row.grading_scale_letter_grades)
      ? row.grading_scale_letter_grades
      : [],
    gradingScaleGradePoints: normalizeGradePointMap(row.grading_scale_grade_points),
    attemptedCredits,
    creditsEarned: row.credits_earned !== null ? Number(row.credits_earned) : null,
    printedGpa,
    printedGpaText: row.printed_gpa_text ?? (printedGpa !== null ? printedGpa.toFixed(2) : null),
    recomputedGpa: row.extraction_summary?.recomputedGpa ?? null,
    gpaMismatchFlag: null,
    extractionStatus: row.extraction_status ?? 'none',
    extractionSource: row.extraction_source ?? null,
    extractionSummary: row.extraction_summary ?? null,
    gradeCount: Number.parseInt(row.grade_count, 10) || 0,
    awaitingResults: isResultAwaitingResults({
      deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null,
      status: row.status,
      hasDocument: row.doc_id !== null,
      hasRecordedMarks: Boolean(row.has_recorded_marks),
      printedGpa,
    }),
    missingRowsWarning: detectPossibleMissingRows({
      extractedRows: row.extraction_summary?.rows,
      savedCourseCodes,
      printedAttemptedCredits: attemptedCredits,
      savedAttemptedCredits,
    }),
    currentDocument: row.doc_id
      ? {
          id: row.doc_id,
          originalFilename: row.doc_original_filename ?? 'result.pdf',
          fileSizeBytes: Number(row.doc_file_size_bytes ?? '0'),
          sha256Hash: row.doc_sha256_hash ?? '',
          versionNumber: row.doc_version_number ?? 1,
          uploadedAt: row.doc_uploaded_at ? row.doc_uploaded_at.toISOString() : row.created_at.toISOString(),
          uploadedByUsername: row.doc_uploaded_by_username,
        }
      : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const SUMMARY_SELECT = `
  SELECT
    r.id,
    r.student_id,
    s.username AS student_username,
    s.display_name AS student_display_name,
    r.institution,
    r.academic_year,
    r.semester,
    r.result_kind,
    r.status,
    r.verified_at,
    vb.username AS verified_by_username,
    r.deleted_at,
    COALESCE(assigned_g.id, snap_g.id) AS grading_scale_id,
    COALESCE(assigned_g.name, snap_g.name) AS grading_scale_name,
    COALESCE(assigned_g.scale_type, snap_g.scale_type) AS grading_scale_type,
    COALESCE(assigned_g.max_score, snap_g.max_score) AS grading_scale_max_score,
    COALESCE(assigned_g.letter_grades, snap_g.letter_grades) AS grading_scale_letter_grades,
    COALESCE(assigned_g.grade_points, snap_g.grade_points) AS grading_scale_grade_points,
    r.attempted_credits,
    r.credits_earned,
    r.printed_gpa,
    r.printed_gpa_text,
    r.extraction_status,
    r.extraction_source,
    r.extraction_summary,
    (SELECT COUNT(*)::text FROM result_grades rg WHERE rg.result_id = r.id) AS grade_count,
    COALESCE((SELECT SUM(rg.credit_value)::text FROM result_grades rg WHERE rg.result_id = r.id), '0') AS saved_credits_sum,
    COALESCE((SELECT ARRAY_AGG(rg.course_code ORDER BY rg.sort_order ASC, rg.created_at ASC) FROM result_grades rg WHERE rg.result_id = r.id), ARRAY[]::text[]) AS saved_course_codes,
    EXISTS (
      SELECT 1 FROM result_grades rg
      WHERE rg.result_id = r.id
        AND (rg.exam_mark IS NOT NULL OR rg.mark IS NOT NULL OR BTRIM(rg.grade) <> '')
    ) AS has_recorded_marks,
    d.id AS doc_id,
    d.original_filename AS doc_original_filename,
    d.file_size_bytes::text AS doc_file_size_bytes,
    d.sha256_hash AS doc_sha256_hash,
    d.version_number AS doc_version_number,
    d.uploaded_at AS doc_uploaded_at,
    up.username AS doc_uploaded_by_username,
    r.created_at,
    r.updated_at
  FROM academic_results r
  INNER JOIN users s ON s.id = r.student_id
  LEFT JOIN users vb ON vb.id = r.verified_by
  LEFT JOIN student_grading_scales sgs ON sgs.student_id = r.student_id
  LEFT JOIN grading_scales assigned_g ON assigned_g.id = sgs.grading_scale_id
  LEFT JOIN grading_scales snap_g ON snap_g.id = r.grading_scale_id
  LEFT JOIN result_documents d ON d.id = r.current_document_id
  LEFT JOIN users up ON up.id = d.uploaded_by
`;

export async function listResultsForViewer(
  pool: pg.Pool,
  viewer: PublicUser,
  filters: {
    studentId?: string;
    academicYear?: string;
    semester?: string;
    status?: ResultStatus;
    includeDeleted?: boolean;
  },
): Promise<AcademicResultSummary[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (viewer.role === 'student') {
    values.push(viewer.id);
    conditions.push(`r.student_id = $${values.length}`);
  } else if (viewer.role === 'parent') {
    values.push(viewer.id);
    conditions.push(
      `EXISTS (
         SELECT 1 FROM parent_student_links psl
         WHERE psl.parent_id = $${values.length} AND psl.student_id = r.student_id
       )`,
    );
  }

  if (filters.studentId) {
    values.push(filters.studentId);
    conditions.push(`r.student_id = $${values.length}`);
  }
  const normalizedYearFilter =
    filters.academicYear && filters.academicYear.trim() !== '' && filters.academicYear !== 'all'
      ? normalizeAcademicYearKey(filters.academicYear.trim()) ?? filters.academicYear.trim()
      : null;
  if (filters.semester && filters.semester.trim() !== '' && filters.semester !== 'all') {
    values.push(filters.semester.trim());
    conditions.push(`r.semester = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    conditions.push(`r.status = $${values.length}`);
  }
  // Admin and linked parents may inspect soft-deleted results (archived PDFs remain retained).
  if (!filters.includeDeleted || viewer.role === 'student') {
    conditions.push('r.deleted_at IS NULL');
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await pool.query<ResultSummaryRow>(
    `${SUMMARY_SELECT} ${whereClause} ORDER BY r.updated_at DESC, r.created_at DESC`,
    values,
  );
  const mapped = res.rows.map(mapSummary);
  if (!normalizedYearFilter) return mapped;
  return mapped.filter(
    (item) =>
      (normalizeAcademicYearKey(item.academicYear) ?? item.academicYear.trim()) === normalizedYearFilter,
  );
}

export async function getResultDetail(
  pool: pg.Pool,
  resultId: string,
): Promise<AcademicResultDetail | null> {
  const summaryRes = await pool.query<ResultSummaryRow>(
    `${SUMMARY_SELECT} WHERE r.id = $1 LIMIT 1`,
    [resultId],
  );
  const summaryRow = summaryRes.rows[0];
  if (!summaryRow) return null;

  const [gradesRes, docsRes] = await Promise.all([
    pool.query<{
      id: string;
      result_id: string;
      course_code: string;
      course_name: string;
      credit_value: string;
      ca_mark: string | null;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
      sort_order: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark,
              grade, sort_order, created_at, updated_at
       FROM result_grades
       WHERE result_id = $1
       ORDER BY sort_order ASC, course_code ASC, created_at ASC`,
      [resultId],
    ),
    pool.query<{
      id: string;
      result_id: string;
      student_id: string;
      uploaded_by: string | null;
      uploaded_by_username: string | null;
      original_filename: string;
      stored_filename: string;
      mime_type: string;
      file_size_bytes: string;
      sha256_hash: string;
      version_number: number;
      is_active: boolean;
      replaced_at: Date | null;
      deleted_at: Date | null;
      uploaded_at: Date;
    }>(
      `SELECT
         d.id, d.result_id, d.student_id, d.uploaded_by,
         u.username AS uploaded_by_username,
         d.original_filename, d.stored_filename, d.mime_type,
         d.file_size_bytes::text, d.sha256_hash, d.version_number,
         d.is_active, d.replaced_at, d.deleted_at, d.uploaded_at
       FROM result_documents d
       LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.result_id = $1
       ORDER BY d.version_number DESC`,
      [resultId],
    ),
  ]);

  const summary = mapSummary(summaryRow);
  const anyCaExam = gradesRes.rows.some((g) => g.ca_mark !== null || g.exam_mark !== null);
  const grades: ResultGradeRecord[] = gradesRes.rows.map((g) => {
    const caMark = g.ca_mark !== null ? Number(g.ca_mark) : null;
    const examMark = g.exam_mark !== null ? Number(g.exam_mark) : null;
    const mark = g.mark !== null ? Number(g.mark) : null;
    const creditValue = Number(g.credit_value);
    return {
      id: g.id,
      resultId: g.result_id,
      courseCode: g.course_code,
      courseName: g.course_name,
      creditValue,
      caMark,
      examMark,
      mark,
      grade: g.grade,
      flags: computeGradeFlags(
        {
          courseCode: g.course_code,
          courseName: g.course_name,
          creditValue,
          caMark,
          examMark,
          finalMark: mark,
          grade: g.grade,
        },
        {
          expectCaExam: anyCaExam,
          expectMark: summary.gradingScaleType === 'numeric' || mark !== null,
        },
      ),
      sortOrder: g.sort_order,
      createdAt: g.created_at.toISOString(),
      updatedAt: g.updated_at.toISOString(),
    };
  });

  // Non-destructively flag repeated course codes already present in stored rows as warnings
  const duplicateInfo = findDuplicateCourseRows(grades);
  duplicateInfo.rowMessages.forEach((message, idx) => {
    grades[idx].flags.push({
      code: 'DUPLICATE_COURSE',
      severity: 'warning',
      field: 'courseCode',
      message,
    });
  });

  // Live GPA recomputation when grading scale provides grade points (e.g. UB /4.0)
  const gpaCalc = recomputeWeightedGpa(
    grades.map((g) => ({ creditValue: g.creditValue, grade: g.grade })),
    summary.gradingScaleGradePoints,
  );
  const liveRecomputedGpa =
    grades.length > 0 ? gpaCalc.gpa : summary.extractionSummary?.recomputedGpa ?? null;
  const gpaMismatchFlag = computeGpaMismatchFlag(
    summary.printedGpa,
    summary.printedGpaText,
    liveRecomputedGpa,
  );

  const resultFlags: ExtractionFlag[] = [];
  if (gpaMismatchFlag) resultFlags.push(gpaMismatchFlag);
  for (const g of grades) {
    for (const f of g.flags) {
      resultFlags.push({
        ...f,
        message: f.code === 'DUPLICATE_COURSE' ? f.message : `${g.courseCode}: ${f.message}`,
      });
    }
  }

  let resitMatches: ResitRowMatch[] = [];
  let extractedResitMatches: ResitRowMatch[] = [];
  let unmatchedResitCodes: string[] = [];
  if (summary.resultKind === 'resit') {
    const failedAttempts = await getStudentEarlierFailedAttempts(
      pool,
      summary.studentId,
      summary.id,
    );
    const savedPlan = matchResitRowsToFailedAttempts(grades, failedAttempts);
    resitMatches = savedPlan.matches;
    unmatchedResitCodes = savedPlan.unmatchedCodes;
    const extRows = summary.extractionSummary?.rows ?? [];
    if (extRows.length > 0) {
      extractedResitMatches = matchResitRowsToFailedAttempts(extRows, failedAttempts).matches;
    }
  }

  return {
    ...summary,
    recomputedGpa: liveRecomputedGpa,
    gpaMismatchFlag,
    flags: resultFlags,
    duplicateGroups: duplicateInfo.groups,
    resitMatches,
    extractedResitMatches,
    unmatchedResitCodes,
    grades,
    documents: docsRes.rows.map((d) => ({
      id: d.id,
      resultId: d.result_id,
      studentId: d.student_id,
      uploadedBy: d.uploaded_by,
      uploadedByUsername: d.uploaded_by_username,
      originalFilename: d.original_filename,
      storedFilename: d.stored_filename,
      mimeType: d.mime_type,
      fileSizeBytes: Number(d.file_size_bytes),
      sha256Hash: d.sha256_hash,
      versionNumber: d.version_number,
      isActive: d.is_active,
      replacedAt: d.replaced_at ? d.replaced_at.toISOString() : null,
      deletedAt: d.deleted_at ? d.deleted_at.toISOString() : null,
      uploadedAt: d.uploaded_at.toISOString(),
    })),
  };
}

export async function getStudentEarlierFailedAttempts(
  pool: pg.Pool,
  studentId: string,
  excludeResultId?: string,
): Promise<PreviousFailedAttemptRef[]> {
  const params: unknown[] = [studentId];
  let excludeSql = '';
  if (excludeResultId) {
    params.push(excludeResultId);
    excludeSql = `AND r.id <> $2`;
  }
  const res = await pool.query<{
    result_id: string;
    academic_year: string;
    semester: string;
    course_code: string;
    course_name: string;
    credit_value: string;
    ca_mark: string | null;
    exam_mark: string | null;
    mark: string | null;
    grade: string;
    scale_id: string | null;
    scale_name: string | null;
    scale_type: 'numeric' | 'letter' | null;
    scale_max_score: string | null;
    scale_letter_grades: string[] | null;
    scale_grade_points: Record<string, unknown> | null;
    scale_grade_earns_credit: Record<string, unknown> | null;
  }>(
    `SELECT
       r.id AS result_id,
       r.academic_year,
       r.semester,
       g.course_code,
       g.course_name,
       g.credit_value,
       g.ca_mark,
       g.exam_mark,
       g.mark,
       g.grade,
       COALESCE(assigned_g.id, snap_g.id) AS scale_id,
       COALESCE(assigned_g.name, snap_g.name) AS scale_name,
       COALESCE(assigned_g.scale_type, snap_g.scale_type) AS scale_type,
       COALESCE(assigned_g.max_score, snap_g.max_score) AS scale_max_score,
       COALESCE(assigned_g.letter_grades, snap_g.letter_grades) AS scale_letter_grades,
       COALESCE(assigned_g.grade_points, snap_g.grade_points) AS scale_grade_points,
       COALESCE(assigned_g.grade_earns_credit, snap_g.grade_earns_credit) AS scale_grade_earns_credit
     FROM academic_results r
     INNER JOIN result_grades g ON g.result_id = r.id
     LEFT JOIN grading_scales snap_g ON snap_g.id = r.grading_scale_id
     LEFT JOIN student_grading_scales sgs ON sgs.student_id = r.student_id
     LEFT JOIN grading_scales assigned_g ON assigned_g.id = sgs.grading_scale_id
     WHERE r.student_id = $1
       AND r.deleted_at IS NULL
       AND r.status = 'verified'
       ${excludeSql}
     ORDER BY r.academic_year ASC,
              CASE
                WHEN LOWER(r.semester) ~ '(first|1|i|one)' THEN 1
                WHEN LOWER(r.semester) ~ '(second|2|ii|two)' THEN 2
                ELSE 3
              END ASC,
              CASE WHEN r.result_kind = 'resit' THEN 1 ELSE 0 END ASC,
              r.created_at ASC,
              g.sort_order ASC,
              g.created_at ASC`,
    params,
  );

  const failed: PreviousFailedAttemptRef[] = [];
  for (const row of res.rows) {
    const cleanGrade = row.grade.trim().toUpperCase();
    const mark = row.mark !== null ? Number(row.mark) : null;
    if (cleanGrade === '' && row.exam_mark === null && mark === null) continue;
    const scaleCfg: GpaScaleConfig = {
      id: row.scale_id,
      name: row.scale_name ?? 'Scale',
      scaleType: row.scale_type ?? 'letter',
      maxScore: row.scale_max_score !== null ? Number(row.scale_max_score) : null,
      letterGrades: Array.isArray(row.scale_letter_grades) ? row.scale_letter_grades : [],
      gradePoints: normalizeGradePointMap(row.scale_grade_points),
      gradeEarnsCredit: normalizeEarnsCreditMap(row.scale_grade_earns_credit),
    };
    const gp = resolveGradePoint({ grade: cleanGrade, mark }, scaleCfg);
    const earnsCredit = doesGradeEarnCredit({ grade: cleanGrade, mark }, scaleCfg, gp);
    if (!earnsCredit) {
      failed.push({
        resultId: row.result_id,
        academicYear: row.academic_year,
        semester: row.semester,
        courseCode: row.course_code.trim().toUpperCase(),
        courseName: row.course_name,
        creditValue: Number(row.credit_value),
        caMark: row.ca_mark !== null ? Number(row.ca_mark) : null,
        examMark: row.exam_mark !== null ? Number(row.exam_mark) : null,
        mark,
        grade: cleanGrade,
        earnsCredit: false,
      });
    }
  }
  return failed;
}

export async function saveExtractionResult(
  pool: pg.Pool,
  resultId: string,
  extraction: PdfExtractionResult,
  options: { applySummaryMetrics?: boolean } = { applySummaryMetrics: true },
): Promise<{ wasVerified: boolean }> {
  const apply = options.applySummaryMetrics !== false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lockRes = await client.query<{
      status: ResultStatus;
      attempted_credits: string | null;
      credits_earned: string | null;
      printed_gpa: string | null;
      printed_gpa_text: string | null;
    }>(
      `SELECT status, attempted_credits, credits_earned, printed_gpa, printed_gpa_text
       FROM academic_results
       WHERE id = $1 AND deleted_at IS NULL
       FOR UPDATE`,
      [resultId],
    );
    const current = lockRes.rows[0];
    if (!current) {
      await client.query('ROLLBACK');
      return { wasVerified: false };
    }

    const numChanged = (prev: string | null, next: number | null) =>
      next !== null && (prev === null || Math.abs(Number(prev) - next) > 0.0001);
    const summaryMetricsWillChange =
      apply &&
      (numChanged(current.attempted_credits, extraction.attemptedCredits) ||
        numChanged(current.credits_earned, extraction.creditsEarned) ||
        numChanged(current.printed_gpa, extraction.printedGpa) ||
        (extraction.printedGpaText !== null &&
          extraction.printedGpaText !== current.printed_gpa_text));

    const wasVerified = current.status === 'verified' && summaryMetricsWillChange;

    await client.query(
      `UPDATE academic_results
       SET extraction_status = $2,
           extraction_source = $3,
           extraction_summary = $4::jsonb,
           attempted_credits = CASE WHEN $5::boolean AND $6::numeric IS NOT NULL THEN $6::numeric ELSE attempted_credits END,
           credits_earned = CASE WHEN $5::boolean AND $7::numeric IS NOT NULL THEN $7::numeric ELSE credits_earned END,
           printed_gpa = CASE WHEN $5::boolean AND $8::numeric IS NOT NULL THEN $8::numeric ELSE printed_gpa END,
           printed_gpa_text = CASE WHEN $5::boolean AND $9::text IS NOT NULL THEN $9::text ELSE printed_gpa_text END,
           status = CASE WHEN $10::boolean THEN 'unverified' ELSE status END,
           verified_at = CASE WHEN $10::boolean THEN NULL ELSE verified_at END,
           verified_by = CASE WHEN $10::boolean THEN NULL ELSE verified_by END,
           updated_at = NOW()
       WHERE id = $1`,
      [
        resultId,
        extraction.status,
        extraction.source,
        JSON.stringify(extraction),
        apply,
        extraction.attemptedCredits,
        extraction.creditsEarned,
        extraction.printedGpa,
        extraction.printedGpaText,
        wasVerified,
      ],
    );
    await client.query('COMMIT');
    return { wasVerified };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateResultSummaryMetrics(
  pool: pg.Pool,
  resultId: string,
  input: {
    academicYear?: string;
    semester?: string;
    attemptedCredits?: number | null;
    creditsEarned?: number | null;
    printedGpa?: number | null;
    printedGpaText?: string | null;
  },
): Promise<{ wasVerified: boolean } | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rRes = await client.query<{ status: ResultStatus }>(
      'SELECT status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [resultId],
    );
    if (!rRes.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const wasVerified = rRes.rows[0].status === 'verified';

    const sets: string[] = ['updated_at = NOW()', "status = 'unverified'", 'verified_at = NULL', 'verified_by = NULL'];
    const values: unknown[] = [resultId];

    if (input.academicYear !== undefined) {
      values.push(input.academicYear.trim());
      sets.push(`academic_year = $${values.length}`);
    }
    if (input.semester !== undefined) {
      values.push(input.semester.trim());
      sets.push(`semester = $${values.length}`);
    }
    if (input.attemptedCredits !== undefined) {
      values.push(input.attemptedCredits);
      sets.push(`attempted_credits = $${values.length}`);
    }
    if (input.creditsEarned !== undefined) {
      values.push(input.creditsEarned);
      sets.push(`credits_earned = $${values.length}`);
    }
    if (input.printedGpa !== undefined) {
      values.push(input.printedGpa);
      sets.push(`printed_gpa = $${values.length}`);
    }
    if (input.printedGpaText !== undefined) {
      values.push(input.printedGpaText);
      sets.push(`printed_gpa_text = $${values.length}`);
    }

    await client.query(
      `UPDATE academic_results SET ${sets.join(', ')} WHERE id = $1`,
      values,
    );
    await client.query('COMMIT');
    return { wasVerified };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getDocumentForResult(
  pool: pg.Pool,
  resultId: string,
  documentId?: string,
): Promise<{
  id: string;
  resultId: string;
  studentId: string;
  originalFilename: string;
  storedFilename: string;
  sha256Hash: string;
  fileSizeBytes: number;
  versionNumber: number;
} | null> {
  const res = documentId
    ? await pool.query<{
        id: string;
        result_id: string;
        student_id: string;
        original_filename: string;
        stored_filename: string;
        sha256_hash: string;
        file_size_bytes: string;
        version_number: number;
      }>(
        `SELECT id, result_id, student_id, original_filename, stored_filename,
                sha256_hash, file_size_bytes::text, version_number
         FROM result_documents
         WHERE result_id = $1 AND id = $2
         LIMIT 1`,
        [resultId, documentId],
      )
    : await pool.query<{
        id: string;
        result_id: string;
        student_id: string;
        original_filename: string;
        stored_filename: string;
        sha256_hash: string;
        file_size_bytes: string;
        version_number: number;
      }>(
        `SELECT d.id, d.result_id, d.student_id, d.original_filename, d.stored_filename,
                d.sha256_hash, d.file_size_bytes::text, d.version_number
         FROM academic_results r
         INNER JOIN result_documents d ON d.id = r.current_document_id
         WHERE r.id = $1
         LIMIT 1`,
        [resultId],
      );

  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    resultId: row.result_id,
    studentId: row.student_id,
    originalFilename: row.original_filename,
    storedFilename: row.stored_filename,
    sha256Hash: row.sha256_hash,
    fileSizeBytes: Number(row.file_size_bytes),
    versionNumber: row.version_number,
  };
}

function mapGradeRow(g: {
  id: string;
  result_id: string;
  course_code: string;
  course_name: string;
  credit_value: string;
  ca_mark: string | null;
  exam_mark: string | null;
  mark: string | null;
  grade: string;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}): ResultGradeRecord {
  const caMark = g.ca_mark !== null ? Number(g.ca_mark) : null;
  const examMark = g.exam_mark !== null ? Number(g.exam_mark) : null;
  const mark = g.mark !== null ? Number(g.mark) : null;
  const creditValue = Number(g.credit_value);
  return {
    id: g.id,
    resultId: g.result_id,
    courseCode: g.course_code,
    courseName: g.course_name,
    creditValue,
    caMark,
    examMark,
    mark,
    grade: g.grade,
    flags: computeGradeFlags(
      {
        courseCode: g.course_code,
        courseName: g.course_name,
        creditValue,
        caMark,
        examMark,
        finalMark: mark,
        grade: g.grade,
      },
      {
        expectCaExam: caMark !== null || examMark !== null,
        expectMark: mark !== null,
      },
    ),
    sortOrder: g.sort_order,
    createdAt: g.created_at.toISOString(),
    updatedAt: g.updated_at.toISOString(),
  };
}

export async function addGradeEntry(
  pool: pg.Pool,
  resultId: string,
  input: {
    courseCode: string;
    courseName: string;
    creditValue: number;
    caMark?: number | null;
    examMark?: number | null;
    mark: number | null;
    grade: string;
  },
  options?: { confirmDuplicate?: boolean },
): Promise<
  | { ok: true; grade: ResultGradeRecord; wasVerified: boolean; duplicateConfirmed: boolean }
  | { ok: false; code: 'DUPLICATE_COURSE'; error: string }
> {
  const id = crypto.randomUUID();
  const normalizedCode = input.courseCode.trim().toUpperCase();
  let resultMeta: { student_id: string; academic_year: string; semester: string; status: ResultStatus } | null = null;
  let mappedGrade: ResultGradeRecord | null = null;
  let duplicateConfirmed = false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rRes = await client.query<{
      student_id: string;
      academic_year: string;
      semester: string;
      status: ResultStatus;
    }>(
      'SELECT student_id, academic_year, semester, status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [resultId],
    );
    if (!rRes.rows[0]) throw new Error('RESULT_NOT_FOUND');
    resultMeta = rRes.rows[0];
    const wasVerified = resultMeta.status === 'verified';

    const existingCodesRes = await client.query<{ id: string; course_code: string }>(
      `SELECT id, course_code
       FROM result_grades
       WHERE result_id = $1
       ORDER BY sort_order ASC, course_code ASC, created_at ASC`,
      [resultId],
    );
    const conflict = findConflictingCourseRow(
      existingCodesRes.rows.map((r) => ({ id: r.id, courseCode: r.course_code })),
      normalizedCode,
    );
    if (conflict && !options?.confirmDuplicate) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: 'DUPLICATE_COURSE',
        error: `${conflict.normalizedCode} is listed twice on your slip (already entered on row ${conflict.rowNumber}). Confirm to keep both rows.`,
      };
    }
    duplicateConfirmed = Boolean(conflict && options?.confirmDuplicate);

    const orderRes = await client.query<{ next_order: number }>(
      'SELECT COALESCE(MAX(sort_order), -1)::int + 1 AS next_order FROM result_grades WHERE result_id = $1',
      [resultId],
    );

    const gRes = await client.query<{
      id: string;
      result_id: string;
      course_code: string;
      course_name: string;
      credit_value: string;
      ca_mark: string | null;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
      sort_order: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO result_grades
         (id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark,
                 grade, sort_order, created_at, updated_at`,
      [
        id,
        resultId,
        normalizedCode,
        input.courseName.trim(),
        input.creditValue,
        input.caMark ?? null,
        input.examMark ?? null,
        input.mark,
        input.grade.trim(),
        orderRes.rows[0]?.next_order ?? 0,
      ],
    );

    await client.query(
      `UPDATE academic_results
       SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
       WHERE id = $1`,
      [resultId],
    );

    await client.query('COMMIT');
    mappedGrade = mapGradeRow(gRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (resultMeta && mappedGrade && mappedGrade.caMark !== null) {
    await syncResultCaMarksToAcademics(
      pool,
      resultMeta.student_id,
      resultMeta.academic_year,
      resultMeta.semester,
      [{ courseCode: mappedGrade.courseCode, caMark: mappedGrade.caMark }],
      resultMeta.student_id,
      { forceOverwrite: true, note: 'Synced from Results entry' },
    );
  }

  return {
    ok: true,
    wasVerified: resultMeta?.status === 'verified',
    duplicateConfirmed,
    grade: mappedGrade!,
  };
}

export async function updateGradeEntry(
  pool: pg.Pool,
  resultId: string,
  gradeId: string,
  input: {
    courseCode: string;
    courseName: string;
    creditValue: number;
    caMark?: number | null;
    examMark?: number | null;
    mark: number | null;
    grade: string;
  },
  options?: { confirmDuplicate?: boolean },
): Promise<
  | {
      ok: true;
      oldValues: ResultGradeRecord;
      newValues: ResultGradeRecord;
      wasVerified: boolean;
      duplicateConfirmed: boolean;
    }
  | { ok: false; code: 'NOT_FOUND' | 'DUPLICATE_COURSE'; error: string }
> {
  const normalizedCode = input.courseCode.trim().toUpperCase();
  let resultMeta: { student_id: string; academic_year: string; semester: string; status: ResultStatus } | null = null;
  let oldMapped: ResultGradeRecord | null = null;
  let newMapped: ResultGradeRecord | null = null;
  let duplicateConfirmed = false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rRes = await client.query<{
      student_id: string;
      academic_year: string;
      semester: string;
      status: ResultStatus;
    }>(
      'SELECT student_id, academic_year, semester, status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [resultId],
    );
    if (!rRes.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'NOT_FOUND', error: 'Result not found.' };
    }
    resultMeta = rRes.rows[0];
    const wasVerified = resultMeta.status === 'verified';

    const oldRes = await client.query<{
      id: string;
      result_id: string;
      course_code: string;
      course_name: string;
      credit_value: string;
      ca_mark: string | null;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
      sort_order: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark,
              grade, sort_order, created_at, updated_at
       FROM result_grades
       WHERE id = $1 AND result_id = $2
       FOR UPDATE`,
      [gradeId, resultId],
    );
    const oldRow = oldRes.rows[0];
    if (!oldRow) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'NOT_FOUND', error: 'Grade entry not found.' };
    }

    const existingCodesRes = await client.query<{ id: string; course_code: string }>(
      `SELECT id, course_code
       FROM result_grades
       WHERE result_id = $1
       ORDER BY sort_order ASC, course_code ASC, created_at ASC`,
      [resultId],
    );
    const conflict = findConflictingCourseRow(
      existingCodesRes.rows.map((r) => ({ id: r.id, courseCode: r.course_code })),
      normalizedCode,
      gradeId,
    );
    if (conflict && !options?.confirmDuplicate) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: 'DUPLICATE_COURSE',
        error: `${conflict.normalizedCode} is listed twice on your slip (already entered on row ${conflict.rowNumber}). Confirm to keep both rows.`,
      };
    }
    duplicateConfirmed = Boolean(conflict && options?.confirmDuplicate);

    const newRes = await client.query<typeof oldRow>(
      `UPDATE result_grades
       SET course_code = $3,
           course_name = $4,
           credit_value = $5,
           ca_mark = $6,
           exam_mark = $7,
           mark = $8,
           grade = $9,
           updated_at = NOW()
       WHERE id = $1 AND result_id = $2
       RETURNING id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark,
                 grade, sort_order, created_at, updated_at`,
      [
        gradeId,
        resultId,
        normalizedCode,
        input.courseName.trim(),
        input.creditValue,
        input.caMark ?? null,
        input.examMark ?? null,
        input.mark,
        input.grade.trim(),
      ],
    );
    const newRow = newRes.rows[0];

    await client.query(
      `UPDATE academic_results
       SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
       WHERE id = $1`,
      [resultId],
    );

    await client.query('COMMIT');
    oldMapped = mapGradeRow(oldRow);
    newMapped = mapGradeRow(newRow);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (resultMeta && newMapped && newMapped.caMark !== null) {
    await syncResultCaMarksToAcademics(
      pool,
      resultMeta.student_id,
      resultMeta.academic_year,
      resultMeta.semester,
      [{ courseCode: newMapped.courseCode, caMark: newMapped.caMark }],
      resultMeta.student_id,
      { forceOverwrite: true, note: 'Synced from Results edit' },
    );
  }

  return {
    ok: true,
    oldValues: oldMapped!,
    newValues: newMapped!,
    wasVerified: resultMeta?.status === 'verified',
    duplicateConfirmed,
  };
}

export async function deleteGradeEntry(
  pool: pg.Pool,
  resultId: string,
  gradeId: string,
): Promise<{ deleted: ResultGradeRecord; wasVerified: boolean } | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rRes = await client.query<{ status: ResultStatus }>(
      'SELECT status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [resultId],
    );
    if (!rRes.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const wasVerified = rRes.rows[0].status === 'verified';

    const delRes = await client.query<{
      id: string;
      result_id: string;
      course_code: string;
      course_name: string;
      credit_value: string;
      ca_mark: string | null;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
      sort_order: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `DELETE FROM result_grades
       WHERE id = $1 AND result_id = $2
       RETURNING id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark,
                 grade, sort_order, created_at, updated_at`,
      [gradeId, resultId],
    );
    const row = delRes.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return null;
    }

    await client.query(
      `UPDATE academic_results
       SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
       WHERE id = $1`,
      [resultId],
    );

    await client.query('COMMIT');
    return {
      wasVerified,
      deleted: mapGradeRow(row),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function verifyResult(
  pool: pg.Pool,
  resultId: string,
  verifiedBy: string,
  options?: { confirmDuplicates?: boolean; confirmUnmatchedResits?: boolean },
): Promise<
  | {
      ok: true;
      verifiedAt: string;
      gradeCount: number;
      duplicateGroups: DuplicateCourseGroup[];
      duplicatesConfirmed: boolean;
      unmatchedResitRows: ResitRowMatch[];
      unmatchedResitsConfirmed: boolean;
    }
  | {
      ok: false;
      code: 'NOT_FOUND' | 'NO_GRADES' | 'NO_MARKS' | 'DUPLICATE_COURSE' | 'UNMATCHED_RESIT_COURSES';
      error: string;
      duplicateGroups?: DuplicateCourseGroup[];
      unmatchedResitRows?: ResitRowMatch[];
    }
> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rRes = await client.query<{
      id: string;
      student_id: string;
      current_document_id: string | null;
      result_kind: ResultKind | null;
    }>(
      'SELECT id, student_id, current_document_id, result_kind FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [resultId],
    );
    if (!rRes.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'NOT_FOUND', error: 'Result not found.' };
    }
    const resultRow = rRes.rows[0];

    const gRowsRes = await client.query<{
      course_code: string;
      course_name: string;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
    }>(
      `SELECT course_code, course_name, exam_mark, mark, grade
       FROM result_grades
       WHERE result_id = $1
       ORDER BY sort_order ASC, course_code ASC, created_at ASC`,
      [resultId],
    );
    const gradeCount = gRowsRes.rows.length;
    if (gradeCount === 0) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: 'NO_GRADES',
        error: 'Add at least one course grade before verifying this result.',
      };
    }

    const hasAnyMarks = gRowsRes.rows.some(
      (g) => g.exam_mark !== null || g.mark !== null || g.grade.trim() !== '',
    );
    if (resultRow.current_document_id === null && !hasAnyMarks) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: 'NO_MARKS',
        error: 'Enter at least one exam mark, final mark, or grade before verifying this result.',
      };
    }

    const duplicates = findDuplicateCourseRows(
      gRowsRes.rows.map((r) => ({ courseCode: r.course_code })),
    );
    if (duplicates.groups.length > 0 && !options?.confirmDuplicates) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: 'DUPLICATE_COURSE',
        duplicateGroups: duplicates.groups,
        error: formatDuplicateVerifyError(duplicates.groups),
      };
    }

    let unmatchedResitRows: ResitRowMatch[] = [];
    if (resultRow.result_kind === 'resit') {
      const failedAttempts = await getStudentEarlierFailedAttempts(
        pool,
        resultRow.student_id,
        resultId,
      );
      const matchPlan = matchResitRowsToFailedAttempts(
        gRowsRes.rows.map((r) => ({ courseCode: r.course_code, courseName: r.course_name })),
        failedAttempts,
      );
      unmatchedResitRows = matchPlan.unmatchedRows;
      if (unmatchedResitRows.length > 0 && !options?.confirmUnmatchedResits) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          code: 'UNMATCHED_RESIT_COURSES',
          unmatchedResitRows,
          error: formatUnmatchedResitError(unmatchedResitRows),
        };
      }
    }

    const upRes = await client.query<{ verified_at: Date }>(
      `UPDATE academic_results
       SET status = 'verified', verified_at = NOW(), verified_by = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING verified_at`,
      [resultId, verifiedBy],
    );
    await client.query('COMMIT');
    return {
      ok: true,
      verifiedAt: upRes.rows[0].verified_at.toISOString(),
      gradeCount,
      duplicateGroups: duplicates.groups,
      duplicatesConfirmed: duplicates.groups.length > 0 && Boolean(options?.confirmDuplicates),
      unmatchedResitRows,
      unmatchedResitsConfirmed: unmatchedResitRows.length > 0 && Boolean(options?.confirmUnmatchedResits),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function findActiveResultByTerm(
  pool: pg.Pool,
  studentId: string,
  academicYear: string,
  semester: string,
  options?: { resultKind?: ResultKind },
): Promise<{
  id: string;
  academicYear: string;
  semester: string;
  resultKind: ResultKind;
  currentDocumentId: string | null;
  status: ResultStatus;
} | null> {
  const targetYear = normalizeAcademicYearKey(academicYear);
  const targetSem = canonicalSemesterName(semester);
  const targetKind: ResultKind = options?.resultKind === 'resit' ? 'resit' : 'regular';
  const res = await pool.query<{
    id: string;
    academic_year: string;
    semester: string;
    result_kind: ResultKind | null;
    current_document_id: string | null;
    status: ResultStatus;
  }>(
    `SELECT id, academic_year, semester, result_kind, current_document_id, status
     FROM academic_results
     WHERE student_id = $1
       AND deleted_at IS NULL
       AND result_kind = $2
     ORDER BY current_document_id IS NULL ASC, updated_at DESC`,
    [studentId, targetKind],
  );
  for (const row of res.rows) {
    if (
      targetYear &&
      targetSem &&
      normalizeAcademicYearKey(row.academic_year) === targetYear &&
      canonicalSemesterName(row.semester) === targetSem
    ) {
      return {
        id: row.id,
        academicYear: row.academic_year,
        semester: row.semester,
        resultKind: row.result_kind === 'resit' ? 'resit' : 'regular',
        currentDocumentId: row.current_document_id,
        status: row.status,
      };
    }
    if (
      !targetYear &&
      row.academic_year.trim().toLowerCase() === academicYear.trim().toLowerCase() &&
      row.semester.trim().toLowerCase() === semester.trim().toLowerCase()
    ) {
      return {
        id: row.id,
        academicYear: row.academic_year,
        semester: row.semester,
        resultKind: row.result_kind === 'resit' ? 'resit' : 'regular',
        currentDocumentId: row.current_document_id,
        status: row.status,
      };
    }
  }
  return null;
}

/**
 * Syncs non-preview enrolled courses for a student's (academicYear, semester) into
 * the Results tab. Creates an unverified semester result shell ("Awaiting results") with
 * empty exam mark slots if none exists yet; never auto-verifies synced shells and
 * resets an already-verified result back to unverified whenever courses/CA marks change.
 */
export async function syncEnrolledCoursesToResult(
  pool: pg.Pool,
  studentId: string,
  academicYear: string,
  semester: string,
): Promise<{
  resultId: string | null;
  addedCount: number;
  updatedCount: number;
  wasVerified: boolean;
  reason: 'course_synced' | 'ca_synced' | null;
}> {
  const normYear = normalizeAcademicYearKey(academicYear) ?? academicYear.trim();
  const normSem = canonicalSemesterName(semester) ?? semester.trim();

  const enrolledRes = await pool.query<{
    academic_year: string;
    semester: string;
    course_code: string;
    course_name: string;
    credit_value: string;
    ca_mark: string | null;
  }>(
    `SELECT academic_year, semester, course_code, course_name, credit_value, ca_mark
     FROM enrolled_courses
     WHERE student_id = $1 AND is_upcoming_preview = FALSE
     ORDER BY course_code ASC`,
    [studentId],
  );

  const matchingEnrolled = enrolledRes.rows.filter(
    (c) =>
      (normalizeAcademicYearKey(c.academic_year) ?? c.academic_year.trim()) === normYear &&
      (canonicalSemesterName(c.semester) ?? c.semester.trim()) === normSem,
  );
  if (matchingEnrolled.length === 0) {
    return { resultId: null, addedCount: 0, updatedCount: 0, wasVerified: false, reason: null };
  }

  const existingResult = await findActiveResultByTerm(pool, studentId, normYear, normSem);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let resultId = existingResult?.id ?? null;
    let priorVerified = false;
    if (!resultId) {
      const [profileRes, scaleRes] = await Promise.all([
        client.query<{ institution: string | null }>(
          'SELECT institution FROM student_academic_profiles WHERE student_id = $1',
          [studentId],
        ),
        client.query<{ grading_scale_id: string | null }>(
          'SELECT grading_scale_id FROM student_grading_scales WHERE student_id = $1',
          [studentId],
        ),
      ]);
      const institution = profileRes.rows[0]?.institution?.trim() || 'University';
      const gradingScaleId = scaleRes.rows[0]?.grading_scale_id ?? null;
      resultId = crypto.randomUUID();
      await client.query(
        `INSERT INTO academic_results
           (id, student_id, institution, academic_year, semester, grading_scale_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'unverified')`,
        [resultId, studentId, institution, normYear, normSem, gradingScaleId],
      );
    } else {
      const lockRes = await client.query<{ status: ResultStatus }>(
        'SELECT status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [resultId],
      );
      if (!lockRes.rows[0]) {
        await client.query('ROLLBACK');
        return { resultId: null, addedCount: 0, updatedCount: 0, wasVerified: false, reason: null };
      }
      priorVerified = lockRes.rows[0].status === 'verified';
    }

    const existingGradesRes = await client.query<{
      id: string;
      course_code: string;
      course_name: string;
      credit_value: string;
      ca_mark: string | null;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
      sort_order: number;
    }>(
      `SELECT id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order
       FROM result_grades
       WHERE result_id = $1
       ORDER BY sort_order ASC, created_at ASC`,
      [resultId],
    );

    const byKey = new Map<string, (typeof existingGradesRes.rows)[number]>();
    let nextOrder = 0;
    for (const row of existingGradesRes.rows) {
      const key = courseCodeMatchKey(row.course_code);
      if (key && !byKey.has(key)) byKey.set(key, row);
      if (row.sort_order + 1 > nextOrder) nextOrder = row.sort_order + 1;
    }

    let addedCount = 0;
    let updatedCount = 0;

    for (const ec of matchingEnrolled) {
      const key = courseCodeMatchKey(ec.course_code);
      const caMark = ec.ca_mark !== null ? Number(ec.ca_mark) : null;
      const creditValue = Number(ec.credit_value);
      const existingGrade = byKey.get(key);

      if (!existingGrade) {
        await client.query(
          `INSERT INTO result_grades
             (id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, '', $7)`,
          [
            crypto.randomUUID(),
            resultId,
            ec.course_code.trim().toUpperCase(),
            ec.course_name.trim(),
            Number.isFinite(creditValue) ? creditValue : 0,
            caMark,
            nextOrder,
          ],
        );
        nextOrder += 1;
        addedCount += 1;
      } else {
        const isPendingPlaceholder =
          existingGrade.exam_mark === null &&
          existingGrade.mark === null &&
          existingGrade.grade.trim() === '';

        if (isPendingPlaceholder) {
          const prevCa = existingGrade.ca_mark !== null ? Number(existingGrade.ca_mark) : null;
          const prevCredit = Number(existingGrade.credit_value);
          if (
            existingGrade.course_name !== ec.course_name.trim() ||
            prevCredit !== creditValue ||
            prevCa !== caMark
          ) {
            await client.query(
              `UPDATE result_grades
               SET course_name = $2,
                   credit_value = $3,
                   ca_mark = $4,
                   updated_at = NOW()
               WHERE id = $1`,
              [existingGrade.id, ec.course_name.trim(), creditValue, caMark],
            );
            updatedCount += 1;
          }
        } else if (existingGrade.ca_mark === null && caMark !== null) {
          // Fill CA mark on an already-graded row only when it was empty
          await client.query(
            `UPDATE result_grades SET ca_mark = $2, updated_at = NOW() WHERE id = $1`,
            [existingGrade.id, caMark],
          );
          updatedCount += 1;
        }
      }
    }

    const changed = addedCount > 0 || updatedCount > 0;
    const wasVerified = priorVerified && changed;
    if (changed) {
      if (wasVerified) {
        await client.query(
          `UPDATE academic_results
           SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
           WHERE id = $1`,
          [resultId],
        );
      } else {
        await client.query(`UPDATE academic_results SET updated_at = NOW() WHERE id = $1`, [
          resultId,
        ]);
      }
    }

    await client.query('COMMIT');
    const reason = !wasVerified ? null : addedCount > 0 ? 'course_synced' : 'ca_synced';
    return { resultId, addedCount, updatedCount, wasVerified, reason };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function syncAllEnrolledCoursesForStudent(
  pool: pg.Pool,
  studentId: string,
): Promise<Array<{ resultId: string; wasVerified: boolean; reason: 'course_synced' | 'ca_synced' | null }>> {
  const res = await pool.query<{ academic_year: string; semester: string }>(
    `SELECT DISTINCT academic_year, semester
     FROM enrolled_courses
     WHERE student_id = $1 AND is_upcoming_preview = FALSE`,
    [studentId],
  );
  const seen = new Set<string>();
  const outcomes: Array<{
    resultId: string;
    wasVerified: boolean;
    reason: 'course_synced' | 'ca_synced' | null;
  }> = [];
  for (const row of res.rows) {
    const normYear = normalizeAcademicYearKey(row.academic_year) ?? row.academic_year.trim();
    const normSem = canonicalSemesterName(row.semester) ?? row.semester.trim();
    const key = `${normYear}::${normSem}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const synced = await syncEnrolledCoursesToResult(pool, studentId, normYear, normSem);
    if (synced.resultId && synced.wasVerified) {
      outcomes.push({
        resultId: synced.resultId,
        wasVerified: true,
        reason: synced.reason,
      });
    }
  }
  return outcomes;
}

/**
 * Removes a synced placeholder grade row when a course is deleted in Academics.
 * Never deletes a row that already has an exam mark, final mark, or grade.
 */
export async function removeUngradedSyncedCourse(
  pool: pg.Pool,
  studentId: string,
  academicYear: string,
  semester: string,
  courseCode: string,
): Promise<{ resultId: string | null; deletedCount: number; wasVerified: boolean }> {
  const existingResult = await findActiveResultByTerm(pool, studentId, academicYear, semester);
  if (!existingResult) return { resultId: null, deletedCount: 0, wasVerified: false };
  const targetKey = courseCodeMatchKey(courseCode);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lockRes = await client.query<{ status: ResultStatus }>(
      'SELECT status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [existingResult.id],
    );
    if (!lockRes.rows[0]) {
      await client.query('ROLLBACK');
      return { resultId: null, deletedCount: 0, wasVerified: false };
    }
    const priorVerified = lockRes.rows[0].status === 'verified';

    const rows = await client.query<{
      id: string;
      course_code: string;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
    }>(
      `SELECT id, course_code, exam_mark, mark, grade
       FROM result_grades
       WHERE result_id = $1`,
      [existingResult.id],
    );
    let deletedCount = 0;
    for (const r of rows.rows) {
      if (
        courseCodeMatchKey(r.course_code) === targetKey &&
        r.exam_mark === null &&
        r.mark === null &&
        r.grade.trim() === ''
      ) {
        await client.query('DELETE FROM result_grades WHERE id = $1', [r.id]);
        deletedCount += 1;
      }
    }

    const wasVerified = priorVerified && deletedCount > 0;
    if (deletedCount > 0) {
      if (wasVerified) {
        await client.query(
          `UPDATE academic_results
           SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
           WHERE id = $1`,
          [existingResult.id],
        );
      } else {
        await client.query(`UPDATE academic_results SET updated_at = NOW() WHERE id = $1`, [
          existingResult.id,
        ]);
      }
    }

    await client.query('COMMIT');
    return { resultId: existingResult.id, deletedCount, wasVerified };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Transactional batch import from a Result PDF:
 * - Overwrites CA, exam, final mark, and grade onto existing courses in the same semester
 *   matched 1-to-1 by normalized course code (never merging two printed rows together).
 * - Inserts unmatched new courses and additional repeated printed rows as distinct rows.
 * - Requires explicit confirmDuplicates=true when the batch contains repeated course codes.
 */
export async function upsertExtractedGradesBatch(
  pool: pg.Pool,
  resultId: string,
  incoming: IncomingGradeForMerge[],
  options?: { confirmDuplicates?: boolean },
): Promise<
  | {
      ok: true;
      updatedCount: number;
      insertedCount: number;
      wasVerified: boolean;
      duplicateGroups: DuplicateCourseGroup[];
      duplicatesConfirmed: boolean;
    }
  | {
      ok: false;
      code: 'NOT_FOUND' | 'MISSING_CODE' | 'DUPLICATE_CONFIRMATION_REQUIRED';
      error: string;
      duplicateGroups?: DuplicateCourseGroup[];
    }
> {
  let resultMeta: { student_id: string; academic_year: string; semester: string; status: ResultStatus } | null = null;
  const caRowsToSync: ResultCaSyncInput[] = [];
  let updatedCount = 0;
  let insertedCount = 0;
  let duplicateGroups: DuplicateCourseGroup[] = [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rRes = await client.query<{
      student_id: string;
      academic_year: string;
      semester: string;
      status: ResultStatus;
    }>(
      'SELECT student_id, academic_year, semester, status FROM academic_results WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [resultId],
    );
    if (!rRes.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'NOT_FOUND', error: 'Result not found.' };
    }
    resultMeta = rRes.rows[0];
    const wasVerified = resultMeta.status === 'verified';

    const existingRes = await client.query<{
      id: string;
      course_code: string;
      course_name: string;
      credit_value: string;
      ca_mark: string | null;
      exam_mark: string | null;
      mark: string | null;
      grade: string;
      sort_order: number;
    }>(
      `SELECT id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order
       FROM result_grades
       WHERE result_id = $1
       ORDER BY sort_order ASC, created_at ASC`,
      [resultId],
    );

    const plan = planExtractedGradeUpserts(
      existingRes.rows.map((r) => ({
        id: r.id,
        courseCode: r.course_code,
        courseName: r.course_name,
        creditValue: Number(r.credit_value),
        caMark: r.ca_mark !== null ? Number(r.ca_mark) : null,
        examMark: r.exam_mark !== null ? Number(r.exam_mark) : null,
        mark: r.mark !== null ? Number(r.mark) : null,
        grade: r.grade,
      })),
      incoming,
      options,
    );
    if (!plan.ok) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: plan.code,
        error: plan.error,
        duplicateGroups: plan.duplicateGroups,
      };
    }
    duplicateGroups = plan.duplicateGroups;

    let nextOrder =
      existingRes.rows.reduce((max, r) => Math.max(max, r.sort_order + 1), 0);

    for (const op of plan.ops) {
      if (op.values.caMark !== null) {
        caRowsToSync.push({ courseCode: op.values.courseCode, caMark: op.values.caMark });
      }
      if (op.kind === 'update') {
        await client.query(
          `UPDATE result_grades
           SET course_name = $2,
               credit_value = $3,
               ca_mark = $4,
               exam_mark = $5,
               mark = $6,
               grade = $7,
               updated_at = NOW()
           WHERE id = $1 AND result_id = $8`,
          [
            op.existingId,
            op.values.courseName,
            op.values.creditValue,
            op.values.caMark,
            op.values.examMark,
            op.values.mark,
            op.values.grade,
            resultId,
          ],
        );
        updatedCount += 1;
      } else {
        await client.query(
          `INSERT INTO result_grades
             (id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            crypto.randomUUID(),
            resultId,
            op.values.courseCode,
            op.values.courseName,
            op.values.creditValue,
            op.values.caMark,
            op.values.examMark,
            op.values.mark,
            op.values.grade,
            nextOrder,
          ],
        );
        nextOrder += 1;
        insertedCount += 1;
      }
    }

    await client.query(
      `UPDATE academic_results
       SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
       WHERE id = $1`,
      [resultId],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (resultMeta && caRowsToSync.length > 0) {
    await syncResultCaMarksToAcademics(
      pool,
      resultMeta.student_id,
      resultMeta.academic_year,
      resultMeta.semester,
      caRowsToSync,
      resultMeta.student_id,
      { forceOverwrite: true, note: 'Synced from Result PDF import' },
    );
  }

  return {
    ok: true,
    updatedCount,
    insertedCount,
    wasVerified: resultMeta?.status === 'verified',
    duplicateGroups,
    duplicatesConfirmed: duplicateGroups.length > 0 && Boolean(options?.confirmDuplicates),
  };
}

/**
 * Inverse sync: saves CA marks from Result PDF imports / grade entries back into
 * matching enrolled_courses rows in Academics for the same (studentId, academicYear, semester).
 */
export async function syncResultCaMarksToAcademics(
  pool: pg.Pool,
  studentId: string,
  academicYear: string,
  semester: string,
  resultRows: ReadonlyArray<ResultCaSyncInput>,
  recordedBy: string,
  options: { forceOverwrite: boolean; note?: string },
): Promise<{ updatedCount: number }> {
  const usableRows = resultRows.filter(
    (r) => r.caMark !== null && r.caMark !== undefined && Number.isFinite(r.caMark) && r.caMark >= 0,
  );
  if (usableRows.length === 0) return { updatedCount: 0 };

  const normYear = normalizeAcademicYearKey(academicYear) ?? academicYear.trim();
  const normSem = canonicalSemesterName(semester) ?? semester.trim();

  const enrolledRes = await pool.query<{
    id: string;
    academic_year: string;
    semester: string;
    course_code: string;
    ca_mark: string | null;
    ca_max_mark: string;
  }>(
    `SELECT id, academic_year, semester, course_code, ca_mark, ca_max_mark
     FROM enrolled_courses
     WHERE student_id = $1 AND is_upcoming_preview = FALSE`,
    [studentId],
  );

  const termCourses = enrolledRes.rows
    .filter(
      (c) =>
        (normalizeAcademicYearKey(c.academic_year) ?? c.academic_year.trim()) === normYear &&
        (canonicalSemesterName(c.semester) ?? c.semester.trim()) === normSem,
    )
    .map((c) => ({
      id: c.id,
      courseCode: c.course_code,
      caMark: c.ca_mark !== null ? Number(c.ca_mark) : null,
      caMaxMark: Number(c.ca_max_mark) || 30,
    }));

  if (termCourses.length === 0) return { updatedCount: 0 };

  const updates = planResultCaToEnrolledUpdates(termCourses, usableRows, {
    forceOverwrite: options.forceOverwrite,
  });
  if (updates.length === 0) return { updatedCount: 0 };

  const historyNote = options.note ?? 'Synced from Results';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const u of updates) {
      await client.query(
        `UPDATE enrolled_courses
         SET ca_mark = $2,
             ca_max_mark = $3,
             ca_updated_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND student_id = $4`,
        [u.enrolledCourseId, u.newCaMark, u.newCaMaxMark, studentId],
      );
      await client.query(
        `INSERT INTO enrolled_course_ca_history (
           id, enrolled_course_id, student_id, previous_ca_mark, new_ca_mark,
           ca_max_mark, note, recorded_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
        [
          crypto.randomUUID(),
          u.enrolledCourseId,
          studentId,
          u.previousCaMark,
          u.newCaMark,
          u.newCaMaxMark,
          historyNote,
          recordedBy,
        ],
      );
    }
    await client.query('COMMIT');
    return { updatedCount: updates.length };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Backfills empty enrolled_courses.ca_mark values from existing non-deleted results
 * for a student so previously uploaded Result PDFs appear in Academics immediately
 * without overwriting manual CA edits.
 */
export async function syncAllResultCaMarksForStudent(
  pool: pg.Pool,
  studentId: string,
): Promise<void> {
  const res = await pool.query<{
    academic_year: string;
    semester: string;
    course_code: string;
    ca_mark: string;
  }>(
    `SELECT r.academic_year, r.semester, g.course_code, g.ca_mark
     FROM academic_results r
     INNER JOIN result_grades g ON g.result_id = r.id
     WHERE r.student_id = $1
       AND r.deleted_at IS NULL
       AND g.ca_mark IS NOT NULL
     ORDER BY r.updated_at ASC, g.updated_at ASC`,
    [studentId],
  );
  if (res.rows.length === 0) return;

  const grouped = new Map<string, { academicYear: string; semester: string; rows: ResultCaSyncInput[] }>();
  for (const row of res.rows) {
    const normYear = normalizeAcademicYearKey(row.academic_year) ?? row.academic_year.trim();
    const normSem = canonicalSemesterName(row.semester) ?? row.semester.trim();
    const key = `${normYear}::${normSem}`;
    const bucket = grouped.get(key) ?? { academicYear: normYear, semester: normSem, rows: [] };
    bucket.rows.push({ courseCode: row.course_code, caMark: Number(row.ca_mark) });
    grouped.set(key, bucket);
  }

  for (const bucket of grouped.values()) {
    await syncResultCaMarksToAcademics(
      pool,
      studentId,
      bucket.academicYear,
      bucket.semester,
      bucket.rows,
      studentId,
      { forceOverwrite: false, note: 'Synced from existing Result PDF' },
    );
  }
}

const ONE_TIME_SYNC_KEY = 'p12_one_time_sync_backfill_v1';

/**
 * One-time startup backfill that aligns historical enrolled courses <-> results
 * so GET endpoints can stay strictly read-only.
 */
export async function syncAllP12RecordsOnce(
  pool: pg.Pool,
): Promise<{ ran: boolean; studentsSynced: number }> {
  const marker = await pool.query<{ key: string }>(
    'SELECT key FROM app_settings WHERE key = $1',
    [ONE_TIME_SYNC_KEY],
  );
  if (marker.rows.length > 0) {
    return { ran: false, studentsSynced: 0 };
  }

  const studentsRes = await pool.query<{ student_id: string }>(
    `SELECT DISTINCT student_id FROM enrolled_courses
     UNION
     SELECT DISTINCT student_id FROM academic_results WHERE deleted_at IS NULL`,
  );

  for (const row of studentsRes.rows) {
    await syncAllEnrolledCoursesForStudent(pool, row.student_id);
    await syncAllResultCaMarksForStudent(pool, row.student_id);
  }

  await pool.query(
    `INSERT INTO app_settings (key, value)
     VALUES ($1, 'true'::jsonb)
     ON CONFLICT (key) DO NOTHING`,
    [ONE_TIME_SYNC_KEY],
  );

  return { ran: true, studentsSynced: studentsRes.rows.length };
}

