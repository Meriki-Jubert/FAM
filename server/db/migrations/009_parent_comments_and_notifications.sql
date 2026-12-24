-- Phase 6: Parent comments on results (with student replies) and in-app notifications.
-- Additive only. Does not modify existing tables or data.

CREATE TABLE IF NOT EXISTS result_comments (
  id UUID PRIMARY KEY,
  result_id UUID NOT NULL REFERENCES academic_results(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_comment_id UUID REFERENCES result_comments(id) ON DELETE CASCADE,
  author_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_role VARCHAR(16) NOT NULL CHECK (author_role IN ('parent', 'student')),
  body TEXT NOT NULL CHECK (char_length(body) >= 1 AND char_length(body) <= 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_result_comments_result_created
  ON result_comments (result_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_result_comments_student_created
  ON result_comments (student_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY,
  recipient_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(40) NOT NULL CHECK (
    event_type IN (
      'result_new',
      'result_verified',
      'comment_new',
      'gpa_change',
      'weekly_target_hit',
      'weekly_target_missed'
    )
  ),
  dedupe_key VARCHAR(160) NOT NULL,
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  target_tab VARCHAR(24),
  related_student_id UUID REFERENCES users(id) ON DELETE SET NULL,
  related_result_id UUID REFERENCES academic_results(id) ON DELETE SET NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON notifications (recipient_user_id, is_read, created_at DESC);
