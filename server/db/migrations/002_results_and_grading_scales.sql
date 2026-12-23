-- FAMS Phase 2 Migration: Results, Versioned PDFs, Grading Scales, and Grades
-- Preserves all Phase 1 tables, users, sessions, links, and audit logs.

CREATE TABLE IF NOT EXISTS grading_scales (
  id UUID PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  scale_type VARCHAR(16) NOT NULL CHECK (scale_type IN ('numeric', 'letter')),
  max_score NUMERIC(8, 2) CHECK (max_score IS NULL OR max_score > 0),
  letter_grades JSONB NOT NULL DEFAULT '[]'::jsonb,
  description TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS student_grading_scales (
  student_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  grading_scale_id UUID NOT NULL REFERENCES grading_scales(id) ON DELETE RESTRICT,
  assigned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_grading_scales_scale ON student_grading_scales (grading_scale_id);

CREATE TABLE IF NOT EXISTS academic_results (
  id UUID PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  institution VARCHAR(160) NOT NULL,
  academic_year VARCHAR(32) NOT NULL,
  semester VARCHAR(40) NOT NULL,
  grading_scale_id UUID REFERENCES grading_scales(id) ON DELETE SET NULL,
  current_document_id UUID,
  status VARCHAR(16) NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified')),
  verified_at TIMESTAMPTZ,
  verified_by UUID REFERENCES users(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_academic_results_student ON academic_results (student_id);
CREATE INDEX IF NOT EXISTS idx_academic_results_year ON academic_results (academic_year);
CREATE INDEX IF NOT EXISTS idx_academic_results_semester ON academic_results (semester);
CREATE INDEX IF NOT EXISTS idx_academic_results_status ON academic_results (status);
CREATE INDEX IF NOT EXISTS idx_academic_results_deleted ON academic_results (deleted_at);

CREATE TABLE IF NOT EXISTS result_documents (
  id UUID PRIMARY KEY,
  result_id UUID NOT NULL REFERENCES academic_results(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  original_filename VARCHAR(255) NOT NULL,
  stored_filename VARCHAR(128) NOT NULL UNIQUE,
  mime_type VARCHAR(64) NOT NULL DEFAULT 'application/pdf',
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 10485760),
  sha256_hash CHAR(64) NOT NULL,
  version_number INTEGER NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  replaced_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_result_documents_result ON result_documents (result_id);
CREATE INDEX IF NOT EXISTS idx_result_documents_student ON result_documents (student_id);
CREATE INDEX IF NOT EXISTS idx_result_documents_sha256 ON result_documents (sha256_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_result_documents_active_duplicate
  ON result_documents (student_id, sha256_hash)
  WHERE is_active = TRUE AND deleted_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_academic_results_current_document'
  ) THEN
    ALTER TABLE academic_results
      ADD CONSTRAINT fk_academic_results_current_document
      FOREIGN KEY (current_document_id) REFERENCES result_documents(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS result_grades (
  id UUID PRIMARY KEY,
  result_id UUID NOT NULL REFERENCES academic_results(id) ON DELETE CASCADE,
  course_code VARCHAR(32) NOT NULL,
  course_name VARCHAR(160) NOT NULL,
  credit_value NUMERIC(6, 2) NOT NULL CHECK (credit_value >= 0),
  mark NUMERIC(8, 2),
  grade VARCHAR(16) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_result_grades_result ON result_grades (result_id);

-- Seed default grading scales idempotently so admins have ready-to-assign options immediately.
INSERT INTO grading_scales (id, name, scale_type, max_score, letter_grades, description)
VALUES
  (
    '10000000-0000-4000-8000-000000000001',
    'Scale /20',
    'numeric',
    20,
    '[]'::jsonb,
    'Standard numeric scale out of 20.'
  ),
  (
    '10000000-0000-4000-8000-000000000002',
    'Scale /100',
    'numeric',
    100,
    '[]'::jsonb,
    'Percentage numeric scale out of 100.'
  ),
  (
    '10000000-0000-4000-8000-000000000003',
    'Letter Grades (A-F)',
    'letter',
    NULL,
    '["A+","A","A-","B+","B","B-","C+","C","C-","D+","D","F"]'::jsonb,
    'Standard letter grading scale.'
  )
ON CONFLICT (name) DO NOTHING;
