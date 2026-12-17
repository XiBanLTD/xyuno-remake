ALTER TABLE business_archive.security_audit_records
    ADD COLUMN reconciled_to text REFERENCES business_archive.security_audit_records(id);
CREATE INDEX security_audit_records_provider_identity ON business_archive.security_audit_records
    ((raw ->> 'provider'), (raw ->> 'provider_region'), provider_account_id, service_code, detection_request_id)
    WHERE provider_account_id IS NOT NULL;
CREATE INDEX security_audit_records_moderation_correlation ON business_archive.security_audit_records
    ((raw ->> 'moderation_correlation')) WHERE raw ? 'moderation_correlation';
