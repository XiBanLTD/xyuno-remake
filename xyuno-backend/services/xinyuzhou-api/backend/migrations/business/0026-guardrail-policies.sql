CREATE TABLE business_archive.guardrail_policy_changes (
    tenant_id text NOT NULL,
    policy_ref text NOT NULL,
    channel text NOT NULL,
    scene text NOT NULL,
    direction text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    mode text NOT NULL CHECK (mode IN ('off', 'observe', 'enforce')),
    timeout_ms integer NOT NULL CHECK (timeout_ms BETWEEN 250 AND 10000),
    requests_per_minute integer NOT NULL CHECK (requests_per_minute BETWEEN 1 AND 10000),
    actor_id text NOT NULL,
    reason text NOT NULL,
    rollback_revision integer,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(tenant_id, policy_ref, channel, scene, direction, revision)
);
CREATE TABLE business_archive.guardrail_policy_rate (
    scope text PRIMARY KEY,
    minute timestamptz NOT NULL,
    requests integer NOT NULL
);
