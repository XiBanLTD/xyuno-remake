-- Applied only to a fixed-baseline isolated authority after its own schema migration.
ALTER TABLE product_creators ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0);
ALTER TABLE product_creators ADD COLUMN IF NOT EXISTS attempt_submitted_at timestamptz;
-- Existing history cannot recover old attempts. The current extant row is the first observed round.
UPDATE product_creators SET attempt_submitted_at=created_at WHERE attempt_submitted_at IS NULL;
ALTER TABLE product_creators ALTER COLUMN attempt_submitted_at SET DEFAULT now();
ALTER TABLE product_creators ALTER COLUMN attempt_submitted_at SET NOT NULL;
ALTER TABLE product_reports ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
UPDATE product_reports SET revision=2 WHERE status='resolved' AND revision=1;
ALTER TABLE product_reports ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
