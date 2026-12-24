-- Phase 5: Family League (shared family goal and permanent weekly champion history)
-- Additive only. Does not modify existing tables or data.

CREATE TABLE IF NOT EXISTS league_family_goal (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  weekly_hours_target NUMERIC(6,2) NOT NULL DEFAULT 25 CHECK (weekly_hours_target >= 1 AND weekly_hours_target <= 500),
  reward_text TEXT NOT NULL DEFAULT 'Family movie & treat night',
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO league_family_goal (id, weekly_hours_target, reward_text)
VALUES (1, 25, 'Family movie & treat night')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS league_weekly_champions (
  week_start TEXT PRIMARY KEY,
  week_end TEXT NOT NULL,
  week_label TEXT NOT NULL,
  winner_student_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  winner_names JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_score NUMERIC(6,2) NOT NULL DEFAULT 0,
  is_tie BOOLEAN NOT NULL DEFAULT FALSE,
  breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  finalized_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_league_weekly_champions_week_start
  ON league_weekly_champions (week_start DESC);
