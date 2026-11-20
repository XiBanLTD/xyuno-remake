CREATE TABLE business_archive.workflows (
    id text PRIMARY KEY, tenant_id text NOT NULL, domain text NOT NULL CHECK (domain IN ('review','report')),
    source text NOT NULL CHECK (source IN ('generation','publication','report')),
    revision integer NOT NULL DEFAULT 1, version integer NOT NULL DEFAULT 0, enabled boolean NOT NULL DEFAULT false,
    draft jsonb NOT NULL, published jsonb, UNIQUE(tenant_id,domain,source)
);
CREATE TABLE business_archive.workflow_versions (
    workflow_id text NOT NULL REFERENCES business_archive.workflows, version integer NOT NULL,
    config jsonb NOT NULL, published_by text NOT NULL, started_at timestamptz NOT NULL, ended_at timestamptz,
    PRIMARY KEY(workflow_id,version)
);
CREATE TABLE business_archive.work_orders (
    id text PRIMARY KEY, domain text NOT NULL, case_id text NOT NULL, attempt_id text NOT NULL,
    tenant_id text NOT NULL, source text NOT NULL, workflow_id text, version integer, config jsonb, assignee text,
    revision integer NOT NULL DEFAULT 1, state text NOT NULL, conclusion text, reason text, action text,
    command jsonb, operation text UNIQUE, result jsonb, error text, history jsonb NOT NULL DEFAULT '[]',
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(domain,case_id,attempt_id),
    FOREIGN KEY (domain,case_id,attempt_id) REFERENCES business_archive.case_files,
    FOREIGN KEY (workflow_id,version) REFERENCES business_archive.workflow_versions
);
CREATE INDEX work_orders_queue ON business_archive.work_orders (tenant_id,state,id);
CREATE TABLE business_archive.workflow_requests (
    actor_id text NOT NULL, request_key text NOT NULL, fingerprint text NOT NULL, target text NOT NULL,
    PRIMARY KEY(actor_id,request_key)
);

-- Material and its work order are committed by the same archive transaction.
CREATE FUNCTION business_archive.attach_work_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    src text; flow record; next_state text; reviewer text;
BEGIN
    IF NEW.domain NOT IN ('review','report') THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
        IF NEW.status NOT IN ('pending','open') THEN
            UPDATE business_archive.work_orders SET state='superseded', revision=revision+1,
                history=history || jsonb_build_array(jsonb_build_object('event','superseded','at',clock_timestamp()))
              WHERE domain=NEW.domain AND case_id=NEW.case_id AND attempt_id=NEW.attempt_id
                AND state IN ('available','assigned','unconfigured','insufficient');
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.status NOT IN ('pending','open') THEN RETURN NEW; END IF;
    src := CASE WHEN NEW.domain='report' THEN 'report' WHEN NEW.evidence->>'source'='generation' THEN 'generation' ELSE 'publication' END;
    PERFORM pg_advisory_xact_lock(hashtextextended('workflow-scope:' || NEW.tenant_id,0));
    SELECT f.id,v.version,v.config INTO flow FROM business_archive.workflows f JOIN business_archive.workflow_versions v ON v.workflow_id=f.id
      WHERE f.tenant_id=NEW.tenant_id AND f.domain=NEW.domain AND f.source=src AND v.started_at<=NEW.submitted_at
        AND (v.ended_at IS NULL OR NEW.submitted_at<v.ended_at) ORDER BY v.version DESC LIMIT 1;
    -- Existing submissions stay on their original path. Generation submissions always require an explicit workflow.
    IF flow.id IS NULL AND src<>'generation' AND NOT EXISTS (
        SELECT 1 FROM business_archive.workflow_versions v JOIN business_archive.workflows f ON f.id=v.workflow_id
        WHERE f.tenant_id=NEW.tenant_id AND v.started_at<=NEW.submitted_at
    ) THEN RETURN NEW; END IF;
    reviewer := CASE WHEN jsonb_array_length(flow.config->'reviewers')=1 THEN flow.config->'reviewers'->>0 END;
    next_state := CASE WHEN flow.id IS NULL THEN 'unconfigured'
        WHEN src='generation' AND coalesce(trim(NEW.evidence->>'generated_text'),'')='' AND
            jsonb_array_length(coalesce(NEW.evidence->'generated_images','[]'::jsonb))=0 AND
            coalesce(trim(NEW.evidence->>'input_text'),'')='' AND jsonb_array_length(coalesce(NEW.evidence->'input_images','[]'::jsonb))=0 THEN 'insufficient'
        WHEN reviewer IS NULL THEN 'available' ELSE 'assigned' END;
    INSERT INTO business_archive.work_orders(id,domain,case_id,attempt_id,tenant_id,source,workflow_id,version,config,assignee,state,history)
      VALUES(gen_random_uuid()::text,NEW.domain,NEW.case_id,NEW.attempt_id,NEW.tenant_id,src,flow.id,flow.version,flow.config,reviewer,next_state,
        jsonb_build_array(jsonb_build_object('event','received','at',clock_timestamp(),'assignee',reviewer,'version',flow.version)));
    RETURN NEW;
END $$;
CREATE TRIGGER attach_work_order AFTER INSERT OR UPDATE OF status ON business_archive.case_files
    FOR EACH ROW EXECUTE FUNCTION business_archive.attach_work_order();

CREATE FUNCTION business_archive.confirm_work_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state='applied' THEN
        UPDATE business_archive.work_orders SET state='completed',result=coalesce(NEW.result,result),error=NULL,revision=revision+1,
            history=history || jsonb_build_array(jsonb_build_object('event','completed','at',clock_timestamp()))
        WHERE operation=NEW.operation AND state IN ('unknown','executing','failed');
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER confirm_work_order AFTER UPDATE OF state ON business_archive.case_decisions FOR EACH ROW EXECUTE FUNCTION business_archive.confirm_work_order();
