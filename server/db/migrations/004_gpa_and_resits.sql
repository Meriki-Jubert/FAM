-- FAMS Phase 3 Migration: GPA Analytics, Grade Credit Rules, Retake Policy, and Resit Tracker
-- Preserves all Phase 1, Phase 2, and Phase 2.5 tables, users, results, PDFs, grades, and audit logs.

ALTER TABLE grading_scales
  ADD COLUMN IF NOT EXISTS grade_earns_credit JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Default "earns credit" rules for University of Buea (UB /4.0):
-- F and D do not earn credit; C and above do; D+ defaults to false (configurable by admin).
UPDATE grading_scales
SET grade_earns_credit = '{"A":true,"B+":true,"B":true,"C+":true,"C":true,"D+":false,"D":false,"F":false}'::jsonb
WHERE name = 'UB /4.0'
  AND grade_earns_credit = '{}'::jsonb;

-- Application-wide academic settings (retake policy, default weak-course threshold).
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO app_settings (key, value)
VALUES
  ('retake_policy', '"all_attempts"'::jsonb),
  ('weak_course_threshold', '50'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Resit status tracker per student and course code.
CREATE TABLE IF NOT EXISTS resit_statuses (
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'registered', 'passed')),
  note TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (student_id, course_code)
);

CREATE INDEX IF NOT EXISTS idx_resit_statuses_student ON resit_statuses (student_id);
