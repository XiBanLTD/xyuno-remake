CREATE TABLE business_archive.moderation_monitor_nodes (
    node_id text PRIMARY KEY,
    sampled_at timestamptz NOT NULL,
    metrics jsonb NOT NULL
);
CREATE TABLE business_archive.moderation_provider_calls (
    id uuid PRIMARY KEY,
    node_id text NOT NULL,
    occurred_at timestamptz NOT NULL,
    account_id text NOT NULL,
    region text NOT NULL,
    service_code text NOT NULL,
    action text NOT NULL,
    lane text NOT NULL CHECK (lane IN ('realtime','async_work')),
    data_id text,
    request_id text,
    task_id text,
    duration_ms double precision NOT NULL CHECK (duration_ms >= 0),
    failure_reason text
);
CREATE INDEX moderation_provider_calls_time ON business_archive.moderation_provider_calls(occurred_at);
CREATE TABLE business_archive.moderation_provider_charges (
    account_id text NOT NULL,
    region text NOT NULL,
    service_code text NOT NULL,
    request_id text NOT NULL,
    billed_at timestamptz NOT NULL,
    statement_id text NOT NULL,
    line_id text NOT NULL,
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    amount numeric(24,9) NOT NULL CHECK (amount >= 0),
    PRIMARY KEY(account_id,statement_id,line_id)
);
CREATE INDEX moderation_provider_charges_time ON business_archive.moderation_provider_charges(billed_at);
CREATE INDEX moderation_provider_charges_request ON business_archive.moderation_provider_charges
  (account_id,region,service_code,request_id);
