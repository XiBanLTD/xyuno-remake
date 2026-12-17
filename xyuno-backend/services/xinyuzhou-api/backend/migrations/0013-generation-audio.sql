ALTER TABLE generation_reviews ADD COLUMN generated_audio text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION capture_generation_review() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        INSERT INTO case_archive_submissions(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence)
        SELECT 'review',NEW.id,NEW.id,a.tenant_id,NEW.account_id,NEW.created_at,
            jsonb_strip_nulls(jsonb_build_object('source','generation','id',NEW.id,'account_id',NEW.account_id,
              'source_id',NEW.source_id,'source_version',NEW.source_version,
              'input_text',NEW.input_text,'input_images',NEW.input_images,'generated_text',NEW.generated_text,'generated_images',NEW.generated_images,'generated_audio',CASE WHEN cardinality(NEW.generated_audio)>0 THEN to_jsonb(NEW.generated_audio) END,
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
