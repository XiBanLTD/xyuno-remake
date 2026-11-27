-- Product-only scoped credentials, compatible with the legacy product authority.
CREATE TABLE IF NOT EXISTS review_ticket_operators (
 id text PRIMARY KEY, tenant_id text NOT NULL CHECK (tenant_id <> ''),
 digest text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, disabled boolean NOT NULL DEFAULT false
);
