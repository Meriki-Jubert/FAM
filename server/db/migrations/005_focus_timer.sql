-- Phase 4: Focus Timer (server-authoritative timestamps, one active timer per student, goals, custom courses)
-- Additive only. Does not modify existing tables or data.

CREATE TABLE IF NOT EXISTS focus_courses (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  course_name TEXT NOT NULL,
  credit_value NUMERIC(6,2) NOT NULL DEFAULT 0,
  semester_label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, course_code)
);

CREATE INDEX IF NOT EXISTS idx_focus_courses_student
  ON focus_courses (student_id, course_code);

CREATE TABLE IF NOT EXISTS focus_goals (
  student_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily_target_minutes INTEGER NOT NULL DEFAULT 120 CHECK (daily_target_minutes >= 10 AND daily_target_minutes <= 720),
  weekly_target_minutes INTEGER NOT NULL DEFAULT 600 CHECK (weekly_target_minutes >= 30 AND weekly_target_minutes <= 5040),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS focus_sessions (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  course_name TEXT NOT NULL,
  credit_value NUMERIC(6,2) NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('result', 'custom')),
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed')),
  started_at TIMESTAMPTZ NOT NULL,
  last_resumed_at TIMESTAMPTZ,
  accumulated_seconds INTEGER NOT NULL DEFAULT 0 CHECK (accumulated_seconds >= 0 AND accumulated_seconds <= 10800),
  last_checkin_at TIMESTAMPTZ,
  checkin_prompted_at TIMESTAMPTZ,
  pause_reason TEXT CHECK (pause_reason IN ('manual', 'checkin_timeout')),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (end_reason IN ('manual', 'auto_3h')),
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0 AND duration_seconds <= 10800),
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce strictly one active timer (running or paused) per student in PostgreSQL.
CREATE UNIQUE INDEX IF NOT EXISTS idx_focus_sessions_one_active_per_student
  ON focus_sessions (student_id)
  WHERE status IN ('running', 'paused') AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_focus_sessions_student_started
  ON focus_sessions (student_id, started_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_focus_sessions_running
  ON focus_sessions (status)
  WHERE status = 'running' AND deleted_at IS NULL;
