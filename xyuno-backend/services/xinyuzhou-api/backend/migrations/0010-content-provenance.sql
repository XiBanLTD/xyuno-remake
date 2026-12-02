CREATE TABLE content_provenance_records (
 id text PRIMARY KEY, tenant_id text NOT NULL, account_id text NOT NULL, job_id text NOT NULL, step_name text NOT NULL,
 conversation_id text, request_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 content_type text NOT NULL DEFAULT 'text', content text NOT NULL, content_hash text NOT NULL,
 metadata jsonb NOT NULL, producer_name text NOT NULL, algorithm_name text NOT NULL, model text NOT NULL, configuration_status text NOT NULL,
 UNIQUE(job_id,step_name)
);
CREATE INDEX content_provenance_tenant_created ON content_provenance_records(tenant_id,created_at DESC,id);
CREATE INDEX content_provenance_hash ON content_provenance_records(content_hash);
