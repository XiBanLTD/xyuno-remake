CREATE TABLE generation_reviews (
    id text PRIMARY KEY,
    source text NOT NULL DEFAULT 'generation' CHECK (source='generation'),
    account_id text NOT NULL REFERENCES accounts(id),
    source_id text NOT NULL,
    source_version bigint NOT NULL CHECK (source_version>0),
    input_text text,
    input_images text[] NOT NULL DEFAULT '{}',
    generated_text text,
    generated_images text[] NOT NULL DEFAULT '{}',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
    reason text NOT NULL DEFAULT '',
    reviewed_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    UNIQUE(account_id,source_id,source_version)
);
CREATE INDEX generation_reviews_inbox ON generation_reviews(account_id,id) WHERE status='approved';

-- The submission and immutable evidence are committed with the source row.
CREATE FUNCTION capture_generation_review() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        INSERT INTO case_archive_submissions(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence)
        SELECT 'review',NEW.id,NEW.id,a.tenant_id,NEW.account_id,NEW.created_at,
            jsonb_strip_nulls(jsonb_build_object('source','generation','id',NEW.id,'account_id',NEW.account_id,
              'source_id',NEW.source_id,'source_version',NEW.source_version,
              'input_text',NEW.input_text,'input_images',NEW.input_images,'generated_text',NEW.generated_text,'generated_images',NEW.generated_images,
              'assets',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'bytes',s.bytes,'width',s.width,'height',s.height) ORDER BY s.id)
                FROM case_archive_assets r JOIN assets s ON r.asset_id=s.id WHERE r.review_id=NEW.id),'[]'::jsonb)))
        FROM accounts a WHERE a.id=NEW.account_id;
    END IF;
    INSERT INTO case_archive_outbox(domain,case_id,attempt_id,operation,status,outcome)
    VALUES('review',NEW.id,NEW.id,nullif(current_setting('xyuno.case_operation',true),''),NEW.status,
      jsonb_build_object('id',NEW.id,'account_id',NEW.account_id,'status',NEW.status,'reason',NEW.reason,
          'reviewed_by',NEW.reviewed_by,'decided_at',NEW.decided_at));
    RETURN NULL;
END $$;
CREATE TRIGGER archive_generation_reviews AFTER INSERT OR UPDATE OF status ON generation_reviews
    FOR EACH ROW EXECUTE FUNCTION capture_generation_review();

ALTER TABLE product_reports ADD COLUMN target_revision integer;
ALTER TABLE product_reports ADD COLUMN target_review_id text;
ALTER TABLE product_reports ADD COLUMN conclusion text CHECK(conclusion IN ('upheld','dismissed'));
ALTER TABLE product_reports ADD COLUMN disposition text CHECK(disposition IN ('none','hide','suspend','hide_suspend','reject_review'));

-- Freeze both the public version and the exact pending submission, if any,
-- before the standard report archive trigger captures its evidence.
CREATE FUNCTION bind_reported_publication() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    SELECT p.revision INTO NEW.target_revision FROM shared_works p
      WHERE p.id=NEW.target_id AND p.account_id=NEW.target_account_id FOR SHARE;
    SELECT r.id INTO NEW.target_review_id FROM product_reviews r WHERE r.publication_id=NEW.target_id
      AND r.account_id=NEW.target_account_id AND r.status='pending' ORDER BY created_at DESC,id DESC LIMIT 1;
    RETURN NEW;
END $$;
CREATE TRIGGER bind_reported_publication BEFORE INSERT ON product_reports FOR EACH ROW
    WHEN (NEW.target_type='publication') EXECUTE FUNCTION bind_reported_publication();
