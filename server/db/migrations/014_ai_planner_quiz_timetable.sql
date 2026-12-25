-- Phase 10b: AI planner extras (caching & topic hints), Quiz Room (notes -> practice quizzes -> weak topics),
-- and Exam Timetable Reader support.
-- Additive migration only. Earlier migrations (001-013) and existing data remain untouched.

ALTER TABLE planner_day_plans
  ADD COLUMN IF NOT EXISTS ai_why_summary TEXT,
  ADD COLUMN IF NOT EXISTS ai_provider_label TEXT;

ALTER TABLE planner_plan_items
  ADD COLUMN IF NOT EXISTS suggested_topic TEXT,
  ADD COLUMN IF NOT EXISTS topic_source TEXT;

CREATE TABLE IF NOT EXISTS ai_result_cache (
  cache_key TEXT PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('planner_insights', 'timetable_read')),
  payload JSONB NOT NULL,
  provider_name TEXT,
  provider_type TEXT,
  model TEXT,
  used_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_result_cache_student_kind
  ON ai_result_cache (student_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS quiz_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('quick', 'timed', 'weak_topics')),
  course_code VARCHAR(32),
  note_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  time_limit_seconds INTEGER,
  questions JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  score INTEGER,
  total_questions INTEGER NOT NULL CHECK (total_questions > 0),
  duration_seconds INTEGER,
  weak_topics JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider_name TEXT,
  provider_type TEXT,
  model TEXT,
  used_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_quiz_sessions_student
  ON quiz_sessions (student_id, started_at DESC);

CREATE TABLE IF NOT EXISTS quiz_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES quiz_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_index INTEGER NOT NULL CHECK (question_index >= 0),
  question_text TEXT NOT NULL,
  topic TEXT NOT NULL,
  course_code VARCHAR(32),
  selected_option INTEGER,
  correct_option INTEGER NOT NULL CHECK (correct_option >= 0 AND correct_option <= 3),
  is_correct BOOLEAN NOT NULL DEFAULT FALSE,
  explanation TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (quiz_id, question_index)
);

CREATE INDEX IF NOT EXISTS idx_quiz_answers_quiz
  ON quiz_answers (quiz_id, question_index ASC);

CREATE TABLE IF NOT EXISTS quiz_weak_topics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code VARCHAR(32) NOT NULL DEFAULT '',
  topic TEXT NOT NULL,
  miss_count INTEGER NOT NULL DEFAULT 1 CHECK (miss_count >= 0),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  last_explanation TEXT,
  last_missed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, course_code, topic)
);

CREATE INDEX IF NOT EXISTS idx_quiz_weak_topics_active
  ON quiz_weak_topics (student_id, resolved_at, miss_count DESC);
