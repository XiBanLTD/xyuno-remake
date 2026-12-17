CREATE TABLE business_archive.generation_result_outbox (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    case_id text NOT NULL,
    attempt_id text NOT NULL,
    order_revision integer NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (tenant_id, case_id, attempt_id, order_revision)
);

CREATE TABLE business_archive.generation_result_receipts (
    event_id uuid NOT NULL REFERENCES business_archive.generation_result_outbox(event_id),
    node_id text NOT NULL,
    PRIMARY KEY (event_id, node_id)
);

CREATE FUNCTION business_archive.capture_generation_result() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO business_archive.generation_result_outbox(tenant_id, case_id, attempt_id, order_revision)
        VALUES (NEW.tenant_id, NEW.case_id, NEW.attempt_id, NEW.revision);
    RETURN NEW;
END;
$$;

CREATE TRIGGER generation_result_outbox AFTER UPDATE ON business_archive.work_orders
FOR EACH ROW WHEN (NEW.domain='review' AND NEW.source='generation'
    AND (NEW.conclusion IS NOT NULL OR NEW.state='superseded')
    AND (OLD.state IS DISTINCT FROM NEW.state OR OLD.conclusion IS DISTINCT FROM NEW.conclusion))
EXECUTE FUNCTION business_archive.capture_generation_result();
