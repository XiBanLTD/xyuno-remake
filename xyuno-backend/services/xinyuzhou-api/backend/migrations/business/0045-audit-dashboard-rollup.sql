-- Hourly pre-aggregation of the audit dashboard summary: built-hour markers, per-hour partial statistics, per-hour users and a change log.
-- An hour (UTC) is usable by the summary only while its marker has the current versions and neither the change log nor the pending queue mentions it.
CREATE TABLE business_archive.security_audit_dashboard_rollup_hours (
  hour timestamptz PRIMARY KEY,
  rollup_version integer NOT NULL,
  projector_version integer NOT NULL,
  built_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE business_archive.security_audit_dashboard_rollup (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('tenant','all')),
  tenant_id text,                      -- NULL when level='all'; the record's tenant_id (possibly NULL) when level='tenant'
  r4 boolean NOT NULL, source text NOT NULL,
  match_model_id text NOT NULL, match_model_version text NOT NULL,
  match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  segment text NOT NULL CHECK (segment IN ('input','output','unknown','work','manual')),
  stats jsonb NOT NULL                 -- {"all": {...}, "contentModeration": {...}, ...}: partial statistics per dimension selection
);
CREATE INDEX security_audit_dashboard_rollup_hour ON business_archive.security_audit_dashboard_rollup (level, hour);
CREATE INDEX security_audit_dashboard_rollup_tenant ON business_archive.security_audit_dashboard_rollup (tenant_id, hour) WHERE level = 'tenant';
CREATE TABLE business_archive.security_audit_dashboard_rollup_users (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  tenant_id text NOT NULL, account_id text NOT NULL,
  r4 boolean NOT NULL, source text NOT NULL,
  match_model_id text NOT NULL, match_model_version text NOT NULL,
  match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  views integer NOT NULL               -- bit (dimension selection index * 4 + scenario index): dimension selection 0-5, scenario input/output/unknown/card
);
CREATE INDEX security_audit_dashboard_rollup_users_hour ON business_archive.security_audit_dashboard_rollup_users (hour);
CREATE INDEX security_audit_dashboard_rollup_users_tenant ON business_archive.security_audit_dashboard_rollup_users (tenant_id, hour);
CREATE TABLE business_archive.security_audit_dashboard_rollup_dirty (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hour timestamptz NOT NULL
);
CREATE INDEX security_audit_dashboard_rollup_dirty_hour ON business_archive.security_audit_dashboard_rollup_dirty (hour);
-- Append-only: no row lock, so a rebuild never loses a mark made by a concurrent writer. Retention deletes are marked too:
-- they cascade to the index rows, and the legacy path stops seeing those records.
CREATE FUNCTION business_archive.mark_dashboard_rollup_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT','UPDATE') THEN
    INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour)
    SELECT DISTINCT date_trunc('hour', request_time, 'UTC') FROM new_rows;
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour)
    SELECT DISTINCT date_trunc('hour', request_time, 'UTC') FROM old_rows;
  END IF;
  RETURN NULL;
END $$;
-- One trigger per event: a trigger with transition tables cannot be declared for several events.
CREATE TRIGGER rollup_dirty_insert AFTER INSERT ON business_archive.security_audit_dashboard_index
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION business_archive.mark_dashboard_rollup_dirty();
CREATE TRIGGER rollup_dirty_update AFTER UPDATE ON business_archive.security_audit_dashboard_index
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION business_archive.mark_dashboard_rollup_dirty();
CREATE TRIGGER rollup_dirty_delete AFTER DELETE ON business_archive.security_audit_dashboard_index
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION business_archive.mark_dashboard_rollup_dirty();
-- Hours that already have index rows start out dirty.
INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour)
SELECT DISTINCT date_trunc('hour', request_time, 'UTC') FROM business_archive.security_audit_dashboard_index;
