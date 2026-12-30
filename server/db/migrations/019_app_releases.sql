-- Additive migration for Android APK release metadata and distribution.
-- Stores release records pointing to APK files in /app/storage/releases/ and/or GitHub Releases URLs.

CREATE TABLE IF NOT EXISTS app_releases (
  id UUID PRIMARY KEY,
  version_name TEXT NOT NULL CHECK (char_length(version_name) BETWEEN 1 AND 64),
  version_code INTEGER NOT NULL CHECK (version_code >= 1),
  release_notes TEXT,
  github_release_url TEXT,
  stored_filename TEXT,
  original_filename TEXT,
  file_size_bytes BIGINT CHECK (file_size_bytes IS NULL OR file_size_bytes > 0),
  sha256_checksum TEXT CHECK (sha256_checksum IS NULL OR char_length(sha256_checksum) = 64),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_releases_source_required CHECK (
    stored_filename IS NOT NULL OR github_release_url IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_app_releases_active
  ON app_releases (is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_app_releases_version_code
  ON app_releases (version_code DESC, created_at DESC);
