CREATE TABLE IF NOT EXISTS platform.managed_apps (
    id text PRIMARY KEY,
    dealer_id text NOT NULL REFERENCES platform.accounts(id),
    name text NOT NULL,
    config text NOT NULL DEFAULT '{}',
    version bigint NOT NULL DEFAULT 1,
    disabled bigint NOT NULL DEFAULT 0,
    deleted_at bigint NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS managed_apps_dealer ON platform.managed_apps(dealer_id);
