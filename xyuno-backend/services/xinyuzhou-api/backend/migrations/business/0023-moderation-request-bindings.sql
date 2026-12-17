CREATE TABLE business_archive.moderation_request_bindings (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  request_id text NOT NULL,
  binding text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, account_id, request_id)
);
