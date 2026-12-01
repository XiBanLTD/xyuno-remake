-- Retain the original query target while dense windows are split and traversed.
ALTER TABLE business_archive.security_audit_settings ADD COLUMN window_target_end timestamptz;
UPDATE business_archive.security_audit_settings SET window_target_end=window_end WHERE window_end IS NOT NULL;
