-- Each lane has its own allocation of the approved upstream account and service limits.
-- Provision the '*' account-wide policies and the enabled service policies before active use.
CREATE TABLE business_archive.moderation_provider_quotas (
    provider_account_id text NOT NULL,
    region text NOT NULL,
    service_code text NOT NULL,
    lane text NOT NULL CHECK (lane IN ('realtime', 'async_work')),
    requests_per_second integer NOT NULL CHECK (requests_per_second > 0),
    concurrency integer NOT NULL CHECK (concurrency > 0),
    queue_capacity integer NOT NULL CHECK (queue_capacity >= 0),
    blocked_until timestamptz NOT NULL DEFAULT '-infinity',
    PRIMARY KEY (provider_account_id, region, service_code, lane)
);

CREATE TABLE business_archive.moderation_provider_tickets (
    ticket uuid PRIMARY KEY,
    provider_account_id text NOT NULL,
    region text NOT NULL,
    service_code text NOT NULL,
    lane text NOT NULL,
    queued_at timestamptz NOT NULL,
    admitted_at timestamptz,
    active boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (provider_account_id, region, service_code, lane)
        REFERENCES business_archive.moderation_provider_quotas
);

CREATE INDEX moderation_provider_tickets_scope
    ON business_archive.moderation_provider_tickets (provider_account_id, region, lane, service_code, queued_at);
