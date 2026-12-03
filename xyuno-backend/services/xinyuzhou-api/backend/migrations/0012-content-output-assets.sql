CREATE TABLE content_output_assets (
 record_id text NOT NULL,
 tenant_id text NOT NULL,
 account_id text NOT NULL,
 job_id text NOT NULL,
 step_name text NOT NULL,
 produce_id text NOT NULL UNIQUE,
 attachment_id uuid NOT NULL UNIQUE,
 file_name text NOT NULL,
 mime_type text NOT NULL CHECK(mime_type='text/plain; charset=utf-8'),
 content_hash text NOT NULL,
 content_bytes bytea NOT NULL,
 byte_size integer GENERATED ALWAYS AS (octet_length(content_bytes)) STORED,
 original_created_at timestamptz NOT NULL,
 registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,account_id,job_id,step_name),
 UNIQUE(record_id,tenant_id,account_id),
 CHECK(encode(sha256(content_bytes),'hex')=content_hash)
);
CREATE INDEX content_output_assets_owner ON content_output_assets(tenant_id,account_id,registered_at);

CREATE FUNCTION register_content_output(p_record text,p_tenant text,p_account text,p_job text,p_step text,p_content text,p_created timestamptz,p_original_produce text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_produce text; v_attachment uuid; v_result text; v_identity text;
BEGIN
 v_identity=jsonb_build_array(p_record,p_tenant,p_account,p_job,p_step)::text;
 v_produce=COALESCE(NULLIF(p_original_produce,''),md5('produce:'||v_identity)::uuid::text);
 v_attachment=md5('attachment:'||v_identity)::uuid;
 INSERT INTO content_output_assets AS existing(record_id,tenant_id,account_id,job_id,step_name,produce_id,attachment_id,file_name,mime_type,content_hash,content_bytes,original_created_at)
 VALUES(p_record,p_tenant,p_account,p_job,p_step,v_produce,v_attachment,v_produce||'.txt','text/plain; charset=utf-8',encode(sha256(convert_to(p_content,'UTF8')),'hex'),convert_to(p_content,'UTF8'),p_created)
 ON CONFLICT(tenant_id,account_id,job_id,step_name) DO UPDATE SET record_id=existing.record_id
 WHERE existing.record_id=excluded.record_id AND existing.produce_id=excluded.produce_id
  AND existing.content_hash=excluded.content_hash AND existing.content_bytes=excluded.content_bytes
 RETURNING produce_id INTO v_result;
 IF v_result IS NULL THEN RAISE EXCEPTION 'content_output_identity_conflict' USING ERRCODE='23514'; END IF;
 RETURN v_result;
END $$;

CREATE FUNCTION retain_generated_output_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.content_type='text' THEN
  PERFORM register_content_output(NEW.id,NEW.tenant_id,NEW.account_id,NEW.job_id,NEW.step_name,NEW.content,NEW.created_at,NEW.metadata->>'ProduceID');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER retain_generated_output_asset AFTER INSERT ON content_provenance_records FOR EACH ROW EXECUTE FUNCTION retain_generated_output_asset();

