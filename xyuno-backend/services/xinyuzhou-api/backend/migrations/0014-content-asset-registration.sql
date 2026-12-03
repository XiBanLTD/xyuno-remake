-- A material registration identity, not an AI generation declaration.
CREATE TABLE content_asset_registrations (
 asset_id text PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
 tenant_id text NOT NULL,
 account_id text NOT NULL REFERENCES accounts(id),
 produce_id uuid NOT NULL UNIQUE,
 registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX content_asset_registrations_owner ON content_asset_registrations(tenant_id,account_id);

CREATE FUNCTION register_content_asset(p_asset text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_tenant text; v_account text; v_produce uuid; v_result uuid;
BEGIN
 SELECT owner.tenant_id,im.account_id INTO v_tenant,v_account
 FROM assets im JOIN accounts owner ON owner.id=im.account_id WHERE im.id=p_asset AND im.status='ready';
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Same five-part stable identity algorithm as text-output registration.
 v_produce=md5('produce:'||jsonb_build_array(p_asset,v_tenant,v_account,NULL,NULL)::text)::uuid;
 INSERT INTO content_asset_registrations AS existing(asset_id,tenant_id,account_id,produce_id)
 VALUES(p_asset,v_tenant,v_account,v_produce)
 ON CONFLICT(asset_id) DO UPDATE SET asset_id=existing.asset_id
 WHERE existing.tenant_id=excluded.tenant_id AND existing.account_id=excluded.account_id AND existing.produce_id=excluded.produce_id
 RETURNING produce_id INTO v_result;
 IF v_result IS NULL THEN RAISE EXCEPTION 'content_asset_identity_conflict' USING ERRCODE='23514'; END IF;
 RETURN v_result;
END $$;

CREATE FUNCTION register_ready_content_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='ready' THEN PERFORM register_content_asset(NEW.id); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER register_ready_content_asset AFTER INSERT OR UPDATE OF status,account_id ON assets
 FOR EACH ROW EXECUTE FUNCTION register_ready_content_asset();

-- Existing ready materials get identities only. No source content, file bytes,
-- generation timestamp, provenance declaration or account ownership is changed.
SELECT register_content_asset(id) FROM assets WHERE status='ready';
