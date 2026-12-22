-- Dashboard backfill scans newest to oldest by (request_time DESC, id) and publishes the covered range as covered_from.
-- backfill_target is the projector version the cursor belongs to; the old id cursor is no longer used.
ALTER TABLE business_archive.security_audit_dashboard_state
  ADD COLUMN backfill_target int NOT NULL DEFAULT 0,
  ADD COLUMN backfill_cursor_time timestamptz,
  ADD COLUMN backfill_cursor_id text,
  ADD COLUMN covered_from timestamptz;
UPDATE business_archive.security_audit_dashboard_state SET backfill_cursor = NULL;
