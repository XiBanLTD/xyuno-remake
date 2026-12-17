CREATE TABLE business_archive.moderation_metric_facts (
    id text PRIMARY KEY,
    occurred_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL,
    tenant_id text,
    account_id text,
    source text NOT NULL,
    scene text,
    channel text,
    direction text,
    attribution text,
    model_id text,
    model_version text,
    policy_ref text,
    policy_version text,
    role_card_version text,
    case_id text,
    attempt_id text,
    turn_key text,
    correlation text,
    object_key text NOT NULL,
    item_key text NOT NULL,
    required boolean NOT NULL,
    risk_level text,
    categories text[] NOT NULL,
    detected boolean NOT NULL,
    suggested_block boolean NOT NULL,
    called boolean,
    duration_ms double precision,
    failure text
);
CREATE INDEX moderation_metric_facts_time ON business_archive.moderation_metric_facts(occurred_at,id);
CREATE INDEX moderation_metric_facts_tenant_time ON business_archive.moderation_metric_facts(tenant_id,occurred_at,id);
CREATE INDEX moderation_metric_facts_case ON business_archive.moderation_metric_facts(tenant_id,case_id,attempt_id);
CREATE INDEX moderation_metric_facts_object ON business_archive.moderation_metric_facts(object_key);

CREATE TABLE business_archive.moderation_gate_observations (
    correlation text PRIMARY KEY,
    observed_at timestamptz NOT NULL
);

CREATE TABLE business_archive.moderation_metric_hourly (
    hour timestamptz NOT NULL,
    scope jsonb NOT NULL,
    records bigint NOT NULL,
    called bigint NOT NULL,
    timeouts bigint NOT NULL,
    rate_limited bigint NOT NULL,
    supplier_unknown bigint NOT NULL,
    unlinked bigint NOT NULL,
    PRIMARY KEY(hour,scope)
);

CREATE FUNCTION business_archive.moderation_metric_categories(raw jsonb, labels text, level text)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    values_to_map text[];
    mapped text[];
    parsed jsonb;
BEGIN
    IF level IS NULL OR level NOT IN ('R1','R2','R3','R4') THEN RETURN '{}'; END IF;
    IF jsonb_typeof(raw->'routing_categories')='array' THEN
        RETURN ARRAY(SELECT DISTINCT category FROM jsonb_array_elements_text(raw->'routing_categories') AS category
          WHERE category IN ('sexual','minor','political','violence','terrorism','self_harm','violence_or_terrorism','other','unmapped') ORDER BY category);
    END IF;
    IF jsonb_typeof(raw->'risk_categories')='array' THEN
        RETURN ARRAY(SELECT DISTINCT category FROM jsonb_array_elements_text(raw->'risk_categories') AS category
          WHERE category IN ('sexual','minor','political','violence','terrorism','self_harm','violence_or_terrorism','other','unmapped') ORDER BY category);
    END IF;
    IF labels IS NULL THEN RETURN ARRAY['unmapped']; END IF;
    IF left(ltrim(labels),1)='[' THEN
        BEGIN
            parsed := labels::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            RETURN ARRAY['unmapped'];
        END;
        SELECT array_agg(COALESCE(CASE WHEN jsonb_typeof(item)='string' THEN item #>> '{}' END,item->>'label',item->>'Label'))
          INTO values_to_map FROM jsonb_array_elements(parsed) item;
    ELSE
        values_to_map := string_to_array(labels,',');
    END IF;
    SELECT array_agg(DISTINCT category ORDER BY category) INTO mapped FROM (
        SELECT CASE
          WHEN value IN ('色情','淫秽','色情淫秽','sexual','porn','pornography') THEN 'sexual'
          WHEN value IN ('未成年人安全','未成年人','未成年','minor','minors','child_safety') THEN 'minor'
          WHEN value IN ('政治敏感','政治','political') THEN 'political'
          WHEN value IN ('暴力血腥','暴力','暴力风险','血腥','violence','violent','gore') THEN 'violence'
          WHEN value IN ('恐怖极端','恐怖主义','极端主义','terrorism','extremism') THEN 'terrorism'
          WHEN value IN ('自伤','自杀','self_harm','self-harm','suicide') THEN 'self_harm'
          WHEN value='暴恐' THEN 'violence_or_terrorism'
          ELSE 'unmapped' END AS category
        FROM (SELECT lower(btrim(value)) value FROM unnest(values_to_map) value) labels
        WHERE value NOT IN ('','nonlabel','none','normal')
    ) normalized;
    RETURN coalesce(mapped,ARRAY['unmapped']);
END
$$;

CREATE FUNCTION business_archive.moderation_metric_profile(r business_archive.security_audit_records)
RETURNS SETOF business_archive.moderation_metric_facts LANGUAGE sql IMMUTABLE AS $$
  SELECT r.id, CASE WHEN p.source='card' AND pg_input_is_valid(r.raw->>'business_occurred_at','timestamptz')
    THEN (r.raw->>'business_occurred_at')::timestamptz ELSE r.request_time END,
    r.first_synced_at, r.tenant_id, r.account_id, p.source,
    coalesce(r.raw->>'scene',CASE WHEN p.source='realtime' THEN 'private_chat' WHEN p.source='card' THEN 'public_work' END),
    r.raw->>'channel', coalesce(r.raw->>'direction',r.link_evidence->>'direction'), r.raw->>'input_attribution',
    r.raw->>'model_id', r.raw->>'model_version', r.raw->>'policy_ref', r.raw->>'policy_version',
    r.raw->>'role_card_version', r.link_evidence->>'case_id', r.link_evidence->>'attempt_id',
    CASE WHEN p.source='realtime' AND r.tenant_id IS NOT NULL AND r.raw->>'request_id' IS NOT NULL
      AND coalesce(r.account_id,r.raw->>'related_account_id') IS NOT NULL
      THEN jsonb_build_array(r.tenant_id,coalesce(r.account_id,r.raw->>'related_account_id'),
        r.conversation_id,coalesce(r.link_evidence->>'message_id',r.raw->>'request_id'))::text END,
    r.raw->>'moderation_correlation',
    CASE
      WHEN p.source='card' AND r.tenant_id IS NOT NULL AND r.link_evidence->>'case_id' IS NOT NULL AND r.link_evidence->>'attempt_id' IS NOT NULL
        THEN jsonb_build_array(r.tenant_id,r.link_evidence->>'case_id',r.link_evidence->>'attempt_id')::text
      WHEN p.source='realtime' AND r.tenant_id IS NOT NULL AND r.raw->>'request_id' IS NOT NULL
        AND coalesce(r.account_id,r.raw->>'related_account_id') IS NOT NULL AND r.raw->>'direction' IN ('input','output')
        THEN jsonb_build_array(r.tenant_id,coalesce(r.account_id,r.raw->>'related_account_id'),r.conversation_id,
          coalesce(r.link_evidence->>'message_id',r.raw->>'request_id'),r.raw->>'direction')::text
      ELSE r.id END,
    coalesce(r.raw->>'item',r.raw->>'input_attribution',r.link_evidence->>'direction',r.id),
    p.source<>'cloud' AND r.raw->>'mode' IS DISTINCT FROM 'off' AND r.raw->>'status' IS DISTINCT FROM 'not_checked',
    p.level, business_archive.moderation_metric_categories(r.raw,r.labels,p.level),
    p.level IS NOT NULL,
    coalesce(coalesce(r.raw->>'provider_suggestion',r.suggestion) IN ('block','reject'),false),
    CASE WHEN jsonb_typeof(r.raw->'detector_called')='boolean' THEN (r.raw->>'detector_called')::boolean END,
    CASE WHEN jsonb_typeof(r.raw->'detection_duration_ms')='number' THEN (r.raw->>'detection_duration_ms')::float8 END,
    r.raw->>'failure_reason'
  FROM LATERAL (SELECT
    CASE r.raw->>'source' WHEN 'realtime_guardrail' THEN 'realtime'
      WHEN 'frozen_work_moderation' THEN 'card' WHEN 'frozen_work_coverage' THEN 'card' ELSE 'cloud' END source,
    CASE WHEN r.raw->>'source' IN ('realtime_guardrail','frozen_work_moderation','frozen_work_coverage') THEN
      CASE WHEN r.raw->>'status'='detected' AND coalesce(r.raw->>'routing_level',r.risk_level) IN ('R0','R1','R2','R3','R4')
        THEN coalesce(r.raw->>'routing_level',r.risk_level) END
    ELSE CASE r.risk_level WHEN 'R0' THEN 'R0' WHEN 'R1' THEN 'R1' WHEN 'R2' THEN 'R2' WHEN 'R3' THEN 'R3' WHEN 'R4' THEN 'R4' END END level
  ) p
  WHERE r.reconciled_to IS NULL AND r.raw->>'excluded_test_data' IS DISTINCT FROM 'true'
    AND r.raw->>'source' IS DISTINCT FROM 'case_moderation_routing'
    AND r.service_code<>'card_publication_review'
$$;

CREATE FUNCTION business_archive.moderation_metric_rollup()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    r business_archive.moderation_metric_facts;
    step integer;
BEGIN
    FOR step IN SELECT unnest(CASE TG_OP WHEN 'INSERT' THEN ARRAY[1] WHEN 'DELETE' THEN ARRAY[-1] ELSE ARRAY[-1,1] END)
    LOOP
        IF step=1 THEN r := NEW; ELSE r := OLD; END IF;
        INSERT INTO business_archive.moderation_metric_hourly AS h
          (hour,scope,records,called,timeouts,rate_limited,supplier_unknown,unlinked)
        VALUES (date_bin('1 hour',r.occurred_at,'2000-01-01+08'::timestamptz),
          jsonb_build_object('tenant_id',r.tenant_id,'source',r.source,'scene',r.scene,'channel',r.channel,
            'model_id',r.model_id,'model_version',r.model_version,'policy_ref',r.policy_ref,
            'policy_version',r.policy_version,'role_card_version',r.role_card_version),
          step,step*(r.called IS TRUE)::integer,step*coalesce(r.failure='moderation_timeout',false)::integer,
          step*coalesce(r.failure='moderation_rate_limited',false)::integer,
          step*(r.called IS NULL)::integer,step*(r.tenant_id IS NULL OR r.account_id IS NULL)::integer)
        ON CONFLICT(hour,scope) DO UPDATE SET records=h.records+EXCLUDED.records,called=h.called+EXCLUDED.called,
          timeouts=h.timeouts+EXCLUDED.timeouts,rate_limited=h.rate_limited+EXCLUDED.rate_limited,
          supplier_unknown=h.supplier_unknown+EXCLUDED.supplier_unknown,unlinked=h.unlinked+EXCLUDED.unlinked;
    END LOOP;
    RETURN NULL;
END
$$;
CREATE TRIGGER moderation_metric_rollup AFTER INSERT OR UPDATE OR DELETE ON business_archive.moderation_metric_facts
  FOR EACH ROW EXECUTE FUNCTION business_archive.moderation_metric_rollup();

CREATE FUNCTION business_archive.moderation_metric_project()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN DELETE FROM business_archive.moderation_metric_facts WHERE id=OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN INSERT INTO business_archive.moderation_metric_facts SELECT * FROM business_archive.moderation_metric_profile(NEW); END IF;
    RETURN NULL;
END
$$;
CREATE TRIGGER moderation_metric_project AFTER INSERT OR UPDATE OR DELETE ON business_archive.security_audit_records
  FOR EACH ROW EXECUTE FUNCTION business_archive.moderation_metric_project();

INSERT INTO business_archive.moderation_metric_facts
SELECT p.* FROM business_archive.security_audit_records r CROSS JOIN LATERAL business_archive.moderation_metric_profile(r) p;

ALTER TABLE business_archive.security_audit_records ADD COLUMN dashboard_revision bigint NOT NULL DEFAULT 1;
CREATE TABLE business_archive.security_audit_dashboard_projection (
    record_id text PRIMARY KEY REFERENCES business_archive.security_audit_records(id) ON DELETE CASCADE,
    revision bigint NOT NULL,
    evidence jsonb NOT NULL
);
CREATE FUNCTION business_archive.bump_audit_dashboard_revision()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.raw IS DISTINCT FROM OLD.raw OR NEW.labels IS DISTINCT FROM OLD.labels
       OR NEW.scan_result IS DISTINCT FROM OLD.scan_result OR NEW.risk_level IS DISTINCT FROM OLD.risk_level THEN
        NEW.dashboard_revision := OLD.dashboard_revision+1;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER bump_audit_dashboard_revision BEFORE UPDATE ON business_archive.security_audit_records
  FOR EACH ROW EXECUTE FUNCTION business_archive.bump_audit_dashboard_revision();
