CREATE TABLE business_archive.security_audit_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), revision integer NOT NULL DEFAULT 0,
 enabled boolean NOT NULL DEFAULT false, start_at timestamptz NOT NULL DEFAULT now(),
 interval_minutes integer NOT NULL DEFAULT 5 CHECK(interval_minutes BETWEEN 1 AND 1440),
 watermark timestamptz, window_start timestamptz, window_end timestamptz, next_page integer NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'idle', last_error text, last_success_at timestamptz,
 lease_id text, lease_until timestamptz, next_run_at timestamptz NOT NULL DEFAULT now(), updated_by text
);
INSERT INTO business_archive.security_audit_settings(singleton) VALUES(true);
CREATE TABLE business_archive.security_audit_records (
 id text PRIMARY KEY, detection_request_id text NOT NULL, service_code text NOT NULL,
 bailian_request_id text, data_id text, provider_account_id text, request_time timestamptz NOT NULL,
 risk_level text, labels text, suggestion text, content text, scan_result text,
 raw jsonb NOT NULL, account_id text, tenant_id text, card_id text, conversation_id text,
 link_evidence jsonb, first_synced_at timestamptz NOT NULL DEFAULT now(), last_synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_audit_records_time ON business_archive.security_audit_records(request_time DESC,id);
CREATE INDEX security_audit_records_tenant ON business_archive.security_audit_records(tenant_id,request_time DESC);
CREATE INDEX security_audit_records_bailian ON business_archive.security_audit_records(bailian_request_id);
