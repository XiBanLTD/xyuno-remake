-- Security audit dashboard projection: structured index, pending queue and projector state.
-- Historical rows are not backfilled here; the projector backfills by projector_version on first run.
CREATE TABLE business_archive.security_audit_dashboard_index (
  record_id text PRIMARY KEY REFERENCES business_archive.security_audit_records(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  projector_version int NOT NULL,
  request_time timestamptz NOT NULL,
  tenant_id text, account_id text,
  visible boolean NOT NULL, r4 boolean NOT NULL, risk_level text,
  source text NOT NULL, manual boolean NOT NULL, work boolean NOT NULL, status_detected boolean NOT NULL,
  stage text, modality text,
  model_id text, model_version text, policy_ref text, policy_version text,
  match_model_id text NOT NULL, match_model_version text NOT NULL, match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  service_code text NOT NULL,
  risk boolean NOT NULL, technical text NOT NULL,
  dims_present text[] NOT NULL, dims_risk text[] NOT NULL,
  labels text[] NOT NULL, categories text[] NOT NULL,
  dim_labels jsonb NOT NULL, dim_categories jsonb NOT NULL,
  invalid_scan_result boolean NOT NULL,
  linked boolean NOT NULL, card_context boolean NOT NULL, conversation boolean NOT NULL, with_content boolean NOT NULL
);
CREATE INDEX security_audit_dashboard_index_time ON business_archive.security_audit_dashboard_index
  (request_time DESC, record_id DESC) WHERE visible;
CREATE INDEX security_audit_dashboard_index_tenant ON business_archive.security_audit_dashboard_index
  (tenant_id, request_time DESC, record_id DESC) WHERE visible;

CREATE TABLE business_archive.security_audit_dashboard_queue (
  record_id text PRIMARY KEY,
  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX security_audit_dashboard_queue_order ON business_archive.security_audit_dashboard_queue (enqueued_at, record_id);

CREATE TABLE business_archive.security_audit_dashboard_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  projector_version int NOT NULL DEFAULT 0,
  backfill_cursor text
);
INSERT INTO business_archive.security_audit_dashboard_state DEFAULT VALUES;

-- Extend the revision bump so dashboard_revision covers every projection input.
CREATE OR REPLACE FUNCTION business_archive.bump_audit_dashboard_revision()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.raw IS DISTINCT FROM OLD.raw OR NEW.labels IS DISTINCT FROM OLD.labels
       OR NEW.scan_result IS DISTINCT FROM OLD.scan_result OR NEW.risk_level IS DISTINCT FROM OLD.risk_level
       OR NEW.reconciled_to IS DISTINCT FROM OLD.reconciled_to
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.account_id IS DISTINCT FROM OLD.account_id
       OR NEW.card_id IS DISTINCT FROM OLD.card_id OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.content IS DISTINCT FROM OLD.content THEN
        NEW.dashboard_revision := OLD.dashboard_revision+1;
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION business_archive.enqueue_audit_dashboard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.dashboard_revision IS DISTINCT FROM OLD.dashboard_revision THEN
    INSERT INTO business_archive.security_audit_dashboard_queue(record_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER enqueue_audit_dashboard AFTER INSERT OR UPDATE ON business_archive.security_audit_records
  FOR EACH ROW EXECUTE FUNCTION business_archive.enqueue_audit_dashboard();
