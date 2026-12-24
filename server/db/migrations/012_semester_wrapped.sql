-- Phase 9: Semester Wrapped (admin-configured semester start/end dates per student)
-- Additive migration only. Does not modify 001..011 or any existing data.

CREATE TABLE IF NOT EXISTS semester_wrapped_periods (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label VARCHAR(120) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  academic_year VARCHAR(32),
  semester_name VARCHAR(64),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_wrapped_periods_student_dates
  ON semester_wrapped_periods (student_id, end_date DESC, start_date DESC);
