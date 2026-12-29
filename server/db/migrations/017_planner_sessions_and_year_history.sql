-- Phase 14: AI Session Study Planner & Past Academic Year History
-- Additive migration only. Does not modify 001..016 or delete any existing data.

-- 1. Planner routine & session preferences
ALTER TABLE planner_settings
  ADD COLUMN IF NOT EXISTS wake_time CHAR(5) NOT NULL DEFAULT '06:30',
  ADD COLUMN IF NOT EXISTS weekday_school_hours JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS meals JSONB NOT NULL DEFAULT '[{"id":"breakfast","label":"Breakfast","startTime":"07:00","endTime":"07:30"},{"id":"lunch","label":"Lunch","startTime":"13:00","endTime":"13:45"},{"id":"dinner","label":"Dinner","startTime":"19:30","endTime":"20:15"}]'::jsonb,
  ADD COLUMN IF NOT EXISTS preferred_sessions JSONB NOT NULL DEFAULT '["morning","afternoon","night"]'::jsonb,
  ADD COLUMN IF NOT EXISTS session_windows JSONB NOT NULL DEFAULT '{"morning":{"startTime":"07:00","endTime":"12:00"},"afternoon":{"startTime":"12:00","endTime":"18:00"},"night":{"startTime":"18:00","endTime":"22:30"}}'::jsonb,
  ADD COLUMN IF NOT EXISTS preferred_block_minutes INTEGER NOT NULL DEFAULT 50 CHECK (preferred_block_minutes BETWEEN 25 AND 90);

-- 2. Planner day types & AI schedule metadata
ALTER TABLE planner_checkins
  ADD COLUMN IF NOT EXISTS day_type VARCHAR(20)
    CHECK (day_type IS NULL OR day_type IN ('school_day', 'free_day', 'weekend', 'holiday'));

UPDATE planner_checkins
SET day_type = CASE WHEN is_school_day THEN 'school_day' ELSE 'free_day' END
WHERE day_type IS NULL;

ALTER TABLE planner_day_plans
  ADD COLUMN IF NOT EXISTS day_type VARCHAR(20) NOT NULL DEFAULT 'school_day'
    CHECK (day_type IN ('school_day', 'free_day', 'weekend', 'holiday')),
  ADD COLUMN IF NOT EXISTS plan_source VARCHAR(16) NOT NULL DEFAULT 'rules'
    CHECK (plan_source IN ('ai', 'rules')),
  ADD COLUMN IF NOT EXISTS last_instruction TEXT;

UPDATE planner_day_plans
SET day_type = CASE WHEN is_school_day THEN 'school_day' ELSE 'free_day' END
WHERE day_type = 'school_day' AND is_school_day = FALSE;

ALTER TABLE planner_plan_items
  ADD COLUMN IF NOT EXISTS session_period VARCHAR(16)
    CHECK (session_period IS NULL OR session_period IN ('morning', 'afternoon', 'night'));

-- 3. Expand ai_result_cache.kind to allow 'planner_schedule'
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class cls ON cls.oid = con.conrelid
    WHERE cls.relname = 'ai_result_cache'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE ai_result_cache DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE ai_result_cache
  ADD CONSTRAINT ai_result_cache_kind_check
    CHECK (kind IN ('planner_insights', 'timetable_read', 'planner_schedule'));

-- 4. Per-academic-year level & department history table + safe backfill
CREATE TABLE IF NOT EXISTS student_academic_year_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  academic_year VARCHAR(32) NOT NULL,
  institution VARCHAR(160),
  faculty VARCHAR(160),
  department VARCHAR(160),
  program_level VARCHAR(64),
  specialization VARCHAR(160),
  source VARCHAR(16) NOT NULL DEFAULT 'backfill'
    CHECK (source IN ('current', 'manual', 'backfill')),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, academic_year)
);

CREATE INDEX IF NOT EXISTS idx_student_academic_year_history_lookup
  ON student_academic_year_history (student_id, academic_year);

-- Backfill historical academic years from existing profile + results/courses/wrapped records
WITH candidate_years AS (
  SELECT student_id, TRIM(academic_year) AS academic_year
  FROM academic_results
  WHERE deleted_at IS NULL AND academic_year IS NOT NULL AND TRIM(academic_year) <> ''
  UNION
  SELECT student_id, TRIM(academic_year) AS academic_year
  FROM enrolled_courses
  WHERE academic_year IS NOT NULL AND TRIM(academic_year) <> ''
  UNION
  SELECT student_id, TRIM(academic_year) AS academic_year
  FROM semester_wrapped_periods
  WHERE academic_year IS NOT NULL AND TRIM(academic_year) <> ''
  UNION
  SELECT student_id, TRIM(academic_year) AS academic_year
  FROM student_academic_profiles
  WHERE academic_year IS NOT NULL AND TRIM(academic_year) <> ''
),
parsed AS (
  SELECT
    cy.student_id,
    CASE
      WHEN cy.academic_year ~ '^(19|20)\d{2}/(19|20)\d{2}$' THEN cy.academic_year
      WHEN cy.academic_year ~ '^(19|20)\d{2}-(19|20)\d{2}$' THEN REPLACE(cy.academic_year, '-', '/')
      WHEN cy.academic_year ~ '^(19|20)\d{2}$' THEN cy.academic_year || '/' || ((cy.academic_year::int + 1)::text)
      ELSE cy.academic_year
    END AS norm_year,
    p.institution,
    p.faculty,
    p.department,
    p.program_level,
    p.specialization,
    CASE
      WHEN p.academic_year ~ '^(19|20)\d{2}' THEN SUBSTRING(p.academic_year FROM '^(?:19|20)\d{2}')::int
      ELSE NULL
    END AS current_start_year,
    CASE
      WHEN cy.academic_year ~ '^(19|20)\d{2}' THEN SUBSTRING(cy.academic_year FROM '^(?:19|20)\d{2}')::int
      ELSE NULL
    END AS target_start_year
  FROM candidate_years cy
  JOIN student_academic_profiles p ON p.student_id = cy.student_id
)
INSERT INTO student_academic_year_history (
  student_id,
  academic_year,
  institution,
  faculty,
  department,
  program_level,
  specialization,
  source
)
SELECT DISTINCT ON (student_id, norm_year)
  student_id,
  norm_year,
  institution,
  faculty,
  department,
  CASE
    WHEN program_level IS NULL OR TRIM(program_level) = '' THEN NULL
    WHEN current_start_year IS NULL OR target_start_year IS NULL OR current_start_year = target_start_year THEN program_level
    WHEN TRIM(program_level) ~ '^(?:level\s*)?([1-9]\d{2})$' THEN
      CASE
        WHEN program_level ~* '^level\s+' THEN
          'Level ' || GREATEST(100, ((REGEXP_REPLACE(TRIM(program_level), '^.*(\d{3})$', '\1'))::int - (current_start_year - target_start_year) * 100))::text
        ELSE
          GREATEST(100, ((REGEXP_REPLACE(TRIM(program_level), '^.*(\d{3})$', '\1'))::int - (current_start_year - target_start_year) * 100))::text
      END
    WHEN TRIM(program_level) ~* '^year\s*(\d+)$' THEN
      'Year ' || GREATEST(1, ((REGEXP_REPLACE(TRIM(program_level), '^.*?(\d+)$', '\1'))::int - (current_start_year - target_start_year)))::text
    ELSE program_level
  END AS computed_level,
  specialization,
  CASE
    WHEN current_start_year IS NOT NULL AND target_start_year IS NOT NULL AND current_start_year = target_start_year THEN 'current'
    ELSE 'backfill'
  END AS source
FROM parsed
WHERE norm_year IS NOT NULL AND norm_year <> ''
ON CONFLICT (student_id, academic_year) DO NOTHING;
