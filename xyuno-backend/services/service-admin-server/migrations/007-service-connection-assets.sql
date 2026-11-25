-- Public onboarding evidence only. Private keys and service credentials never enter this table.
CREATE TABLE IF NOT EXISTS platform.service_connection_assets (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('diagnostic','certificate','client')),
    environment text NOT NULL,
    node_id text NOT NULL,
    actor text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    state jsonb NOT NULL
);
