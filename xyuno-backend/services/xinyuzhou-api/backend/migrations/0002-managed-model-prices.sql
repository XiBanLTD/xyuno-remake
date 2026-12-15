CREATE TABLE IF NOT EXISTS billing.model_price_bindings (
 tenant_id text NOT NULL, node_id text NOT NULL, model text NOT NULL, pricing_ref text NOT NULL,
 valid_until timestamptz, PRIMARY KEY(tenant_id,node_id,model)
);
CREATE TABLE IF NOT EXISTS billing.model_request_price_bindings (
 tenant_id text NOT NULL,user_id text NOT NULL,request_id text NOT NULL,node_id text NOT NULL,
 model text NOT NULL,pricing_ref text NOT NULL,expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 PRIMARY KEY(tenant_id,user_id,request_id)
);
CREATE INDEX IF NOT EXISTS model_request_price_expiry ON billing.model_request_price_bindings(expires_at);
CREATE OR REPLACE FUNCTION billing.sync_model_prices() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE billing.model_price_bindings SET valid_until=NULL WHERE tenant_id=NEW.tenant_id AND node_id=NEW.node_id;
 IF NEW.payload<>'' THEN
 INSERT INTO billing.model_price_bindings(tenant_id,node_id,model,pricing_ref,valid_until)
 SELECT NEW.tenant_id,NEW.node_id,m->>'id',m->>'pricing_ref',
 CASE WHEN NEW.acked AND NEW.sequence=NEW.target_sequence AND NEW.digest=NEW.target_digest THEN NEW.lease_expires_at END
 FROM jsonb_array_elements((NEW.payload::jsonb)->'models') m
 ON CONFLICT(tenant_id,node_id,model) DO UPDATE SET pricing_ref=excluded.pricing_ref,valid_until=excluded.valid_until;
 END IF;
 RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION billing.reserve(t text,u text,rid text,fp text,m text,input_chars bigint,
  task_purpose text DEFAULT 'user',parent_id text DEFAULT '') RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE w billing.wallets%ROWTYPE; e billing.executions%ROWTYPE; p jsonb; hold bigint;
BEGIN
 IF t IS NULL OR u IS NULL OR rid IS NULL OR fp IS NULL OR m IS NULL OR input_chars IS NULL OR task_purpose IS NULL OR parent_id IS NULL OR t='' OR u='' OR length(rid) NOT BETWEEN 1 AND 180 OR length(fp)>256 OR length(m) NOT BETWEEN 1 AND 200
   OR input_chars<0 OR input_chars>100000000 OR task_purpose NOT IN ('user','summary','profile','system_preview') OR length(parent_id)>180 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 INSERT INTO billing.wallets(tenant_id,user_id) VALUES(t,u) ON CONFLICT DO NOTHING;
 SELECT * INTO w FROM billing.wallets WHERE tenant_id=t AND user_id=u FOR UPDATE;
 SELECT * INTO e FROM billing.executions WHERE tenant_id=t AND user_id=u AND request_id=rid FOR UPDATE;
 IF FOUND THEN
   IF e.fingerprint<>fp OR e.model<>m OR e.purpose<>task_purpose OR e.parent_request_id<>parent_id THEN
     RETURN jsonb_build_object('ok',false,'http',409,'code','idempotency_conflict');
   END IF;
   RETURN jsonb_build_object('ok',true,'replay',true,'execution',to_jsonb(e));
 END IF;
 PERFORM 1 FROM billing.model_request_price_bindings WHERE tenant_id=t AND user_id=u AND request_id=rid FOR SHARE;
 PERFORM 1 FROM billing.model_price_bindings WHERE tenant_id=t AND model=m FOR SHARE;
 SELECT to_jsonb(pr) INTO p FROM billing.prices pr WHERE model=m AND enabled FOR SHARE;
 IF EXISTS(SELECT 1 FROM billing.model_price_bindings WHERE tenant_id=t AND model=m) AND NOT EXISTS(
   SELECT 1 FROM billing.model_request_price_bindings ticket JOIN billing.model_price_bindings binding
   ON binding.tenant_id=ticket.tenant_id AND binding.node_id=ticket.node_id AND binding.model=ticket.model AND binding.pricing_ref=ticket.pricing_ref
   WHERE ticket.tenant_id=t AND ticket.user_id=u AND ticket.request_id=rid AND ticket.model=m AND ticket.expires_at>now()
   AND binding.valid_until>now() AND ticket.pricing_ref='price:'||m||':'||(p->>'revision')) THEN
   RETURN jsonb_build_object('ok',false,'http',409,'code','managed_model_price_unavailable');
 END IF;
 p:=COALESCE(p,jsonb_build_object('model',m,'mode','free','unit_price',0,'input_price',0,'output_price',0,'max_charge',0,'revision',0));
 hold:=CASE WHEN task_purpose<>'user' OR p->>'mode'='free' THEN 0
   WHEN p->>'mode'='per_success' THEN LEAST((p->>'unit_price')::bigint,(p->>'max_charge')::bigint)
   ELSE (p->>'max_charge')::bigint END;
 IF w.balance-w.held<hold THEN RETURN jsonb_build_object('ok',false,'http',402,'code','insufficient_balance'); END IF;
 UPDATE billing.wallets SET held=held+hold,updated_at=now() WHERE tenant_id=t AND user_id=u;
 INSERT INTO billing.executions(tenant_id,user_id,request_id,fingerprint,model,price,purpose,parent_request_id,status,reserved,input_characters)
 VALUES(t,u,rid,fp,m,p,task_purpose,parent_id,'reserved',hold,input_chars) RETURNING * INTO e;
 INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,held_change,reason,metadata)
 VALUES(t,u,'reserve:'||rid,'reserve',0,hold,task_purpose,jsonb_build_object('request_id',rid,'model',m,'price',p));
 RETURN jsonb_build_object('ok',true,'replay',false,'execution',to_jsonb(e));
END;
$$;
