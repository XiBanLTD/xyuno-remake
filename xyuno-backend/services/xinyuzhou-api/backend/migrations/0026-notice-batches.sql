-- Batch 4 (G3): a system notice that carries a reward is sent only after a person approves it. The batch is a case of its own domain,
-- `notice_grant`; the Business work order's decision comes back as the batch's conclusion, and only then do recipients get the notice.
-- Notices without a reward are sent at once and never become a case.
CREATE TABLE notice_batches (
  id text PRIMARY KEY, tenant_id text NOT NULL,
  -- The applicant: an operator identity, not an account. The case archive keeps the submitter in this column.
  account_id text NOT NULL,
  title text NOT NULL, text text NOT NULL,
  reward text NOT NULL CHECK(reward IN ('none','general','timed_general','membership')),
  evidence jsonb NOT NULL,
  status text NOT NULL CHECK(status IN ('sent','pending','approved','rejected')),
  conclusion text CHECK(conclusion IN ('approved','rejected')), reason text NOT NULL DEFAULT '', reviewed_by text,
  sent_count integer NOT NULL DEFAULT 0 CHECK(sent_count>=0),
  created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz,
  CHECK((reward='none')=(status='sent')),
  CHECK((status IN ('approved','rejected'))=(conclusion IS NOT NULL) AND (conclusion IS NULL OR conclusion=status))
);
CREATE INDEX notice_batches_recent ON notice_batches(tenant_id,created_at DESC,id);
CREATE FUNCTION notice_batch_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'notice batches are kept' USING ERRCODE='23000'; END IF;
  IF (NEW.id,NEW.tenant_id,NEW.account_id,NEW.title,NEW.text,NEW.reward,NEW.evidence,NEW.created_at)
     IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.account_id,OLD.title,OLD.text,OLD.reward,OLD.evidence,OLD.created_at)
     OR (OLD.status<>'pending' AND (NEW.status,NEW.conclusion,NEW.reason,NEW.reviewed_by,NEW.sent_count,NEW.decided_at)
       IS DISTINCT FROM (OLD.status,OLD.conclusion,OLD.reason,OLD.reviewed_by,OLD.sent_count,OLD.decided_at))
  THEN RAISE EXCEPTION 'notice batch content and decision are frozen' USING ERRCODE='23000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notice_batch_frozen BEFORE UPDATE OR DELETE ON notice_batches FOR EACH ROW EXECUTE FUNCTION notice_batch_frozen();
-- One recipient event per batch and account. Claims are keyed by the event: the same notice is paid at most once.
CREATE UNIQUE INDEX notice_recipient ON product_events(resource_id,account_id) WHERE kind='system_notice';
CREATE TABLE notice_claims (
  event_seq bigint PRIMARY KEY REFERENCES product_events(seq) ON DELETE CASCADE, account_id text NOT NULL REFERENCES accounts(id),
  operation_id text NOT NULL UNIQUE, reward text NOT NULL, claimed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- The case archive function with one change: the tenant of a notice case comes from the batch (see above).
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
      IF d='notice_grant' THEN
        -- The applicant is an operator identity, not an account: the batch itself names its tenant.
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
CREATE TRIGGER archive_notice_batches_insert AFTER INSERT ON notice_batches FOR EACH ROW WHEN (NEW.reward<>'none') EXECUTE FUNCTION capture_case_archive('notice_grant');
CREATE TRIGGER archive_notice_batches_update AFTER UPDATE ON notice_batches FOR EACH ROW WHEN (NEW.reward<>'none') EXECUTE FUNCTION capture_case_archive('notice_grant');
