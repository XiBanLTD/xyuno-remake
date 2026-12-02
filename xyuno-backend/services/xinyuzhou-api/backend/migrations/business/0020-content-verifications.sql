CREATE TABLE business_archive.content_verifications (
 id text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 actor_id text NOT NULL, tenant_id text, request_id text NOT NULL, fingerprint text NOT NULL,
 file_name text NOT NULL,file_size integer NOT NULL,mime_type text NOT NULL,file_hash text NOT NULL,
 status text NOT NULL CHECK(status IN ('processing','system_error','matched','unmatched','missing_metadata','invalid_file')),
 result jsonb NOT NULL DEFAULT '{}', UNIQUE(actor_id,request_id)
);
CREATE INDEX content_verifications_tenant_created ON business_archive.content_verifications(tenant_id,created_at DESC,id);
