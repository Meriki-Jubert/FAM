-- Phase 10a: AI Providers, encrypted API keys, usage limits, study notes, and private companion chats.
-- All earlier migrations (001-012) remain untouched.

CREATE TABLE IF NOT EXISTS ai_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL CHECK (provider_type IN ('gemini', 'huggingface', 'groq', 'openrouter')),
  model TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  key_last4 TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  supports_vision BOOLEAN NOT NULL DEFAULT FALSE,
  priority INTEGER NOT NULL DEFAULT 100,
  last_test_status TEXT CHECK (last_test_status IN ('ok', 'error') OR last_test_status IS NULL),
  last_test_message TEXT,
  last_tested_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_providers_enabled_priority
  ON ai_providers (is_enabled DESC, priority ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS ai_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  daily_message_limit INTEGER NOT NULL DEFAULT 30 CHECK (daily_message_limit >= 1 AND daily_message_limit <= 500),
  env_gemini_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  env_gemini_model TEXT NOT NULL DEFAULT 'gemini-helium',
  env_gemini_priority INTEGER NOT NULL DEFAULT 900,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ai_settings (id, daily_message_limit, env_gemini_enabled, env_gemini_model, env_gemini_priority)
VALUES (1, 30, TRUE, 'gemini-helium', 900)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_user_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  notice_acknowledged_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_usage_daily (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date_key TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  pdf_read_count INTEGER NOT NULL DEFAULT 0 CHECK (pdf_read_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, date_key)
);

CREATE TABLE IF NOT EXISTS ai_study_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  stored_filename TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  sha256_hash TEXT NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 0,
  extracted_text TEXT NOT NULL DEFAULT '',
  char_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_study_notes_student
  ON ai_study_notes (student_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('student', 'parent')),
  title TEXT NOT NULL,
  tutor_mode TEXT CHECK (tutor_mode IN ('teach', 'guide', 'show') OR tutor_mode IS NULL),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_user
  ON ai_conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('user', 'assistant')),
  content TEXT NOT NULL,
  tutor_mode TEXT CHECK (tutor_mode IN ('teach', 'guide', 'show') OR tutor_mode IS NULL),
  has_image BOOLEAN NOT NULL DEFAULT FALSE,
  note_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider_name TEXT,
  provider_type TEXT,
  model TEXT,
  used_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  is_ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation
  ON ai_messages (conversation_id, created_at ASC);
