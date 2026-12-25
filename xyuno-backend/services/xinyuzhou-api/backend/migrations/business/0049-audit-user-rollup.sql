-- Pre-aggregation of the user audit (PG9 design, 3.2), built by the dashboard Rollup_Builder in the transaction that builds the hour.
-- The tables follow the judgement of the user audit (users.ts), not the dashboard's: linked means a non-null account_id and tenant_id, risk is a cloud
-- level of a record that is not a publication review, the stage comes from the service code. They are filled from the audit table by the builder and
-- hold nothing it cannot recreate; a row is read only for an hour the dashboard pre-aggregation also counts as available (marker with the current versions,
-- no change-log row, no queued record), so the tables carry no versions of their own besides the marker column below.
-- Version of the user part of an hour, apart from the dashboard's rollup_version: raising it rebuilds only the user part. Existing markers start at 0
-- and the builder fills the user part of those hours.
ALTER TABLE business_archive.security_audit_dashboard_rollup_hours ADD COLUMN users_rollup_version integer NOT NULL DEFAULT 0;
-- Counts of the records of an hour by what the summary, the trends and the stages of the user audit group by. level 'all' holds every visible record
-- of the hour (tenant_id NULL), level 'tenant' only the linked ones per tenant. pub_status is the status of a publication review
-- (COALESCE(raw->>'status','unknown')) and NULL for every other record.
CREATE TABLE business_archive.security_audit_user_overview (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('all','tenant')),
  tenant_id text,
  r4 boolean NOT NULL, linked boolean NOT NULL,
  service_code text NOT NULL, pub_status text,
  n integer NOT NULL, risk_n integer NOT NULL,
  CHECK ((level = 'all') = (tenant_id IS NULL))
);
CREATE INDEX security_audit_user_overview_hour ON business_archive.security_audit_user_overview (hour, level);
CREATE INDEX security_audit_user_overview_tenant ON business_archive.security_audit_user_overview (tenant_id, hour) WHERE level = 'tenant';
-- One row per linked user, hour and R4 flag: the counts of the user list (users.ts stats), the realtime records that can count as AI hits
-- and the latest record time.
CREATE TABLE business_archive.security_audit_user_hours (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  tenant_id text NOT NULL, account_id text NOT NULL, r4 boolean NOT NULL,
  record_count integer NOT NULL, risk_count integer NOT NULL, cloud_count integer NOT NULL, publication_count integer NOT NULL, rejected_count integer NOT NULL,
  input_count integer NOT NULL, output_count integer NOT NULL, unknown_count integer NOT NULL, realtime_count integer NOT NULL,
  last_time timestamptz NOT NULL,
  PRIMARY KEY (hour, tenant_id, account_id, r4)
);
CREATE INDEX security_audit_user_hours_tenant ON business_archive.security_audit_user_hours (tenant_id, hour);
-- The same per Beijing (Asia/Shanghai) day, rewritten by the builder once the 24 hours of the day have the current user version.
CREATE TABLE business_archive.security_audit_user_days (
  day date NOT NULL,
  tenant_id text NOT NULL, account_id text NOT NULL, r4 boolean NOT NULL,
  record_count integer NOT NULL, risk_count integer NOT NULL, cloud_count integer NOT NULL, publication_count integer NOT NULL, rejected_count integer NOT NULL,
  input_count integer NOT NULL, output_count integer NOT NULL, unknown_count integer NOT NULL, realtime_count integer NOT NULL,
  last_time timestamptz NOT NULL,
  PRIMARY KEY (day, tenant_id, account_id, r4)
);
CREATE INDEX security_audit_user_days_tenant ON business_archive.security_audit_user_days (tenant_id, day);
-- Labels of the linked risk records of a user: how many records of the hour carry the label and the first of them by (request time, id, position of
-- the label in the record's label list, counted from 1), which is the order the direct read meets them in. No key: a label can be any text and must
-- not meet the size limit of a btree entry; the builder writes each (hour, user, label) once.
CREATE TABLE business_archive.security_audit_user_label_hours (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  tenant_id text NOT NULL, account_id text NOT NULL, r4 boolean NOT NULL, label text NOT NULL,
  n integer NOT NULL, first_time timestamptz NOT NULL, first_id text NOT NULL, first_ord integer NOT NULL
);
CREATE INDEX security_audit_user_label_hours_hour ON business_archive.security_audit_user_label_hours (hour);
CREATE INDEX security_audit_user_label_hours_user ON business_archive.security_audit_user_label_hours (tenant_id, account_id, hour);
CREATE TABLE business_archive.security_audit_user_label_days (
  day date NOT NULL,
  tenant_id text NOT NULL, account_id text NOT NULL, r4 boolean NOT NULL, label text NOT NULL,
  n integer NOT NULL, first_time timestamptz NOT NULL, first_id text NOT NULL, first_ord integer NOT NULL
);
CREATE INDEX security_audit_user_label_days_day ON business_archive.security_audit_user_label_days (day);
CREATE INDEX security_audit_user_label_days_user ON business_archive.security_audit_user_label_days (tenant_id, account_id, day);
-- The realtime risk units (realtimeRiskUnit) of the records that count as AI hits, once per hour and user. A unit is a JSON array of ids of any length,
-- so there is no key here either.
CREATE TABLE business_archive.security_audit_user_unit_hours (
  hour timestamptz NOT NULL REFERENCES business_archive.security_audit_dashboard_rollup_hours(hour) ON DELETE CASCADE,
  tenant_id text NOT NULL, account_id text NOT NULL, r4 boolean NOT NULL, unit jsonb NOT NULL
);
CREATE INDEX security_audit_user_unit_hours_hour ON business_archive.security_audit_user_unit_hours (hour);
CREATE INDEX security_audit_user_unit_hours_user ON business_archive.security_audit_user_unit_hours (tenant_id, account_id, hour);
-- Every table is rewritten by the hour or the day, and retention deletes records that make hours rebuild (0046): same autovacuum parameter as there.
ALTER TABLE business_archive.security_audit_user_overview SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_user_hours SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_user_days SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_user_label_hours SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_user_label_days SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_user_unit_hours SET (autovacuum_vacuum_scale_factor = 0.01);
