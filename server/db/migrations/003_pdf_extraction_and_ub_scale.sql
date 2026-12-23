-- FAMS Phase 2.5 Migration: PDF Auto-Read Extraction, CA/Exam Marks, Printed GPA/Credits, and UB /4.0 Scale
-- Preserves all Phase 1 and Phase 2 tables, users, results, PDFs, grades, and audit logs.

ALTER TABLE grading_scales
  ADD COLUMN IF NOT EXISTS grade_points JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE academic_results
  ADD COLUMN IF NOT EXISTS attempted_credits NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS credits_earned NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS printed_gpa NUMERIC(6, 3),
  ADD COLUMN IF NOT EXISTS printed_gpa_text VARCHAR(24),
  ADD COLUMN IF NOT EXISTS extraction_status VARCHAR(24) NOT NULL DEFAULT 'none'
    CHECK (extraction_status IN ('none', 'extracted', 'scanned', 'failed')),
  ADD COLUMN IF NOT EXISTS extraction_source VARCHAR(24),
  ADD COLUMN IF NOT EXISTS extraction_summary JSONB;

ALTER TABLE result_grades
  ADD COLUMN IF NOT EXISTS ca_mark NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS exam_mark NUMERIC(8, 2);

-- Seed University of Buea (UB /4.0) grading scale idempotently.
INSERT INTO grading_scales (id, name, scale_type, max_score, letter_grades, grade_points, description)
VALUES (
  '10000000-0000-4000-8000-000000000004',
  'UB /4.0',
  'letter',
  100,
  '["A","B+","B","C+","C","D+","D","F"]'::jsonb,
  '{"A":4,"B+":3.5,"B":3,"C+":2.5,"C":2,"D+":1.5,"D":1,"F":0}'::jsonb,
  'University of Buea 4.0 grading scale (A=4, B+=3.5, B=3, C+=2.5, C=2, D+=1.5, D=1, F=0).'
)
ON CONFLICT (name) DO UPDATE
SET letter_grades = EXCLUDED.letter_grades,
    grade_points = EXCLUDED.grade_points,
    max_score = COALESCE(grading_scales.max_score, EXCLUDED.max_score),
    description = EXCLUDED.description
WHERE grading_scales.name = 'UB /4.0';
