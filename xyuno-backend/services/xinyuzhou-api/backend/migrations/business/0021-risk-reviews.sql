CREATE TABLE IF NOT EXISTS business_archive.risk_reviews (
    id text PRIMARY KEY,
    audit_record_id text NOT NULL,
    tenant_id text NOT NULL,
    account_id text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('input', 'output', 'card')),
    state text NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'confirmed', 'dismissed')),
    revision integer NOT NULL DEFAULT 0,
    reason text,
    reviewer_id text,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, audit_record_id, account_id, direction)
);

CREATE INDEX IF NOT EXISTS risk_reviews_account
    ON business_archive.risk_reviews (tenant_id, account_id, created_at DESC, id);
