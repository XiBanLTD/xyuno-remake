-- Retention cleanup selects audit records with NOT EXISTS over risk_reviews by audit_record_id. The only index that
-- starts with it is the unique key (tenant_id, audit_record_id, account_id, direction), which needs a skip scan
-- (PostgreSQL 18 only) and costs one index search per tenant per record.
CREATE INDEX risk_reviews_audit_record ON business_archive.risk_reviews (audit_record_id);
