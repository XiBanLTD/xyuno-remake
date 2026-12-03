-- Keep source-content identity separate from the exact downloaded artifact bytes.
ALTER TABLE content_output_assets DROP CONSTRAINT content_output_assets_mime_type_check;
ALTER TABLE content_output_assets DROP CONSTRAINT content_output_assets_check;
ALTER TABLE content_output_assets ADD COLUMN artifact_hash text;
ALTER TABLE content_output_assets ADD CONSTRAINT content_output_assets_mime_type_check
 CHECK (mime_type IN ('text/plain; charset=utf-8','application/json'));

CREATE FUNCTION content_output_payload(p_content text,p_metadata jsonb) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text;
BEGIN
 IF p_metadata IS NULL THEN RETURN convert_to(p_content,'UTF8'); END IF;
 FOREACH k IN ARRAY ARRAY['Label','ContentProducer','ProduceID','ReservedCode1','ContentPropagator','PropagateID','ReservedCode2'] LOOP
  IF jsonb_typeof(p_metadata->k) IS DISTINCT FROM 'string' OR (p_metadata->>k) ~ '[[:cntrl:]]' THEN
   RAISE EXCEPTION 'invalid_content_provenance_metadata' USING ERRCODE='23514';
  END IF;
 END LOOP;
 IF p_metadata->>'Label'<>'1' OR btrim(p_metadata->>'ContentProducer')='' OR btrim(p_metadata->>'ProduceID')=''
  OR (p_metadata->>'ReservedCode1' ~* '^[a-f0-9]{64}$' AND lower(p_metadata->>'ReservedCode1')<>encode(sha256(convert_to(p_content,'UTF8')),'hex')) THEN
  RAISE EXCEPTION 'invalid_content_provenance_metadata' USING ERRCODE='23514';
 END IF;
 RETURN convert_to(json_build_object('format','xyuno-provenance/v1','content',p_content,
  'AIGC',p_metadata,'originalHash',encode(sha256(convert_to(p_content,'UTF8')),'hex'))::text,'UTF8');
END $$;

-- Only existing, genuine generation declarations qualify. History and later
-- supplements remain byte-for-byte original exports, without invented labels.
UPDATE content_output_assets o SET content_bytes=content_output_payload(r.content,r.metadata),
 file_name=o.produce_id||'.aigc.json',mime_type='application/json'
FROM content_provenance_records r WHERE r.id=o.record_id AND r.tenant_id=o.tenant_id AND r.account_id=o.account_id
 AND r.job_id=o.job_id AND r.step_name=o.step_name AND r.content_hash=o.content_hash
 AND r.configuration_status='configured';
UPDATE content_output_assets SET artifact_hash=encode(sha256(content_bytes),'hex');
ALTER TABLE content_output_assets ALTER COLUMN artifact_hash SET NOT NULL;
ALTER TABLE content_output_assets ADD CONSTRAINT content_output_assets_artifact_hash_check
 CHECK(encode(sha256(content_bytes),'hex')=artifact_hash);

CREATE OR REPLACE FUNCTION register_content_output(p_record text,p_tenant text,p_account text,p_job text,p_step text,p_content text,p_created timestamptz,p_original_produce text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_produce text; v_attachment uuid; v_result text; v_identity text; v_metadata jsonb; v_bytes bytea;
BEGIN
 v_identity=jsonb_build_array(p_record,p_tenant,p_account,p_job,p_step)::text;
 v_produce=COALESCE(NULLIF(p_original_produce,''),md5('produce:'||v_identity)::uuid::text);
 v_attachment=md5('attachment:'||v_identity)::uuid;
 SELECT metadata INTO v_metadata FROM content_provenance_records
 WHERE id=p_record AND tenant_id=p_tenant AND account_id=p_account AND job_id=p_job AND step_name=p_step
  AND content=p_content AND configuration_status='configured';
 v_bytes=content_output_payload(p_content,v_metadata);
 INSERT INTO content_output_assets AS existing(record_id,tenant_id,account_id,job_id,step_name,produce_id,attachment_id,file_name,mime_type,content_hash,content_bytes,artifact_hash,original_created_at)
 VALUES(p_record,p_tenant,p_account,p_job,p_step,v_produce,v_attachment,
  v_produce||CASE WHEN v_metadata IS NULL THEN '.txt' ELSE '.aigc.json' END,
  CASE WHEN v_metadata IS NULL THEN 'text/plain; charset=utf-8' ELSE 'application/json' END,
  encode(sha256(convert_to(p_content,'UTF8')),'hex'),v_bytes,encode(sha256(v_bytes),'hex'),p_created)
 ON CONFLICT(tenant_id,account_id,job_id,step_name) DO UPDATE SET record_id=existing.record_id
 WHERE existing.record_id=excluded.record_id AND existing.produce_id=excluded.produce_id
  AND existing.content_hash=excluded.content_hash AND existing.content_bytes=excluded.content_bytes
 RETURNING produce_id INTO v_result;
 IF v_result IS NULL THEN RAISE EXCEPTION 'content_output_identity_conflict' USING ERRCODE='23514'; END IF;
 RETURN v_result;
END $$;
