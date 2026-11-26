-- API authorization chosen by the operator for each environment and direction. The communication nodes receive it
-- through the connection configuration; a direction without a row keeps the built-in path allowlist.
CREATE TABLE IF NOT EXISTS platform.service_connection_authorizations (
    environment text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('business-to-client','client-to-business')),
    revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
    apis jsonb NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (environment, direction)
);
