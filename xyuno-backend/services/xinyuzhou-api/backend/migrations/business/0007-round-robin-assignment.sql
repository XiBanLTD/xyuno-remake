-- Flows with assignment=round_robin hand each new round to the next candidate in turn.
-- The cursor belongs to the flow, so a republished version continues the same rotation.
CREATE TABLE business_archive.workflow_assignment_cursors (
    workflow_id text PRIMARY KEY,
    last_assignee text NOT NULL
);
-- Callers hold the tenant workflow-scope lock, which serializes every cursor of that tenant.
CREATE FUNCTION business_archive.next_round_robin(flow_id text, reviewers jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    previous text; chosen text;
BEGIN
    SELECT last_assignee INTO previous FROM business_archive.workflow_assignment_cursors WHERE workflow_id=flow_id;
    SELECT r INTO chosen FROM jsonb_array_elements_text(reviewers) r WHERE previous IS NULL OR r>previous ORDER BY r LIMIT 1;
    IF chosen IS NULL THEN SELECT r INTO chosen FROM jsonb_array_elements_text(reviewers) r ORDER BY r LIMIT 1; END IF;
    INSERT INTO business_archive.workflow_assignment_cursors(workflow_id,last_assignee) VALUES(flow_id,chosen)
        ON CONFLICT (workflow_id) DO UPDATE SET last_assignee=EXCLUDED.last_assignee;
    RETURN chosen;
END $$;
CREATE OR REPLACE FUNCTION business_archive.ensure_review_order(c business_archive.case_files) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    src text; flow record; reviewer text; next_state text; rotating boolean;
BEGIN
    IF c.domain NOT IN ('review','creator','report','support','credit_grant') OR c.status <> (CASE WHEN c.domain='report' THEN 'open' ELSE 'pending' END) THEN RETURN; END IF;
    IF EXISTS (SELECT FROM business_archive.case_files newer WHERE newer.domain=c.domain AND newer.case_id=c.case_id AND newer.source_version>c.source_version) THEN RETURN; END IF;
    -- Existing rounds keep their order and must not advance the rotation.
    IF EXISTS (SELECT FROM business_archive.work_orders o WHERE (o.domain,o.case_id,o.attempt_id)=(c.domain,c.case_id,c.attempt_id)) THEN RETURN; END IF;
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
            jsonb_array_length(coalesce(c.evidence->'generated_images','[]'))=0 AND coalesce(trim(c.evidence->>'input_text'),'')='' AND
            jsonb_array_length(coalesce(c.evidence->'input_images','[]'))=0 THEN 'insufficient'
        WHEN reviewer IS NULL THEN 'available' ELSE 'assigned' END;
    rotating := next_state='available' AND flow.config->>'assignment'='round_robin';
    IF rotating THEN
        reviewer := business_archive.next_round_robin(flow.id,flow.config->'reviewers');
        next_state := 'assigned';
    END IF;
    INSERT INTO business_archive.work_orders(id,domain,case_id,attempt_id,tenant_id,source,workflow_id,version,config,assignee,state,history)
      VALUES(gen_random_uuid()::text,c.domain,c.case_id,c.attempt_id,c.tenant_id,src,flow.id,flow.version,flow.config,reviewer,next_state,
        jsonb_build_array(jsonb_build_object('event','received','at',clock_timestamp(),'assignee',reviewer,'version',flow.version)
            || CASE WHEN rotating THEN jsonb_build_object('strategy','round_robin') ELSE '{}'::jsonb END))
      ON CONFLICT (domain,case_id,attempt_id) DO NOTHING;
END $$;
