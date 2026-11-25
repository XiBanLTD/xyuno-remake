-- Each Client deployment has its own database and is enrolled as one communication node.
-- The receiving node supplies the verified sender, so commands for a case return to the
-- Client that owns it. Cases received before node routing have no row until assigned.
CREATE TABLE business_archive.case_client_nodes (
    domain text NOT NULL,
    case_id text NOT NULL,
    client_node text NOT NULL CHECK (client_node ~ '^[A-Za-z0-9_.:-]{1,160}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (domain,case_id)
);
CREATE INDEX case_client_nodes_node ON business_archive.case_client_nodes(client_node);
