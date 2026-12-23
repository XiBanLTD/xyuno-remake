-- Retention deletes whole days of rows from these tables. With the default autovacuum_vacuum_scale_factor (0.2) a large table
-- collects dead tuples for weeks before autovacuum starts; 0.01 starts it after about 1% of the retained rows were deleted.
-- Table-level only: no database-level setting and no other storage parameter is touched.
ALTER TABLE business_archive.security_audit_records SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.moderation_metric_facts SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_dashboard_index SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_dashboard_projection SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.late_audit_links SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.moderation_requests SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.moderation_request_bindings SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_dashboard_queue SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_dashboard_rollup SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_dashboard_rollup_users SET (autovacuum_vacuum_scale_factor = 0.01);
ALTER TABLE business_archive.security_audit_dashboard_rollup_dirty SET (autovacuum_vacuum_scale_factor = 0.01);
