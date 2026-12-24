import type pg from 'pg';
import { normalizeGradePointMap } from '../results/flags.js';
import { getAppSettings, type RetakePolicy } from '../settings/settings.service.js';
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
  options: { weakThreshold?: number } = {},
): Promise<StudentGpaReport> {
  const settings = await getAppSettings(pool);
  const weakThreshold =
    options.weakThreshold !== undefined &&
    Number.isFinite(options.weakThreshold) &&
    options.weakThreshold >= 0 &&
    options.weakThreshold <= 100
      ? options.weakThreshold
      : settings.weakCourseThreshold;

  const [resultsRes, countRes, resitsRes] = await Promise.all([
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
    pool.query<{ status: string; count: string }>(
      `SELECT status, COUNT(*)::text AS count
       FROM academic_results
       WHERE student_id = $1 AND deleted_at IS NULL
       GROUP BY status`,
      [studentId],
    ),
    pool.query<{
      course_code: string;
      status: ResitStatus;
      note: string | null;
      updated_at: Date;
    }>(
      `SELECT course_code, status, note, updated_at
       FROM resit_statuses
       WHERE student_id = $1`,
      [studentId],
    ),
  ]);

  let verifiedResultCount = 0;
  let unverifiedResultCount = 0;
  for (const row of countRes.rows) {
    if (row.status === 'verified') verifiedResultCount = Number.parseInt(row.count, 10) || 0;
    if (row.status === 'unverified') unverifiedResultCount = Number.parseInt(row.count, 10) || 0;
  }

  const savedResitStatuses: Record<
    string,
    { status: ResitStatus; note: string | null; updatedAt: string | null }
  > = {};
  for (const r of resitsRes.rows) {
    savedResitStatuses[r.course_code.trim().toUpperCase()] = {
      status: r.status,
      note: r.note,
      updatedAt: r.updated_at.toISOString(),
    };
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
    status: ResitStatus;
    note?: string | null;
    updatedBy: string;
  },
): Promise<{
  courseCode: string;
  status: ResitStatus;
  note: string | null;
  updatedAt: string;
}> {
  const code = input.courseCode.trim().toUpperCase();
  const res = await pool.query<{
    course_code: string;
    status: ResitStatus;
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
