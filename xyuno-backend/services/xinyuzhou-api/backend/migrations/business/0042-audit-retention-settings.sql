-- Retention periods changed by superadmins on the audit settings page; one row, revision CAS, one record per revision.
-- NULL days mean the settings are not initialized yet; the first read writes the environment defaults as revision 0.
CREATE TABLE business_archive.security_audit_retention_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    audit_days integer CHECK (audit_days BETWEEN 1 AND 3650),
    moderation_request_days integer CHECK (moderation_request_days BETWEEN 1 AND 3650),
    revision integer NOT NULL DEFAULT 0,
    updated_by text,
    updated_at timestamptz,
    CHECK ((audit_days IS NULL) = (moderation_request_days IS NULL))
);
INSERT INTO business_archive.security_audit_retention_settings DEFAULT VALUES;
CREATE TABLE business_archive.security_audit_retention_revisions (
    revision integer PRIMARY KEY,
    audit_days integer NOT NULL,
    moderation_request_days integer NOT NULL,
    previous_audit_days integer,
    previous_moderation_request_days integer,
    actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
