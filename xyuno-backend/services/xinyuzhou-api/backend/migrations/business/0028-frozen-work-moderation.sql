CREATE TABLE business_archive.frozen_moderation_jobs (
    id text PRIMARY KEY,
    case_id text NOT NULL,
    attempt_id text NOT NULL,
    tenant_id text NOT NULL,
    source_version bigint NOT NULL,
    policy jsonb NOT NULL,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','claimed','recorded','completed','cancelled')),
    claim_token uuid,
    lease_until timestamptz,
    checked_at timestamptz,
    results jsonb,
    audio_tasks jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX frozen_moderation_pending ON business_archive.frozen_moderation_jobs (created_at,id)
    WHERE state IN ('pending','claimed','recorded');

CREATE TABLE business_archive.risk_review_appeals (
    review_id text NOT NULL REFERENCES business_archive.risk_reviews(id),
    support_case_id text NOT NULL,
    support_attempt_id text NOT NULL,
    prior_decision jsonb NOT NULL,
    linked_by text NOT NULL,
    linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(review_id,support_case_id)
);

CREATE OR REPLACE FUNCTION business_archive.ensure_review_order(c business_archive.case_files) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    src text; flow record; reviewer text; next_state text;
BEGIN
    IF c.domain NOT IN ('review','creator','report','support','credit_grant') OR c.status <> (CASE WHEN c.domain='report' THEN 'open' ELSE 'pending' END) THEN RETURN; END IF;
    IF EXISTS (SELECT FROM business_archive.case_files newer WHERE newer.domain=c.domain AND newer.case_id=c.case_id AND newer.source_version>c.source_version) THEN RETURN; END IF;
    src := CASE WHEN c.domain<>'review' THEN c.domain WHEN c.evidence->>'source'='generation' THEN 'generation' ELSE 'publication' END;
    PERFORM pg_advisory_xact_lock(hashtextextended('workflow-scope:' || c.tenant_id,0));
    SELECT f.id,v.version,v.config INTO flow FROM business_archive.workflows f JOIN business_archive.workflow_versions v ON v.workflow_id=f.id
      WHERE f.tenant_id=c.tenant_id AND f.domain=c.domain AND f.source=src
      AND v.started_at<=c.submitted_at AND (v.ended_at IS NULL OR c.submitted_at<v.ended_at)
      ORDER BY v.version DESC LIMIT 1;
    -- An outstanding round predating its first template can join the currently published version.
    IF flow.id IS NULL THEN
        SELECT id,version,published AS config INTO flow FROM business_archive.workflows
        WHERE tenant_id=c.tenant_id AND domain=c.domain AND source=src AND enabled;
    END IF;
    reviewer := CASE WHEN jsonb_array_length(flow.config->'reviewers')=1 THEN flow.config->'reviewers'->>0 END;
    next_state := CASE WHEN flow.id IS NULL THEN 'unconfigured'
        WHEN src='generation' AND coalesce(trim(c.evidence->>'generated_text'),'')='' AND
            jsonb_array_length(coalesce(c.evidence->'generated_images','[]'))=0 AND
            jsonb_array_length(coalesce(c.evidence->'generated_audio','[]'))=0 AND coalesce(trim(c.evidence->>'input_text'),'')='' AND
            jsonb_array_length(coalesce(c.evidence->'input_images','[]'))=0 THEN 'insufficient'
        WHEN reviewer IS NULL THEN 'available' ELSE 'assigned' END;
    INSERT INTO business_archive.work_orders(id,domain,case_id,attempt_id,tenant_id,source,workflow_id,version,config,assignee,state,history)
      VALUES(gen_random_uuid()::text,c.domain,c.case_id,c.attempt_id,c.tenant_id,src,flow.id,flow.version,flow.config,reviewer,next_state,
        jsonb_build_array(jsonb_build_object('event','received','at',clock_timestamp(),'assignee',reviewer,'version',flow.version)))
      ON CONFLICT (domain,case_id,attempt_id) DO NOTHING;
END $$;
