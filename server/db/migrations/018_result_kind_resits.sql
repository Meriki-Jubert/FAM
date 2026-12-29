-- Part 2 Resits Migration: distinguish regular semester results from resit result slips
-- Additive migration only; never modifies earlier migrations 001..017.

ALTER TABLE academic_results
  ADD COLUMN IF NOT EXISTS result_kind VARCHAR(16) NOT NULL DEFAULT 'regular'
    CHECK (result_kind IN ('regular', 'resit'));

CREATE INDEX IF NOT EXISTS idx_academic_results_kind
  ON academic_results (student_id, result_kind);
