-- Fields the account list shows and filters on, and the statistics the Client pushes on an interval.
-- Every column is optional; the stats revision is independent of the summary revision.
ALTER TABLE business_archive.client_accounts
    ADD COLUMN xiaohongshu_id    text,
    ADD COLUMN is_beta           boolean,
    ADD COLUMN suspension_reason text,
    ADD COLUMN account_revision  integer CHECK (account_revision >= 0),
    ADD COLUMN email             text,
    ADD COLUMN phone             text,
    ADD COLUMN online_ms         bigint CHECK (online_ms >= 0),
    ADD COLUMN last_active_at    timestamptz,
    ADD COLUMN used_data_bytes   bigint CHECK (used_data_bytes >= 0),
    ADD COLUMN stats_revision    bigint CHECK (stats_revision >= 0),
    ADD COLUMN stats_at          timestamptz;
CREATE INDEX client_accounts_tenant_created ON business_archive.client_accounts(tenant_id, created_at DESC, account_id DESC) WHERE NOT deleted;
CREATE INDEX client_accounts_tenant_active ON business_archive.client_accounts(tenant_id, last_active_at DESC NULLS LAST, account_id DESC) WHERE NOT deleted;
