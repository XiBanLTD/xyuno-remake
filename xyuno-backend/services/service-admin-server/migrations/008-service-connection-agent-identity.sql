-- Bind online evidence to the certificate actually authenticated by the dedicated mTLS listener.
ALTER TABLE platform.service_connection_agents
    ADD COLUMN IF NOT EXISTS control_fingerprint256 text;
