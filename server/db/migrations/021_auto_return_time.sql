-- Additive migration: Phase 5 Android-only Auto Return Time.
-- Does NOT alter migrations 001..020 or any web-only behavior.

-- 1. Student preference on app_notification_preferences (OFF by default)
ALTER TABLE app_notification_preferences
  ADD COLUMN IF NOT EXISTS auto_return_time_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Track whether today's return time came from manual entry or Android auto-detection
--    Existing rows default to 'manual' so auto-return NEVER overwrites them.
ALTER TABLE planner_checkins
  ADD COLUMN IF NOT EXISTS return_time_source VARCHAR(16) NOT NULL DEFAULT 'manual'
    CHECK (return_time_source IN ('manual', 'auto')),
  ADD COLUMN IF NOT EXISTS auto_detected_at TIMESTAMPTZ;
