-- Phase 7: Tool Centre (sandboxed HTML/ZIP tools, approval workflow, versions/rollback, per-student storage)
-- Additive migration only. Does not modify 001..009 or any existing data.

CREATE TABLE IF NOT EXISTS tools (
  id UUID PRIMARY KEY,
  slug VARCHAR(100) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category VARCHAR(40) NOT NULL CHECK (
    category IN ('study', 'math', 'science', 'language', 'planning', 'other')
  ),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approval_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (
    approval_status IN ('pending', 'approved', 'rejected')
  ),
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  active_version_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tool_versions (
  id UUID PRIMARY KEY,
  tool_id UUID NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  package_type VARCHAR(10) NOT NULL CHECK (package_type IN ('html', 'zip')),
  entry_file VARCHAR(255) NOT NULL,
  storage_dir_name UUID NOT NULL UNIQUE,
  original_filename VARCHAR(255) NOT NULL,
  file_count INTEGER NOT NULL CHECK (file_count >= 1),
  total_bytes BIGINT NOT NULL CHECK (total_bytes >= 0),
  sha256_hash CHAR(64) NOT NULL,
  manifest JSONB,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approval_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (
    approval_status IN ('pending', 'approved', 'rejected')
  ),
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tool_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_tools_status_category
  ON tools (approval_status, category, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_tool_versions_tool_created
  ON tool_versions (tool_id, version_number DESC);

-- Saved work is keyed by (tool_id, student_id), never by version_id,
-- so updating or rolling back a tool never deletes a student's saved data.
CREATE TABLE IF NOT EXISTS tool_student_storage (
  tool_id UUID NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  byte_size INTEGER NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tool_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_tool_student_storage_student
  ON tool_student_storage (student_id, updated_at DESC);
