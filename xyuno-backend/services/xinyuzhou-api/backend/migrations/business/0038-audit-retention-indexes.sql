-- Retention cleanup clears reconciled_to links before deleting audit records, and deletes
-- moderation requests/bindings by age. Without these indexes each batch scans the whole table.
CREATE INDEX security_audit_records_reconciled_to ON business_archive.security_audit_records (reconciled_to)
    WHERE reconciled_to IS NOT NULL;
CREATE INDEX moderation_requests_created ON business_archive.moderation_requests (created_at);
CREATE INDEX moderation_request_bindings_created ON business_archive.moderation_request_bindings (created_at);
