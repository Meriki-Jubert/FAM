import crypto from 'node:crypto';
import type pg from 'pg';
import { courseCodeMatchKey } from '../results/duplicateCourses.js';
import { normalizeGradePointMap } from '../results/flags.js';
import {
  getAssignedScaleForStudent,
  validateGradeAgainstScale,
} from '../results/gradingScales.service.js';
import {
  findActiveResultByTerm,
  findDuplicateActiveDocument,
  getResultDetail,
  syncResultCaMarksToAcademics,
  verifyResult,
  type AcademicResultDetail,
} from '../results/results.service.js';
import { savePdfToStorage, type StorageHandle } from '../results/storage.js';
import { getAppSettings, type RetakePolicy } from '../settings/settings.service.js';
import { normalizeAcademicYearKey } from '../wrapped/wrappedEngine.js';
import {
  normalizeSelectableYear,
  parseAcademicYearStart,
} from '../academics/academicYearScope.js';
import {
  buildScaleGpaReport,
  normalizeEarnsCreditMap,
  type GpaScaleConfig,
  type ResitStatus,
  type ScaleGpaReport,
  type VerifiedGradeInput,
  type VerifiedSemesterInput,
} from './gpaEngine.js';

export interface StudentGpaReport {
  studentId: string;
  retakePolicy: RetakePolicy;
  defaultWeakCourseThreshold: number;
  weakCourseThreshold: number;
  verifiedResultCount: number;
  unverifiedResultCount: number;
  reports: ScaleGpaReport[];
}

export async function getStudentGpaReport(
  pool: pg.Pool,
  studentId: string,
  options: { weakThreshold?: number; maxAcademicYear?: string } = {},
): Promise<StudentGpaReport> {
  const settings = await getAppSettings(pool);
  const weakThreshold =
    options.weakThreshold !== undefined &&
    Number.isFinite(options.weakThreshold) &&
    options.weakThreshold >= 0 &&
    options.weakThreshold <= 100
      ? options.weakThreshold
      : settings.weakCourseThreshold;

  const maxYearStart = parseAcademicYearStart(normalizeSelectableYear(options.maxAcademicYear));
  const withinMaxYear = (yr: string | null | undefined): boolean => {
    if (maxYearStart === null) return true;
    const s = parseAcademicYearStart(yr);
    return s !== null && s <= maxYearStart;
  };

  const [rawResultsRes, countRes, resitsRes, rawEnrolledRes] = await Promise.all([
    pool.query<{
      id: string;
      institution: string;
      academic_year: string;
      semester: string;
      verified_at: Date | null;
      created_at: Date;
      printed_gpa: string | null;
      printed_gpa_text: string | null;
      credits_earned: string | null;
      attempted_credits: string | null;
      result_kind: 'regular' | 'resit' | null;
      scale_id: string | null;
      scale_name: string | null;
      scale_type: 'numeric' | 'letter' | null;
      scale_max_score: string | null;
      scale_letter_grades: string[] | null;
      scale_grade_points: Record<string, unknown> | null;
      scale_grade_earns_credit: Record<string, unknown> | null;
    }>(
      `SELECT
         r.id,
         r.institution,
         r.academic_year,
         r.semester,
         r.verified_at,
         r.created_at,
         r.printed_gpa,
         r.printed_gpa_text,
         r.credits_earned,
         r.attempted_credits,
         r.result_kind,
         COALESCE(assigned_g.id, snap_g.id) AS scale_id,
         COALESCE(assigned_g.name, snap_g.name) AS scale_name,
         COALESCE(assigned_g.scale_type, snap_g.scale_type) AS scale_type,
         COALESCE(assigned_g.max_score, snap_g.max_score) AS scale_max_score,
         COALESCE(assigned_g.letter_grades, snap_g.letter_grades) AS scale_letter_grades,
         COALESCE(assigned_g.grade_points, snap_g.grade_points) AS scale_grade_points,
         COALESCE(assigned_g.grade_earns_credit, snap_g.grade_earns_credit) AS scale_grade_earns_credit
       FROM academic_results r
       LEFT JOIN grading_scales snap_g ON snap_g.id = r.grading_scale_id
       LEFT JOIN student_grading_scales sgs ON sgs.student_id = r.student_id
       LEFT JOIN grading_scales assigned_g ON assigned_g.id = sgs.grading_scale_id
       WHERE r.student_id = $1
         AND r.deleted_at IS NULL
         AND r.status = 'verified'
       ORDER BY r.created_at ASC`,
      [studentId],
    ),
    pool.query<{ status: string; academic_year: string }>(
      `SELECT status, academic_year
       FROM academic_results
       WHERE student_id = $1 AND deleted_at IS NULL`,
      [studentId],
    ),
    pool.query<{
      course_code: string;
      status: ResitStatus;
      kind: 'resit' | 'carry_over' | null;
      note: string | null;
      updated_at: Date;
    }>(
      `SELECT course_code, status, kind, note, updated_at
       FROM resit_statuses
       WHERE student_id = $1`,
      [studentId],
    ),
    pool.query<{
      course_code: string;
      academic_year: string;
      enrollment_type: 'regular' | 'resit' | 'carry_over';
    }>(
      `SELECT course_code, academic_year, enrollment_type
       FROM enrolled_courses
       WHERE student_id = $1 AND enrollment_type IN ('resit', 'carry_over')
       ORDER BY updated_at ASC`,
      [studentId],
    ),
  ]);

  const resultsRes = {
    rows: rawResultsRes.rows.filter((r) => withinMaxYear(r.academic_year)),
  };

  let verifiedResultCount = 0;
  let unverifiedResultCount = 0;
  for (const row of countRes.rows) {
    if (!withinMaxYear(row.academic_year)) continue;
    if (row.status === 'verified') verifiedResultCount += 1;
    if (row.status === 'unverified') unverifiedResultCount += 1;
  }

  const savedResitStatuses: Record<
    string,
    {
      status: ResitStatus;
      kind?: 'resit' | 'carry_over';
      note: string | null;
      updatedAt: string | null;
    }
  > = {};
  for (const r of resitsRes.rows) {
    savedResitStatuses[r.course_code.trim().toUpperCase()] = {
      status: r.status,
      kind: r.kind === 'carry_over' ? 'carry_over' : 'resit',
      note: r.note,
      updatedAt: r.updated_at.toISOString(),
    };
  }

  const enrollmentKindByCourse: Record<string, 'resit' | 'carry_over'> = {};
  for (const row of rawEnrolledRes.rows) {
    if (!withinMaxYear(row.academic_year)) continue;
    if (row.enrollment_type === 'carry_over' || row.enrollment_type === 'resit') {
      enrollmentKindByCourse[row.course_code.trim().toUpperCase()] = row.enrollment_type;
    }
  }

  if (resultsRes.rows.length === 0) {
    return {
      studentId,
      retakePolicy: settings.retakePolicy,
      defaultWeakCourseThreshold: settings.weakCourseThreshold,
      weakCourseThreshold: weakThreshold,
      verifiedResultCount,
      unverifiedResultCount,
      reports: [],
    };
  }

  const resultIds = resultsRes.rows.map((r) => r.id);
  const gradesRes = await pool.query<{
    result_id: string;
    course_code: string;
    course_name: string;
    credit_value: string;
    ca_mark: string | null;
    exam_mark: string | null;
    mark: string | null;
    grade: string;
    created_at: Date;
  }>(
    `SELECT result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, created_at
     FROM result_grades
     WHERE result_id = ANY($1::uuid[])
     ORDER BY sort_order ASC, course_code ASC, created_at ASC`,
    [resultIds],
  );

  const gradesByResult = new Map<string, VerifiedGradeInput[]>();
  const metaByResult = new Map(resultsRes.rows.map((r) => [r.id, r]));
  for (const g of gradesRes.rows) {
    const meta = metaByResult.get(g.result_id);
    if (!meta) continue;
    const arr = gradesByResult.get(g.result_id) ?? [];
    arr.push({
      resultId: g.result_id,
      institution: meta.institution,
      academicYear: meta.academic_year,
      semester: meta.semester,
      verifiedAt: meta.verified_at ? meta.verified_at.toISOString() : null,
      createdAt: g.created_at.toISOString(),
      courseCode: g.course_code,
      courseName: g.course_name,
      creditValue: Number(g.credit_value),
      caMark: g.ca_mark !== null ? Number(g.ca_mark) : null,
      examMark: g.exam_mark !== null ? Number(g.exam_mark) : null,
      mark: g.mark !== null ? Number(g.mark) : null,
      grade: g.grade,
    });
    gradesByResult.set(g.result_id, arr);
  }

  // Group verified semesters strictly per grading scale so incompatible scales are never mixed.
  const grouped = new Map<string, { scale: GpaScaleConfig; semesters: VerifiedSemesterInput[] }>();
  for (const r of resultsRes.rows) {
    const scaleKey = r.scale_id ?? 'unassigned';
    let group = grouped.get(scaleKey);
    if (!group) {
      group = {
        scale: {
          id: r.scale_id,
          name: r.scale_name ?? 'Unassigned scale',
          scaleType: r.scale_type ?? 'letter',
          maxScore: r.scale_max_score !== null ? Number(r.scale_max_score) : null,
          letterGrades: Array.isArray(r.scale_letter_grades) ? r.scale_letter_grades : [],
          gradePoints: normalizeGradePointMap(r.scale_grade_points),
          gradeEarnsCredit: normalizeEarnsCreditMap(r.scale_grade_earns_credit),
        },
        semesters: [],
      };
      grouped.set(scaleKey, group);
    }

    group.semesters.push({
      resultId: r.id,
      institution: r.institution,
      academicYear: r.academic_year,
      semester: r.semester,
      verifiedAt: r.verified_at ? r.verified_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
      printedGpa: r.printed_gpa !== null ? Number(r.printed_gpa) : null,
      printedGpaText: r.printed_gpa_text,
      printedCreditsEarned: r.credits_earned !== null ? Number(r.credits_earned) : null,
      printedAttemptedCredits: r.attempted_credits !== null ? Number(r.attempted_credits) : null,
      resultKind: r.result_kind === 'resit' ? 'resit' : 'regular',
      grades: gradesByResult.get(r.id) ?? [],
    });
  }

  const reports = Array.from(grouped.values()).map((g) =>
    buildScaleGpaReport({
      scale: g.scale,
      semesters: g.semesters,
      retakePolicy: settings.retakePolicy,
      weakCourseThreshold: weakThreshold,
      savedResitStatuses,
      enrollmentKindByCourse,
    }),
  );

  return {
    studentId,
    retakePolicy: settings.retakePolicy,
    defaultWeakCourseThreshold: settings.weakCourseThreshold,
    weakCourseThreshold: weakThreshold,
    verifiedResultCount,
    unverifiedResultCount,
    reports,
  };
}

export async function upsertResitStatus(
  pool: pg.Pool,
  input: {
    studentId: string;
    courseCode: string;
    status: 'pending' | 'registered';
    note?: string | null;
    updatedBy: string;
  },
): Promise<{
  courseCode: string;
  status: 'pending' | 'registered';
  note: string | null;
  updatedAt: string;
}> {
  const code = input.courseCode.trim().toUpperCase();
  const res = await pool.query<{
    course_code: string;
    status: 'pending' | 'registered';
    note: string | null;
    updated_at: Date;
  }>(
    `INSERT INTO resit_statuses (student_id, course_code, status, note, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (student_id, course_code)
     DO UPDATE SET status = EXCLUDED.status,
                   note = EXCLUDED.note,
                   updated_by = EXCLUDED.updated_by,
                   updated_at = NOW()
     RETURNING course_code, status, note, updated_at`,
    [input.studentId, code, input.status, input.note?.trim() || null, input.updatedBy],
  );
  const row = res.rows[0];
  return {
    courseCode: row.course_code,
    status: row.status,
    note: row.note,
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface RecordResitResultInput {
  studentId: string;
  actorUserId: string;
  courseCode: string;
  courseName?: string | null;
  creditValue?: number | null;
  attemptType: 'resit' | 'carry_over';
  academicYear: string;
  semester: 'First Semester' | 'Second Semester';
  institution?: string | null;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  note?: string | null;
  verifyNow?: boolean;
  pdf?: {
    buffer: Buffer;
    originalFilename: string;
    sha256Hash: string;
    sizeBytes: number;
  } | null;
}

export type RecordResitResultOutcome =
  | {
      ok: true;
      resultId: string;
      courseCode: string;
      academicYear: string;
      semester: 'First Semester' | 'Second Semester';
      attemptType: 'resit' | 'carry_over';
      verified: boolean;
      wasVerifiedExisting: boolean;
      documentId: string | null;
      gpaBefore: number | null;
      gpaAfter: number | null;
      result: AcademicResultDetail | null;
      report: StudentGpaReport;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
    };

export async function recordResitResult(
  pool: pg.Pool,
  storage: StorageHandle | null | undefined,
  input: RecordResitResultInput,
): Promise<RecordResitResultOutcome> {
  const courseCode = input.courseCode.trim().toUpperCase();
  const normYear = normalizeAcademicYearKey(input.academicYear) ?? input.academicYear.trim();
  const semester = input.semester;
  const verifyNow = input.verifyNow !== false;

  if (!normYear) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Academic year is required (for example, 2025/2026).',
    };
  }

  if (input.pdf) {
    if (!storage) {
      return {
        ok: false,
        status: 500,
        code: 'STORAGE_UNAVAILABLE',
        error: 'Document storage is unavailable.',
      };
    }
    const dup = await findDuplicateActiveDocument(pool, input.studentId, input.pdf.sha256Hash);
    if (dup) {
      return {
        ok: false,
        status: 409,
        code: 'DUPLICATE_PDF',
        error: `This exact PDF was already uploaded for ${dup.institution} (${dup.academicYear}, ${dup.semester}).`,
      };
    }
  }

  const [beforeReport, scale, defaultsRes] = await Promise.all([
    getStudentGpaReport(pool, input.studentId),
    getAssignedScaleForStudent(pool, input.studentId),
    pool.query<{
      course_name: string | null;
      credit_value: string | null;
      institution: string | null;
    }>(
      `SELECT
         COALESCE(
           (SELECT g.course_name
            FROM result_grades g
            JOIN academic_results r ON r.id = g.result_id
            WHERE r.student_id = $1 AND r.deleted_at IS NULL
              AND UPPER(REPLACE(g.course_code, ' ', '')) = $2
            ORDER BY r.created_at DESC
            LIMIT 1),
           (SELECT ec.course_name
            FROM enrolled_courses ec
            WHERE ec.student_id = $1
              AND UPPER(REPLACE(ec.course_code, ' ', '')) = $2
            ORDER BY ec.updated_at DESC
            LIMIT 1)
         ) AS course_name,
         COALESCE(
           (SELECT g.credit_value::text
            FROM result_grades g
            JOIN academic_results r ON r.id = g.result_id
            WHERE r.student_id = $1 AND r.deleted_at IS NULL
              AND UPPER(REPLACE(g.course_code, ' ', '')) = $2
            ORDER BY r.created_at DESC
            LIMIT 1),
           (SELECT ec.credit_value::text
            FROM enrolled_courses ec
            WHERE ec.student_id = $1
              AND UPPER(REPLACE(ec.course_code, ' ', '')) = $2
            ORDER BY ec.updated_at DESC
            LIMIT 1)
         ) AS credit_value,
         COALESCE(
           (SELECT p.institution
            FROM student_academic_profiles p
            WHERE p.student_id = $1),
           (SELECT r.institution
            FROM academic_results r
            WHERE r.student_id = $1 AND r.deleted_at IS NULL
            ORDER BY r.created_at DESC
            LIMIT 1)
         ) AS institution`,
      [input.studentId, courseCodeMatchKey(courseCode)],
    ),
  ]);

  const scaleCheck = validateGradeAgainstScale(scale, {
    mark: input.mark,
    grade: input.grade,
  });
  if (!scaleCheck.ok) {
    return {
      ok: false,
      status: 400,
      code: 'SCALE_VALIDATION_ERROR',
      error: scaleCheck.error,
    };
  }

  const defaults = defaultsRes.rows[0];
  const resolvedCourseName = input.courseName?.trim() || defaults?.course_name?.trim() || courseCode;
  const resolvedCreditValue =
    input.creditValue !== undefined && input.creditValue !== null && Number.isFinite(input.creditValue)
      ? input.creditValue
      : defaults?.credit_value !== null && defaults?.credit_value !== undefined
        ? Number(defaults.credit_value)
        : 0;
  const resolvedInstitution =
    input.institution?.trim() || defaults?.institution?.trim() || 'University';

  let savedStoredFilename: string | null = null;
  if (input.pdf && storage) {
    const savedFile = await savePdfToStorage(storage, input.pdf.buffer);
    savedStoredFilename = savedFile.storedFilename;
  }

  const targetResultKind: 'regular' | 'resit' = input.attemptType === 'resit' ? 'resit' : 'regular';
  const existingTermResult = await findActiveResultByTerm(pool, input.studentId, normYear, semester, {
    resultKind: targetResultKind,
  });

  let resultId = existingTermResult?.id ?? '';
  let wasVerifiedExisting = false;
  let newDocumentId: string | null = null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (existingTermResult) {
      const lockRes = await client.query<{
        status: 'unverified' | 'verified';
        current_document_id: string | null;
      }>(
        `SELECT status, current_document_id
         FROM academic_results
         WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE`,
        [existingTermResult.id],
      );
      const locked = lockRes.rows[0];
      if (!locked) {
        await client.query('ROLLBACK');
        return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Target term result not found.' };
      }
      wasVerifiedExisting = locked.status === 'verified';
      resultId = existingTermResult.id;

      const gradesInTerm = await client.query<{
        id: string;
        course_code: string;
        exam_mark: string | null;
        mark: string | null;
        grade: string;
        sort_order: number;
      }>(
        `SELECT id, course_code, exam_mark, mark, grade, sort_order
         FROM result_grades
         WHERE result_id = $1
         ORDER BY sort_order ASC, created_at ASC`,
        [resultId],
      );

      const targetKey = courseCodeMatchKey(courseCode);
      const matchedRow = gradesInTerm.rows.find((r) => courseCodeMatchKey(r.course_code) === targetKey);
      const nextOrder = gradesInTerm.rows.reduce((max, r) => Math.max(max, r.sort_order + 1), 0);

      if (matchedRow) {
        const isPlaceholder =
          matchedRow.exam_mark === null &&
          matchedRow.mark === null &&
          matchedRow.grade.trim() === '';
        if (!isPlaceholder) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            status: 409,
            code: 'DUPLICATE_COURSE',
            error: `${normYear} · ${semester} already has a graded attempt for ${courseCode}. Select the retake semester or academic year so prior attempt history stays preserved.`,
          };
        }
        await client.query(
          `UPDATE result_grades
           SET course_name = $2,
               credit_value = $3,
               ca_mark = $4,
               exam_mark = $5,
               mark = $6,
               grade = $7,
               updated_at = NOW()
           WHERE id = $1`,
          [
            matchedRow.id,
            resolvedCourseName,
            resolvedCreditValue,
            input.caMark,
            input.examMark,
            scaleCheck.mark,
            scaleCheck.grade,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO result_grades
             (id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            crypto.randomUUID(),
            resultId,
            courseCode,
            resolvedCourseName,
            resolvedCreditValue,
            input.caMark,
            input.examMark,
            scaleCheck.mark,
            scaleCheck.grade,
            nextOrder,
          ],
        );
      }

      if (input.pdf && savedStoredFilename) {
        newDocumentId = crypto.randomUUID();
        const maxVerRes = await client.query<{ max_ver: number }>(
          'SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM result_documents WHERE result_id = $1',
          [resultId],
        );
        const nextVer = (Number(maxVerRes.rows[0]?.max_ver) || 0) + 1;
        await client.query(
          `UPDATE result_documents
           SET is_active = FALSE, replaced_at = NOW()
           WHERE result_id = $1 AND is_active = TRUE AND deleted_at IS NULL`,
          [resultId],
        );
        await client.query(
          `INSERT INTO result_documents
             (id, result_id, student_id, uploaded_by, original_filename, stored_filename,
              mime_type, file_size_bytes, sha256_hash, version_number, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $7, $8, $9, TRUE)`,
          [
            newDocumentId,
            resultId,
            input.studentId,
            input.actorUserId,
            input.pdf.originalFilename,
            savedStoredFilename,
            input.pdf.sizeBytes,
            input.pdf.sha256Hash,
            nextVer,
          ],
        );
        await client.query(
          `UPDATE academic_results
           SET current_document_id = $2,
               status = 'unverified',
               verified_at = NULL,
               verified_by = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [resultId, newDocumentId],
        );
      } else {
        await client.query(
          `UPDATE academic_results
           SET status = 'unverified', verified_at = NULL, verified_by = NULL, updated_at = NOW()
           WHERE id = $1`,
          [resultId],
        );
      }
    } else {
      resultId = crypto.randomUUID();
      await client.query(
        `INSERT INTO academic_results
           (id, student_id, institution, academic_year, semester, grading_scale_id, result_kind, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'unverified')`,
        [
          resultId,
          input.studentId,
          resolvedInstitution,
          normYear,
          semester,
          scale?.id ?? null,
          targetResultKind,
        ],
      );

      if (input.pdf && savedStoredFilename) {
        newDocumentId = crypto.randomUUID();
        await client.query(
          `INSERT INTO result_documents
             (id, result_id, student_id, uploaded_by, original_filename, stored_filename,
              mime_type, file_size_bytes, sha256_hash, version_number, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $7, $8, 1, TRUE)`,
          [
            newDocumentId,
            resultId,
            input.studentId,
            input.actorUserId,
            input.pdf.originalFilename,
            savedStoredFilename,
            input.pdf.sizeBytes,
            input.pdf.sha256Hash,
          ],
        );
        await client.query(
          'UPDATE academic_results SET current_document_id = $2 WHERE id = $1',
          [resultId, newDocumentId],
        );
      }

      await client.query(
        `INSERT INTO result_grades
           (id, result_id, course_code, course_name, credit_value, ca_mark, exam_mark, mark, grade, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0)`,
        [
          crypto.randomUUID(),
          resultId,
          courseCode,
          resolvedCourseName,
          resolvedCreditValue,
          input.caMark,
          input.examMark,
          scaleCheck.mark,
          scaleCheck.grade,
        ],
      );
    }

    await client.query(
      `INSERT INTO resit_statuses (student_id, course_code, status, kind, target_semester, note, updated_by, updated_at)
       VALUES ($1, $2, 'registered', $3, $4, $5, $6, NOW())
       ON CONFLICT (student_id, course_code)
       DO UPDATE SET kind = EXCLUDED.kind,
                     target_semester = EXCLUDED.target_semester,
                     note = COALESCE(EXCLUDED.note, resit_statuses.note),
                     updated_by = EXCLUDED.updated_by,
                     updated_at = NOW()`,
      [
        input.studentId,
        courseCode,
        input.attemptType,
        semester,
        input.note?.trim() || null,
        input.actorUserId,
      ],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (input.caMark !== null) {
    await syncResultCaMarksToAcademics(
      pool,
      input.studentId,
      normYear,
      semester,
      [{ courseCode, caMark: input.caMark }],
      input.actorUserId,
      { forceOverwrite: true, note: 'Synced from resit result entry' },
    );
  }

  let verified = false;
  if (verifyNow) {
    const verifyOutcome = await verifyResult(pool, resultId, input.actorUserId, {
      confirmUnmatchedResits: true,
    });
    if (!verifyOutcome.ok) {
      return {
        ok: false,
        status: verifyOutcome.code === 'DUPLICATE_COURSE' ? 409 : 400,
        code: verifyOutcome.code,
        error: verifyOutcome.error,
      };
    }
    verified = true;
  }

  const [afterReport, updatedDetail] = await Promise.all([
    getStudentGpaReport(pool, input.studentId),
    getResultDetail(pool, resultId),
  ]);

  return {
    ok: true,
    resultId,
    courseCode,
    academicYear: normYear,
    semester,
    attemptType: input.attemptType,
    verified,
    wasVerifiedExisting,
    documentId: newDocumentId,
    gpaBefore: beforeReport.reports[0]?.cumulativeGpa ?? null,
    gpaAfter: afterReport.reports[0]?.cumulativeGpa ?? null,
    result: updatedDetail,
    report: afterReport,
  };
}
