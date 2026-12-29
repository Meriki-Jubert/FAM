-- Part 1 Integrity Cleanup Migration
-- Additive migration only; never modifies earlier migrations 001..015.

-- 1. Downgrade any verified result shells that have no PDF document AND no exam mark, final mark, or grade.
UPDATE academic_results r
SET status = 'unverified',
    verified_at = NULL,
    verified_by = NULL,
    updated_at = NOW()
WHERE r.deleted_at IS NULL
  AND r.status = 'verified'
  AND r.current_document_id IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM result_grades g
    WHERE g.result_id = r.id
      AND (
        g.exam_mark IS NOT NULL
        OR g.mark IS NOT NULL
        OR BTRIM(g.grade) <> ''
      )
  );

-- 2. Reset any manually marked 'passed' rows in resit_statuses back to 'pending'
--    ('passed' is computed strictly from verified passing attempts that earn credit).
UPDATE resit_statuses
SET status = 'pending',
    updated_at = NOW()
WHERE status = 'passed';

-- Replace the status CHECK constraint so manual 'passed' cannot be stored directly.
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'resit_statuses'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE resit_statuses DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;
END $$;

ALTER TABLE resit_statuses
  DROP CONSTRAINT IF EXISTS resit_statuses_status_check;

ALTER TABLE resit_statuses
  ADD CONSTRAINT resit_statuses_status_check
  CHECK (status IN ('pending', 'registered'));
