-- Full per-user data copied from the Client by a background sync, so pages read it locally.
-- A request (a summary post or an operator command) marks the account pending; the sync clears it
-- by recording the moment it started reading, so a request made during the read stays pending.
ALTER TABLE business_archive.client_accounts
    ADD COLUMN detail jsonb,
    ADD COLUMN synced_at timestamptz,
    ADD COLUMN sync_requested_at timestamptz,
    ADD COLUMN sync_next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ADD COLUMN sync_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN sync_error text;
CREATE INDEX client_accounts_sync_due ON business_archive.client_accounts(sync_next_at)
    WHERE NOT deleted AND sync_requested_at IS NOT NULL;
CREATE INDEX client_accounts_sync_stale ON business_archive.client_accounts(synced_at) WHERE NOT deleted;
