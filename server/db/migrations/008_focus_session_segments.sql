-- Phase 5.1: Track exact active focus segments so paused time never counts
-- toward time-of-day badges (Night Owl 8pm-2am, Early Bird 4am-8am).
-- Additive only. Does not modify existing tables or data.

CREATE TABLE IF NOT EXISTS focus_session_segments (
  id UUID PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES focus_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (end_reason IN ('manual_pause', 'manual_stop', 'checkin_timeout', 'auto_3h')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_focus_session_segments_session
  ON focus_session_segments (session_id, started_at ASC);

CREATE INDEX IF NOT EXISTS idx_focus_session_segments_student
  ON focus_session_segments (student_id, started_at DESC);

-- Ensure any session that is currently running when this migration applies
-- has an open segment starting from its last_resumed_at timestamp.
INSERT INTO focus_session_segments (id, session_id, student_id, started_at, ended_at, end_reason)
SELECT gen_random_uuid(), s.id, s.student_id, s.last_resumed_at, NULL, NULL
FROM focus_sessions s
WHERE s.status = 'running'
  AND s.deleted_at IS NULL
  AND s.last_resumed_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM focus_session_segments seg
    WHERE seg.session_id = s.id AND seg.ended_at IS NULL
  );
