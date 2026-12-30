-- Additive migration: Android-app-only notifications, per-user preferences, and delivery/sync state.
-- Does NOT alter migrations 001..019 or the existing web bell `notifications` table.

CREATE TABLE IF NOT EXISTS app_notification_events (
  id UUID PRIMARY KEY,
  recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(64) NOT NULL,
  channel VARCHAR(32) NOT NULL CHECK (
    channel IN ('study_alarms', 'results', 'parent_activity', 'achievements', 'deadlines', 'system')
  ),
  dedupe_key VARCHAR(220) NOT NULL,
  group_key VARCHAR(120),
  title VARCHAR(200) NOT NULL,
  message VARCHAR(500) NOT NULL,
  lock_screen_title VARCHAR(160) NOT NULL,
  lock_screen_message VARCHAR(240) NOT NULL,
  target_tab VARCHAR(32) NOT NULL DEFAULT 'home',
  related_student_id UUID REFERENCES users(id) ON DELETE SET NULL,
  related_result_id UUID REFERENCES academic_results(id) ON DELETE SET NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_app_notif_events_recipient_created
  ON app_notification_events (recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_app_notif_events_recipient_unread
  ON app_notification_events (recipient_user_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_app_notif_events_recipient_undelivered
  ON app_notification_events (recipient_user_id, delivered_at, created_at DESC)
  WHERE delivered_at IS NULL;

CREATE TABLE IF NOT EXISTS app_notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  study_alarms_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  results_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  parent_activity_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  achievements_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  deadlines_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  system_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_start CHAR(5) NOT NULL DEFAULT '22:00',
  quiet_end CHAR(5) NOT NULL DEFAULT '06:00',
  alarm_sound_mode VARCHAR(16) NOT NULL DEFAULT 'notification'
    CHECK (alarm_sound_mode IN ('notification', 'alarm')),
  daily_study_summary_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  instant_mode_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_notification_sync_state (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_sync_at TIMESTAMPTZ,
  daily_date_key CHAR(10),
  daily_non_alarm_pushed INTEGER NOT NULL DEFAULT 0 CHECK (daily_non_alarm_pushed >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
