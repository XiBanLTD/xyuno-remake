-- Account summaries posted by the Client servers. They share one Client database, so an account is
-- unique by its Client account ID. Every field except the ID is optional; a missing value stays NULL.
CREATE TABLE business_archive.client_accounts (
    account_id text PRIMARY KEY CHECK (account_id <> ''),
    tenant_id text,
    upstream_user_id text,
    display_name text,
    status text,
    registration_source text,
    created_at timestamptz,
    last_login_at timestamptz,
    revision bigint CHECK (revision >= 0),
    deleted boolean NOT NULL DEFAULT false,
    first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX client_accounts_recent ON business_archive.client_accounts(first_seen_at DESC,account_id DESC) WHERE NOT deleted;
CREATE INDEX client_accounts_tenant_recent ON business_archive.client_accounts(tenant_id,first_seen_at DESC,account_id DESC) WHERE NOT deleted;
