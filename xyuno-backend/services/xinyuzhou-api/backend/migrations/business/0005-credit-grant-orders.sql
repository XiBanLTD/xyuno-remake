ALTER TABLE business_archive.case_files DROP CONSTRAINT case_files_domain_check,
    ADD CHECK (domain IN ('review','creator','report','participation','withdrawal','support','credit_grant'));

ALTER TABLE business_archive.workflows DROP CONSTRAINT workflows_check,
    ADD CHECK ((domain='review' AND source IN ('publication','generation'))
        OR (domain IN ('creator','report','support','credit_grant') AND source=domain));

-- Credit requests use the same immutable workflow version and lifecycle as other review rounds.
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
            jsonb_array_length(coalesce(c.evidence->'generated_images','[]'))=0 AND coalesce(trim(c.evidence->>'input_text'),'')='' AND
            jsonb_array_length(coalesce(c.evidence->'input_images','[]'))=0 THEN 'insufficient'
        WHEN reviewer IS NULL THEN 'available' ELSE 'assigned' END;
    INSERT INTO business_archive.work_orders(id,domain,case_id,attempt_id,tenant_id,source,workflow_id,version,config,assignee,state,history)
      VALUES(gen_random_uuid()::text,c.domain,c.case_id,c.attempt_id,c.tenant_id,src,flow.id,flow.version,flow.config,reviewer,next_state,
        jsonb_build_array(jsonb_build_object('event','received','at',clock_timestamp(),'assignee',reviewer,'version',flow.version)))
      ON CONFLICT (domain,case_id,attempt_id) DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION business_archive.attach_work_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.domain NOT IN ('review','creator','report','support','credit_grant') THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND NEW.domain='support' AND NEW.status='pending' AND
        (NEW.outcome->'messages') IS DISTINCT FROM (OLD.outcome->'messages') THEN
        UPDATE business_archive.work_orders SET revision=revision+1
        WHERE domain=NEW.domain AND case_id=NEW.case_id AND attempt_id=NEW.attempt_id
            AND state IN ('unconfigured','available','assigned');
    END IF;
    UPDATE business_archive.work_orders o SET state='superseded', revision=revision+1,
        history=history || jsonb_build_array(jsonb_build_object('event','superseded','at',clock_timestamp()))
    FROM business_archive.case_files f WHERE o.domain=NEW.domain AND o.case_id=NEW.case_id
        AND (f.domain,f.case_id,f.attempt_id)=(o.domain,o.case_id,o.attempt_id)
        AND o.state IN ('available','assigned','unconfigured','insufficient')
        AND (f.source_version<NEW.source_version OR (o.attempt_id=NEW.attempt_id AND NEW.status NOT IN ('pending','open')));
    IF TG_OP='INSERT' THEN PERFORM business_archive.ensure_review_order(NEW); END IF;
    RETURN NEW;
END $$;


CREATE FUNCTION business_archive.complete_credit_case() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE business_archive.case_files SET status=NEW.conclusion,
        outcome=jsonb_build_object('action',NEW.action,'reason',NEW.reason,'result',NEW.result)
    WHERE (domain,case_id,attempt_id)=(NEW.domain,NEW.case_id,NEW.attempt_id);
    RETURN NEW;
END $$;
CREATE TRIGGER complete_credit_case AFTER UPDATE OF state ON business_archive.work_orders
    FOR EACH ROW WHEN (NEW.domain='credit_grant' AND NEW.state='completed' AND OLD.state<>'completed')
    EXECUTE FUNCTION business_archive.complete_credit_case();
