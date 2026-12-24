import crypto from 'node:crypto';
import type pg from 'pg';
import { normalizeEarnsCreditMap } from '../gpa/gpaEngine.js';
import { normalizeGradePointMap } from './flags.js';

export type GradingScaleType = 'numeric' | 'letter';

export interface GradingScaleRecord {
  id: string;
  name: string;
  scaleType: GradingScaleType;
  maxScore: number | null;
  letterGrades: string[];
  gradePoints: Record<string, number>;
  gradeEarnsCredit: Record<string, boolean>;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudentScaleAssignment {
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  gradingScaleId: string | null;
  gradingScaleName: string | null;
  scaleType: GradingScaleType | null;
  maxScore: number | null;
  letterGrades: string[];
  gradePoints: Record<string, number>;
  gradeEarnsCredit: Record<string, boolean>;
  assignedAt: string | null;
}

interface GradingScaleRow {
  id: string;
  name: string;
  scale_type: GradingScaleType;
  max_score: string | null;
  letter_grades: string[];
  grade_points: Record<string, unknown> | null;
  grade_earns_credit: Record<string, unknown> | null;
  description: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapScale(row: GradingScaleRow): GradingScaleRecord {
  return {
    id: row.id,
    name: row.name,
    scaleType: row.scale_type,
    maxScore: row.max_score !== null ? Number(row.max_score) : null,
    letterGrades: Array.isArray(row.letter_grades) ? row.letter_grades : [],
    gradePoints: normalizeGradePointMap(row.grade_points),
    gradeEarnsCredit: normalizeEarnsCreditMap(row.grade_earns_credit),
    description: row.description,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listGradingScales(pool: pg.Pool): Promise<GradingScaleRecord[]> {
  const res = await pool.query<GradingScaleRow>(
    `SELECT id, name, scale_type, max_score, letter_grades, grade_points, grade_earns_credit,
            description, created_at, updated_at
     FROM grading_scales
     ORDER BY name ASC`,
  );
  return res.rows.map(mapScale);
}

export async function getGradingScaleById(
  pool: pg.Pool,
  scaleId: string,
): Promise<GradingScaleRecord | null> {
  const res = await pool.query<GradingScaleRow>(
    `SELECT id, name, scale_type, max_score, letter_grades, grade_points, grade_earns_credit,
            description, created_at, updated_at
     FROM grading_scales
     WHERE id = $1
     LIMIT 1`,
    [scaleId],
  );
  return res.rows[0] ? mapScale(res.rows[0]) : null;
}

export async function createGradingScale(
  pool: pg.Pool,
  input: {
    name: string;
    scaleType: GradingScaleType;
    maxScore: number | null;
    letterGrades: string[];
    gradePoints?: Record<string, number>;
    gradeEarnsCredit?: Record<string, boolean>;
    description?: string | null;
    createdBy: string;
  },
): Promise<GradingScaleRecord> {
  const id = crypto.randomUUID();
  const cleanLetters = input.letterGrades
    .map((g) => g.trim().toUpperCase())
    .filter((g) => g.length > 0);
  const cleanPoints = normalizeGradePointMap(input.gradePoints);
  const cleanEarns = normalizeEarnsCreditMap(input.gradeEarnsCredit);
  const res = await pool.query<GradingScaleRow>(
    `INSERT INTO grading_scales
       (id, name, scale_type, max_score, letter_grades, grade_points, grade_earns_credit, description, created_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9)
     RETURNING id, name, scale_type, max_score, letter_grades, grade_points, grade_earns_credit, description, created_at, updated_at`,
    [
      id,
      input.name.trim(),
      input.scaleType,
      input.maxScore,
      JSON.stringify(cleanLetters),
      JSON.stringify(cleanPoints),
      JSON.stringify(cleanEarns),
      input.description?.trim() || null,
      input.createdBy,
    ],
  );
  return mapScale(res.rows[0]);
}

export async function updateGradingScale(
  pool: pg.Pool,
  scaleId: string,
  input: {
    name: string;
    scaleType: GradingScaleType;
    maxScore: number | null;
    letterGrades: string[];
    gradePoints?: Record<string, number>;
    gradeEarnsCredit?: Record<string, boolean>;
    description?: string | null;
  },
): Promise<GradingScaleRecord | null> {
  const cleanLetters = input.letterGrades
    .map((g) => g.trim().toUpperCase())
    .filter((g) => g.length > 0);
  const cleanPoints = normalizeGradePointMap(input.gradePoints);
  const cleanEarns = normalizeEarnsCreditMap(input.gradeEarnsCredit);
  const res = await pool.query<GradingScaleRow>(
    `UPDATE grading_scales
     SET name = $2,
         scale_type = $3,
         max_score = $4,
         letter_grades = $5::jsonb,
         grade_points = $6::jsonb,
         grade_earns_credit = $7::jsonb,
         description = $8,
         updated_at = NOW()
     WHERE id = $1
     RETURNING id, name, scale_type, max_score, letter_grades, grade_points, grade_earns_credit, description, created_at, updated_at`,
    [
      scaleId,
      input.name.trim(),
      input.scaleType,
      input.maxScore,
      JSON.stringify(cleanLetters),
      JSON.stringify(cleanPoints),
      JSON.stringify(cleanEarns),
      input.description?.trim() || null,
    ],
  );
  return res.rows[0] ? mapScale(res.rows[0]) : null;
}

export async function assignGradingScaleToStudent(
  pool: pg.Pool,
  studentId: string,
  gradingScaleId: string,
  assignedBy: string,
): Promise<{ studentId: string; gradingScaleId: string; assignedAt: string }> {
  const res = await pool.query<{ student_id: string; grading_scale_id: string; assigned_at: Date }>(
    `INSERT INTO student_grading_scales (student_id, grading_scale_id, assigned_by, assigned_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (student_id)
     DO UPDATE SET grading_scale_id = EXCLUDED.grading_scale_id,
                   assigned_by = EXCLUDED.assigned_by,
                   assigned_at = NOW()
     RETURNING student_id, grading_scale_id, assigned_at`,
    [studentId, gradingScaleId, assignedBy],
  );
  const row = res.rows[0];
  return {
    studentId: row.student_id,
    gradingScaleId: row.grading_scale_id,
    assignedAt: row.assigned_at.toISOString(),
  };
}

export async function getAssignedScaleForStudent(
  pool: pg.Pool,
  studentId: string,
): Promise<GradingScaleRecord | null> {
  const res = await pool.query<GradingScaleRow>(
    `SELECT g.id, g.name, g.scale_type, g.max_score, g.letter_grades, g.grade_points,
            g.grade_earns_credit, g.description, g.created_at, g.updated_at
     FROM student_grading_scales s
     INNER JOIN grading_scales g ON g.id = s.grading_scale_id
     WHERE s.student_id = $1
     LIMIT 1`,
    [studentId],
  );
  return res.rows[0] ? mapScale(res.rows[0]) : null;
}

export async function listStudentScaleAssignments(pool: pg.Pool): Promise<StudentScaleAssignment[]> {
  const res = await pool.query<{
    student_id: string;
    student_username: string;
    student_display_name: string;
    grading_scale_id: string | null;
    grading_scale_name: string | null;
    scale_type: GradingScaleType | null;
    max_score: string | null;
    letter_grades: string[] | null;
    grade_points: Record<string, unknown> | null;
    grade_earns_credit: Record<string, unknown> | null;
    assigned_at: Date | null;
  }>(
    `SELECT
       u.id AS student_id,
       u.username AS student_username,
       u.display_name AS student_display_name,
       g.id AS grading_scale_id,
       g.name AS grading_scale_name,
       g.scale_type,
       g.max_score,
       g.letter_grades,
       g.grade_points,
       g.grade_earns_credit,
       s.assigned_at
     FROM users u
     LEFT JOIN student_grading_scales s ON s.student_id = u.id
     LEFT JOIN grading_scales g ON g.id = s.grading_scale_id
     WHERE u.role = 'student'
     ORDER BY u.display_name ASC, u.username ASC`,
  );

  return res.rows.map((r) => ({
    studentId: r.student_id,
    studentUsername: r.student_username,
    studentDisplayName: r.student_display_name,
    gradingScaleId: r.grading_scale_id,
    gradingScaleName: r.grading_scale_name,
    scaleType: r.scale_type,
    maxScore: r.max_score !== null ? Number(r.max_score) : null,
    letterGrades: Array.isArray(r.letter_grades) ? r.letter_grades : [],
    gradePoints: normalizeGradePointMap(r.grade_points),
    gradeEarnsCredit: normalizeEarnsCreditMap(r.grade_earns_credit),
    assignedAt: r.assigned_at ? r.assigned_at.toISOString() : null,
  }));
}

export function validateGradeAgainstScale(
  scale: GradingScaleRecord | null,
  input: { mark: number | null; grade: string },
): { ok: true; mark: number | null; grade: string } | { ok: false; error: string } {
  const cleanGrade = input.grade.trim();
  if (!cleanGrade) {
    return { ok: false, error: 'Grade value is required.' };
  }

  if (!scale) {
    if (input.mark !== null && (Number.isNaN(input.mark) || input.mark < 0)) {
      return { ok: false, error: 'Mark must be a non-negative number.' };
    }
    return { ok: true, mark: input.mark, grade: cleanGrade };
  }

  if (scale.scaleType === 'numeric') {
    if (input.mark === null || Number.isNaN(input.mark)) {
      return { ok: false, error: `A numeric mark is required for ${scale.name}.` };
    }
    if (input.mark < 0) {
      return { ok: false, error: 'Mark cannot be negative.' };
    }
    if (scale.maxScore !== null && input.mark > scale.maxScore) {
      return {
        ok: false,
        error: `Mark ${input.mark} exceeds the maximum of ${scale.maxScore} for ${scale.name}.`,
      };
    }
    if (scale.letterGrades.length > 0) {
      const match = scale.letterGrades.find((g) => g.toUpperCase() === cleanGrade.toUpperCase());
      if (!match) {
        return {
          ok: false,
          error: `Grade "${cleanGrade}" is not allowed in ${scale.name}. Allowed: ${scale.letterGrades.join(', ')}.`,
        };
      }
      return { ok: true, mark: input.mark, grade: match };
    }
    return { ok: true, mark: input.mark, grade: cleanGrade };
  }

  // Letter scale
  const match = scale.letterGrades.find((g) => g.toUpperCase() === cleanGrade.toUpperCase());
  if (!match) {
    return {
      ok: false,
      error: `Grade "${cleanGrade}" is not valid for ${scale.name}. Allowed: ${scale.letterGrades.join(', ')}.`,
    };
  }
  if (input.mark !== null) {
    if (Number.isNaN(input.mark) || input.mark < 0) {
      return { ok: false, error: 'Mark must be a non-negative number.' };
    }
    if (scale.maxScore !== null && input.mark > scale.maxScore) {
      return { ok: false, error: `Mark exceeds maximum ${scale.maxScore}.` };
    }
  }
  return { ok: true, mark: input.mark, grade: match };
}
