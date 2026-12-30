-- Batch 5 (H7): a correction of a creator's day (settle it again, or reverse part of it) is made by an operator and takes effect only when a
-- person approves it. The request is a case of its own domain, `creator_settlement`; the work order's decision comes back as the request's
-- conclusion, and only then is the day settled. Nothing here touches an author's account until then.
CREATE TABLE creator_adjustments (
  id text PRIMARY KEY, tenant_id text NOT NULL,
  -- The applicant: an operator identity, not an account. The case archive keeps the submitter in this column.
  account_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('retry','reverse')),
  day date NOT NULL, author_id text, publication_id text,
  evidence jsonb NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','approved','rejected')),
  conclusion text CHECK(conclusion IN ('approved','rejected')), reason text NOT NULL DEFAULT '', reviewed_by text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz,
  CHECK((kind='retry' AND author_id IS NULL AND publication_id IS NULL) OR (kind='reverse' AND author_id IS NOT NULL AND publication_id IS NOT NULL)),
  CHECK((status='pending')=(conclusion IS NULL) AND (conclusion IS NULL OR conclusion=status))
);
CREATE INDEX creator_adjustments_recent ON creator_adjustments(tenant_id,created_at DESC,id);
-- One open request per day and target: two of them would settle the same thing twice over each other.
CREATE UNIQUE INDEX creator_adjustment_open ON creator_adjustments(kind,day,coalesce(author_id,''),coalesce(publication_id,'')) WHERE status='pending';
CREATE FUNCTION creator_adjustment_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'creator adjustments are kept' USING ERRCODE='23000'; END IF;
  IF (NEW.id,NEW.tenant_id,NEW.account_id,NEW.kind,NEW.day,NEW.author_id,NEW.publication_id,NEW.evidence,NEW.created_at)
     IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.account_id,OLD.kind,OLD.day,OLD.author_id,OLD.publication_id,OLD.evidence,OLD.created_at)
     OR (OLD.status<>'pending' AND (NEW.status,NEW.conclusion,NEW.reason,NEW.reviewed_by,NEW.result,NEW.decided_at)
       IS DISTINCT FROM (OLD.status,OLD.conclusion,OLD.reason,OLD.reviewed_by,OLD.result,OLD.decided_at))
  THEN RAISE EXCEPTION 'creator adjustment content and decision are frozen' USING ERRCODE='23000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER creator_adjustment_frozen BEFORE UPDATE OR DELETE ON creator_adjustments FOR EACH ROW EXECUTE FUNCTION creator_adjustment_frozen();
-- The case archive function as 0026 defines it, with one more domain whose tenant comes from the row: a correction request is made by
-- an operator identity, not an account, so it names its own tenant.
CREATE OR REPLACE FUNCTION capture_case_archive() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    d text := TG_ARGV[0];
    r jsonb := CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    case_key text := r->>'id';
    attempt text;
    current_status text;
    submit_time timestamptz := (r->>'created_at')::timestamptz;
    tenant text;
    material jsonb;
    seq bigint;
    first_submission boolean;
BEGIN
    IF NOT (SELECT enabled FROM case_archive_settings WHERE singleton) THEN RETURN NULL; END IF;
    current_status := CASE WHEN TG_OP='DELETE' THEN 'deleted'
                      WHEN d='participation' THEN r->>'review_status' ELSE r->>'status' END;
    IF TG_OP='UPDATE' AND to_jsonb(OLD)=r THEN RETURN NULL; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('case-source:' || d || ':' || case_key,0));
    SELECT o.attempt_id INTO attempt FROM case_archive_outbox o
      WHERE o.domain=d AND o.case_id=case_key ORDER BY version DESC LIMIT 1;
    seq := nextval(pg_get_serial_sequence('case_archive_outbox','version'));
    IF d='creator' AND TG_OP='UPDATE' AND (to_jsonb(OLD)->>'status')='rejected' AND current_status='pending' THEN
        attempt := case_key || ':' || seq::text;
        submit_time := (r->>'updated_at')::timestamptz;
    END IF;
    attempt := coalesce(attempt,case_key);
    SELECT NOT EXISTS (SELECT 1 FROM case_archive_submissions s
      WHERE s.domain=d AND s.case_id=case_key AND s.attempt_id=attempt) INTO first_submission;
    IF first_submission THEN
      IF d IN ('notice_grant','creator_settlement') THEN
        -- The applicant is an operator identity, not an account: the row itself names its tenant.
        tenant := r->>'tenant_id';
      ELSE
        SELECT a.tenant_id INTO STRICT tenant FROM accounts a WHERE a.id =
          CASE WHEN d='report' THEN r->>'target_account_id' ELSE r->>'account_id' END;
      END IF;
      material := r - ARRAY['status','review_status','reason','resolution','review_reason','reviewed_by','decided_at','updated_at','primary_claimed','secondary_claimed'];
      IF d='withdrawal' THEN material := material || jsonb_build_object('amount',r->>'amount'); END IF;
      IF d='review' THEN
        INSERT INTO case_archive_assets(review_id,asset_id)
        SELECT case_key,ref.asset_id FROM asset_references ref
        WHERE ref.account_id=r->>'account_id' AND ref.kind='publication' AND ref.resource_id=case_key
        ON CONFLICT DO NOTHING;
        material := material || jsonb_build_object('assets', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',a.id,'object_key',a.object_key,'bytes',a.bytes,'width',a.width,'height',a.height) ORDER BY a.id)
          FROM case_archive_assets ref JOIN assets a ON a.id=ref.asset_id WHERE ref.review_id=case_key),'[]'::jsonb));
      ELSIF d='report' THEN
        material := material || jsonb_build_object('reason',r->>'reason');
        -- Only a new, authorised report witnesses the target text at submission.
        IF TG_OP='INSERT' THEN
          material := material || jsonb_build_object('target_evidence',CASE r->>'target_type'
            WHEN 'post' THEN (SELECT CASE WHEN status='deleted' AND text='' THEN jsonb_build_object('redacted',true) ELSE jsonb_build_object('text',text) END || jsonb_build_object('text_sha256',encode(sha256(convert_to(text,'UTF8')),'hex')) FROM product_posts WHERE id=r->>'target_id' FOR SHARE)
            WHEN 'comment' THEN (SELECT CASE WHEN status='deleted' AND text='' THEN jsonb_build_object('redacted',true) ELSE jsonb_build_object('text',text) END || jsonb_build_object('text_sha256',encode(sha256(convert_to(text,'UTF8')),'hex')) FROM product_comments WHERE id=r->>'target_id' FOR SHARE)
            WHEN 'message' THEN (SELECT jsonb_build_object('text',text) FROM product_thread_messages WHERE id=r->>'target_id')
            WHEN 'publication' THEN (SELECT jsonb_build_object('name',name,'revision',revision) FROM shared_works WHERE id=r->>'target_id')
            ELSE jsonb_build_object('id',r->>'target_id') END);
        END IF;
      END IF;
      INSERT INTO case_archive_submissions VALUES(d,case_key,attempt,tenant,r->>'account_id',submit_time,material);
    END IF;
    INSERT INTO case_archive_outbox(version,domain,case_id,attempt_id,operation,status,outcome)
      VALUES(seq,d,case_key,attempt,nullif(current_setting('xyuno.case_operation', true),''),current_status,
          (r - ARRAY['snapshot','statement','evidence']) || CASE WHEN d='withdrawal' THEN jsonb_build_object('amount',r->>'amount') ELSE '{}'::jsonb END);
    RETURN NULL;
END $$;
CREATE TRIGGER archive_creator_adjustments_insert AFTER INSERT ON creator_adjustments FOR EACH ROW EXECUTE FUNCTION capture_case_archive('creator_settlement');
CREATE TRIGGER archive_creator_adjustments_update AFTER UPDATE ON creator_adjustments FOR EACH ROW EXECUTE FUNCTION capture_case_archive('creator_settlement');
