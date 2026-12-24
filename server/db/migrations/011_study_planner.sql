-- Phase 8: Adaptive Study Planner (settings, private daily check-ins, exams/assignments, daily plans, dismissal learning)
-- Additive migration only. Does not modify 001..010 or any existing data.

CREATE TABLE IF NOT EXISTS planner_settings (
  student_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  usual_leave_time CHAR(5) NOT NULL DEFAULT '07:30',
  usual_return_time CHAR(5) NOT NULL DEFAULT '15:30',
  bedtime CHAR(5) NOT NULL DEFAULT '22:00',
  fixed_commitments JSONB NOT NULL DEFAULT '[]'::jsonb,
  relaxation_activities JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS planner_checkins (
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_date DATE NOT NULL,
  is_school_day BOOLEAN NOT NULL DEFAULT TRUE,
  return_time CHAR(5),
  energy VARCHAR(10) NOT NULL CHECK (energy IN ('low', 'ok', 'high')),
  heavy_day BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (student_id, plan_date)
);

CREATE TABLE IF NOT EXISTS planner_deadlines (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code VARCHAR(32) NOT NULL,
  course_name VARCHAR(160) NOT NULL,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('exam', 'assignment')),
  title VARCHAR(180) NOT NULL,
  due_date DATE NOT NULL,
  notes TEXT,
  is_completed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_planner_deadlines_student_due
  ON planner_deadlines (student_id, is_completed, due_date ASC);

CREATE TABLE IF NOT EXISTS planner_day_plans (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_date DATE NOT NULL,
  is_school_day BOOLEAN NOT NULL DEFAULT TRUE,
  cap_minutes INTEGER NOT NULL CHECK (cap_minutes >= 0),
  planned_study_minutes INTEGER NOT NULL CHECK (planned_study_minutes >= 0),
  summary_note TEXT NOT NULL DEFAULT '',
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, plan_date)
);

CREATE TABLE IF NOT EXISTS planner_plan_items (
  id UUID PRIMARY KEY,
  plan_id UUID NOT NULL REFERENCES planner_day_plans(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  item_type VARCHAR(20) NOT NULL CHECK (item_type IN ('rest', 'study', 'break', 'relax')),
  subject_key VARCHAR(120) NOT NULL,
  course_code VARCHAR(32),
  course_name VARCHAR(160),
  credit_value NUMERIC(5,2),
  title VARCHAR(180) NOT NULL,
  start_time CHAR(5) NOT NULL,
  end_time CHAR(5) NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  priority_score NUMERIC(8,2) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'accepted', 'postponed', 'dismissed', 'completed')
  ),
  focus_session_id UUID REFERENCES focus_sessions(id) ON DELETE SET NULL,
  responded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_planner_plan_items_plan
  ON planner_plan_items (plan_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS planner_item_events (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_key VARCHAR(120) NOT NULL,
  item_type VARCHAR(20) NOT NULL CHECK (item_type IN ('rest', 'study', 'break', 'relax')),
  label VARCHAR(180) NOT NULL,
  action VARCHAR(20) NOT NULL CHECK (action IN ('accepted', 'postponed', 'dismissed', 'reset')),
  plan_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_planner_item_events_lookup
  ON planner_item_events (student_id, subject_key, created_at DESC);
