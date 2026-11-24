CREATE TABLE IF NOT EXISTS platform.service_connections (
    id uuid PRIMARY KEY,
    environment text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('business-to-client','client-to-business')),
    state jsonb NOT NULL,
    UNIQUE (environment,direction)
);
CREATE TABLE IF NOT EXISTS platform.service_connection_requests (
    actor text NOT NULL,
    environment text NOT NULL,
    kind text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response jsonb NOT NULL,
    PRIMARY KEY (actor,environment,kind,request_key)
);
CREATE TABLE IF NOT EXISTS platform.service_connection_agents (
    node_id text PRIMARY KEY,
    seen_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS platform.service_connection_denials (
    at timestamptz NOT NULL DEFAULT now(),
    actor text NOT NULL,
    method text NOT NULL
);
