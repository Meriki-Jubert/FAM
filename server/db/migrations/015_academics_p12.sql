-- Phase 12: Academics (Student Academic Profile, Active Terms, Enrolled Courses, CA Tracking,
-- Cross-Semester Resit/Carry-Over metadata, and Cached AI Academic Outlooks).
-- Additive migration only. Does not modify migrations 001..014 or any existing data.

CREATE TABLE IF NOT EXISTS student_academic_profiles (
  student_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  institution VARCHAR(160),
  faculty VARCHAR(160),
  department VARCHAR(160),
  program_level VARCHAR(64),
  specialization VARCHAR(160),
  academic_goals TEXT,
  academic_year VARCHAR(32),
  semester VARCHAR(40) CHECK (semester IS NULL OR semester IN ('First Semester', 'Second Semester')),
  term_start_date DATE,
  term_end_date DATE,
  holiday_mode_override VARCHAR(10) NOT NULL DEFAULT 'auto'
    CHECK (holiday_mode_override IN ('auto', 'on', 'off')),
  holiday_kind_override VARCHAR(20)
    CHECK (holiday_kind_override IS NULL OR holiday_kind_override IN ('sem1_to_sem2', 'end_of_year')),
  set_by_role VARCHAR(16) NOT NULL DEFAULT 'student'
    CHECK (set_by_role IN ('student', 'admin')),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (term_end_date IS NULL OR term_start_date IS NULL OR term_end_date >= term_start_date)
);

CREATE TABLE IF NOT EXISTS enrolled_courses (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  academic_year VARCHAR(32) NOT NULL,
  semester VARCHAR(40) NOT NULL CHECK (semester IN ('First Semester', 'Second Semester')),
  course_code VARCHAR(32) NOT NULL,
  course_name VARCHAR(160) NOT NULL,
  credit_value NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (credit_value >= 0 AND credit_value <= 30),
  enrollment_type VARCHAR(16) NOT NULL DEFAULT 'regular'
    CHECK (enrollment_type IN ('regular', 'resit', 'carry_over')),
  origin_semester_label VARCHAR(80),
  ca_mark NUMERIC(8, 2) CHECK (ca_mark IS NULL OR ca_mark >= 0),
  ca_max_mark NUMERIC(8, 2) NOT NULL DEFAULT 30 CHECK (ca_max_mark > 0 AND ca_max_mark <= 100),
  ca_notes TEXT,
  ca_updated_at TIMESTAMPTZ,
  source VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'pdf')),
  is_upcoming_preview BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, academic_year, semester, course_code)
);

CREATE INDEX IF NOT EXISTS idx_enrolled_courses_student_term
  ON enrolled_courses (student_id, academic_year, semester, is_upcoming_preview);

CREATE INDEX IF NOT EXISTS idx_enrolled_courses_student_code
  ON enrolled_courses (student_id, course_code);

CREATE TABLE IF NOT EXISTS enrolled_course_ca_history (
  id UUID PRIMARY KEY,
  enrolled_course_id UUID NOT NULL REFERENCES enrolled_courses(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  previous_ca_mark NUMERIC(8, 2),
  new_ca_mark NUMERIC(8, 2),
  ca_max_mark NUMERIC(8, 2) NOT NULL,
  note TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_enrolled_course_ca_history_course
  ON enrolled_course_ca_history (enrolled_course_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_academic_outlooks (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope VARCHAR(32) NOT NULL
    CHECK (scope IN ('term_outlook', 'sem2_prep', 'end_of_year_review', 'parent_brief')),
  input_fingerprint VARCHAR(64) NOT NULL,
  payload_json JSONB NOT NULL,
  sources_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  used_ai BOOLEAN NOT NULL DEFAULT FALSE,
  provider_name VARCHAR(80),
  provider_type VARCHAR(32),
  model VARCHAR(120),
  used_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, scope)
);

CREATE INDEX IF NOT EXISTS idx_ai_academic_outlooks_student
  ON ai_academic_outlooks (student_id, scope);

ALTER TABLE resit_statuses
  ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'resit'
    CHECK (kind IN ('resit', 'carry_over')),
  ADD COLUMN IF NOT EXISTS target_semester VARCHAR(40);
