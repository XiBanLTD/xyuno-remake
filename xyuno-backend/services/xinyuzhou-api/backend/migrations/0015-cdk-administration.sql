ALTER TABLE product_cdk
    ADD COLUMN created_by text,
    ADD COLUMN batch_id text,
    ADD COLUMN revoked_at timestamptz,
    ADD COLUMN revoked_by text;

CREATE INDEX product_cdk_created_idx ON product_cdk (created_at DESC, id DESC);
CREATE INDEX product_cdk_tenant_created_idx ON product_cdk (tenant_id, created_at DESC, id DESC);
CREATE INDEX product_cdk_batch_idx ON product_cdk (batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX product_cdk_claims_created_idx ON product_cdk_claims (code_id, created_at DESC, account_id DESC);
