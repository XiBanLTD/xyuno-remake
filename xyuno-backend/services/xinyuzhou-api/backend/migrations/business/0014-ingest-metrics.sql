-- Statistics posted by Client. Replace metrics are stored once under node '*'; node_sum metrics keep one
-- row per verified Client node and are added when read. Day values are kept 60 days, minute values 7 days.
CREATE TABLE business_archive.metric_values (
    metric text NOT NULL,
    metric_version integer NOT NULL,
    tenant_id text NOT NULL,
    grain text NOT NULL CHECK (grain IN ('minute','day')),
    period_start timestamptz NOT NULL,
    node_id text NOT NULL,
    value numeric,
    status text NOT NULL CHECK (status IN ('provisional','final')),
    fact_watermark timestamptz NOT NULL,
    revision bigint NOT NULL CHECK (revision >= 0),
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (metric, metric_version, tenant_id, grain, period_start, node_id)
);
CREATE INDEX metric_values_recent ON business_archive.metric_values(metric, tenant_id, grain, period_start DESC);
CREATE INDEX metric_values_expiry ON business_archive.metric_values(grain, period_start);
-- Delivery progress of each Client data stream, shown on the data-access page.
CREATE TABLE business_archive.ingest_checkpoints (
    stream text PRIMARY KEY,
    acked_through_seq bigint NOT NULL,
    acked_through_occurred_at timestamptz,
    pending integer NOT NULL,
    blocked integer NOT NULL,
    oldest_pending_at timestamptz,
    client_node text,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
