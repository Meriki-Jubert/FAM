-- Phase 4 enhancement: configurable max weekly suggested study hours (default 21h)
-- and per-student excluded courses for study suggestions (e.g. Sports).
-- Additive only. Does not modify existing tables or data.

INSERT INTO app_settings (key, value)
VALUES ('max_weekly_study_hours', '21'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS focus_excluded_courses (
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (student_id, course_code)
);

CREATE INDEX IF NOT EXISTS idx_focus_excluded_courses_student
  ON focus_excluded_courses (student_id);
