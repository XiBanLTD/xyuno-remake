-- Money is integer sandbox microcredits (1 point = 1,000,000). The gateway
-- and product service share these atomic functions; no request-layer debit.
CREATE SCHEMA IF NOT EXISTS billing;
CREATE TABLE IF NOT EXISTS billing.wallets (
  tenant_id text NOT NULL, user_id text NOT NULL,
  balance bigint NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 9000000000000000),
  held bigint NOT NULL DEFAULT 0 CHECK(held>=0 AND held<=balance),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,user_id)
);
CREATE TABLE IF NOT EXISTS billing.prices (
  model text PRIMARY KEY,
  mode text NOT NULL DEFAULT 'free' CHECK(mode IN ('free','per_success','characters','tokens')),
  enabled boolean NOT NULL DEFAULT true,
  unit_price bigint NOT NULL DEFAULT 0 CHECK(unit_price BETWEEN 0 AND 9000000000000000),
  input_price bigint NOT NULL DEFAULT 0 CHECK(input_price BETWEEN 0 AND 9000000000000000),
  output_price bigint NOT NULL DEFAULT 0 CHECK(output_price BETWEEN 0 AND 9000000000000000),
  max_charge bigint NOT NULL DEFAULT 0 CHECK(max_charge BETWEEN 0 AND 9000000000000000),
  revision integer NOT NULL DEFAULT 0,
  updated_by text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((mode='free' AND unit_price=0 AND input_price=0 AND output_price=0) OR
    (mode='per_success' AND unit_price>0 AND input_price=0 AND output_price=0 AND max_charge>0) OR
    (mode IN ('characters','tokens') AND unit_price=0 AND (input_price>0 OR output_price>0) AND max_charge>0))
);
CREATE TABLE IF NOT EXISTS billing.executions (
  tenant_id text NOT NULL, user_id text NOT NULL, request_id text NOT NULL,
  fingerprint text NOT NULL, model text NOT NULL, price jsonb NOT NULL,
  purpose text NOT NULL DEFAULT 'user', parent_request_id text NOT NULL DEFAULT '',
  status text NOT NULL CHECK(status IN ('reserved','pending_usage','pending_reconcile','settled','released')),
  reserved bigint NOT NULL DEFAULT 0, charged bigint NOT NULL DEFAULT 0,
  input_characters bigint NOT NULL DEFAULT 0, output_characters bigint,
  usage jsonb, cost_microcredits numeric, capped boolean NOT NULL DEFAULT false,
  settlement_fingerprint text, reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  reconcile_after timestamptz NOT NULL DEFAULT now()+interval '24 hours',
  PRIMARY KEY(tenant_id,user_id,request_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES billing.wallets
);
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='lingxin_no_token_billing' AND conrelid='billing.prices'::regclass) THEN
   ALTER TABLE billing.prices ADD CONSTRAINT lingxin_no_token_billing CHECK(model<>'qwen3.7-plus' OR mode<>'tokens');
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS billing_pending ON billing.executions(reconcile_after)
  WHERE status IN ('reserved','pending_usage','pending_reconcile');
CREATE TABLE IF NOT EXISTS billing.entries (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL, user_id text NOT NULL,
  operation_id text NOT NULL, kind text NOT NULL, amount bigint NOT NULL,
  held_change bigint NOT NULL DEFAULT 0,
  reason text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,user_id,operation_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES billing.wallets
);

CREATE OR REPLACE FUNCTION billing.wallet_view(t text,u text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('balance',COALESCE(w.balance,0),'held',COALESCE(w.held,0),
   'available',COALESCE(w.balance-w.held,0),'currency','sandbox_microcredits','units_per_point',1000000)
 FROM (SELECT 1) seed LEFT JOIN billing.wallets w ON w.tenant_id=t AND w.user_id=u;
$$;

-- Product rewards, purchases and refunds use a stable business operation ID.
-- A negative adjustment cannot spend funds reserved by model executions.
CREATE OR REPLACE FUNCTION billing.adjust(t text,u text,op text,delta bigint,why text,meta jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE w billing.wallets%ROWTYPE; e billing.entries%ROWTYPE;
BEGIN
 IF t IS NULL OR u IS NULL OR op IS NULL OR delta IS NULL OR why IS NULL OR meta IS NULL OR t='' OR u='' OR length(op) NOT BETWEEN 1 AND 180 OR delta=0 OR abs(delta::numeric)>9000000000000000
   OR length(why)>200 OR jsonb_typeof(meta)<>'object' OR length(meta::text)>16000 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 INSERT INTO billing.wallets(tenant_id,user_id) VALUES(t,u) ON CONFLICT DO NOTHING;
 SELECT * INTO w FROM billing.wallets WHERE tenant_id=t AND user_id=u FOR UPDATE;
 SELECT * INTO e FROM billing.entries WHERE tenant_id=t AND user_id=u AND operation_id='adjust:'||op;
 IF FOUND THEN
   IF e.amount<>delta OR e.reason<>why OR e.metadata<>meta THEN
     RETURN jsonb_build_object('ok',false,'http',409,'code','idempotency_conflict');
   END IF;
   RETURN billing.wallet_view(t,u)||jsonb_build_object('ok',true,'replay',true,'entry_id',e.id);
 END IF;
 IF w.balance+delta::numeric>9000000000000000 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','balance_limit');
 END IF;
 IF w.balance-w.held+delta::numeric<0 THEN
   RETURN jsonb_build_object('ok',false,'http',402,'code','insufficient_balance');
 END IF;
 UPDATE billing.wallets SET balance=balance+delta,updated_at=now() WHERE tenant_id=t AND user_id=u;
 INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,reason,metadata)
 VALUES(t,u,'adjust:'||op,CASE WHEN delta>0 THEN 'credit' ELSE 'debit' END,delta,why,meta) RETURNING * INTO e;
 RETURN billing.wallet_view(t,u)||jsonb_build_object('ok',true,'replay',false,'entry_id',e.id);
END;
$$;

-- Billing history and captured rates survive edits/deletion of business data.
CREATE OR REPLACE FUNCTION billing.immutable_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'billing entries are append-only' USING ERRCODE='23000'; END;
$$;
DROP TRIGGER IF EXISTS billing_entries_immutable ON billing.entries;
CREATE TRIGGER billing_entries_immutable BEFORE UPDATE OR DELETE ON billing.entries
FOR EACH ROW EXECUTE FUNCTION billing.immutable_entry();
CREATE OR REPLACE FUNCTION billing.immutable_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'billing execution history is immutable' USING ERRCODE='23000'; END IF;
 IF NEW.price IS DISTINCT FROM OLD.price OR NEW.model IS DISTINCT FROM OLD.model OR
    NEW.fingerprint IS DISTINCT FROM OLD.fingerprint OR NEW.purpose IS DISTINCT FROM OLD.purpose OR
    NEW.reserved IS DISTINCT FROM OLD.reserved OR NEW.parent_request_id IS DISTINCT FROM OLD.parent_request_id OR
    NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.request_id IS DISTINCT FROM OLD.request_id THEN
   RAISE EXCEPTION 'billing execution snapshot is immutable' USING ERRCODE='23000';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS billing_execution_immutable ON billing.executions;
CREATE TRIGGER billing_execution_immutable BEFORE UPDATE OR DELETE ON billing.executions
FOR EACH ROW EXECUTE FUNCTION billing.immutable_snapshot();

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
 SELECT to_jsonb(pr) INTO p FROM billing.prices pr WHERE model=m AND enabled;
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

CREATE OR REPLACE FUNCTION billing.finish(t text,u text,rid text,outcome text,output_chars bigint DEFAULT NULL,
  token_usage jsonb DEFAULT NULL,actual_input_chars bigint DEFAULT NULL,why text DEFAULT '') RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE e billing.executions%ROWTYPE; raw_cost numeric:=0; fee bigint:=0; sf text; mode text;
  pending text; input_units bigint; output_units bigint;
BEGIN
 IF outcome IS NULL OR why IS NULL OR outcome NOT IN ('success','failed','cancelled','unknown') OR length(why)>200 OR
   (output_chars IS NOT NULL AND (output_chars<0 OR output_chars>100000000)) OR
   (actual_input_chars IS NOT NULL AND (actual_input_chars<0 OR actual_input_chars>100000000)) THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 PERFORM 1 FROM billing.wallets WHERE tenant_id=t AND user_id=u FOR UPDATE;
 SELECT * INTO e FROM billing.executions WHERE tenant_id=t AND user_id=u AND request_id=rid FOR UPDATE;
 -- Old requests predate billing. Their completion must not create a debit.
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',true,'legacy',true); END IF;
 sf:=jsonb_build_array(outcome,output_chars,token_usage,actual_input_chars,why)::text;
 IF e.status IN ('settled','released') THEN
   IF e.settlement_fingerprint IS NOT NULL AND e.settlement_fingerprint<>sf THEN
     RETURN jsonb_build_object('ok',false,'http',409,'code','billing_already_finalized');
   END IF;
   RETURN jsonb_build_object('ok',true,'replay',true,'execution',to_jsonb(e));
 END IF;
 mode:=e.price->>'mode';
 IF outcome='unknown' THEN pending:='pending_reconcile';
 ELSIF outcome='success' THEN
   IF mode='per_success' THEN raw_cost:=(e.price->>'unit_price')::numeric;
   ELSIF mode='characters' THEN
     IF output_chars IS NULL THEN pending:='pending_usage';
     ELSE raw_cost:=ceil((COALESCE(actual_input_chars,e.input_characters)::numeric*(e.price->>'input_price')::numeric+
        output_chars::numeric*(e.price->>'output_price')::numeric)/1000); END IF;
   ELSIF mode='tokens' THEN
     IF token_usage IS NULL OR jsonb_typeof(token_usage)<>'object' OR
       jsonb_typeof(token_usage->'prompt_tokens') IS DISTINCT FROM 'number' OR
       jsonb_typeof(token_usage->'completion_tokens') IS DISTINCT FROM 'number' OR
       NOT(COALESCE(token_usage->>'prompt_tokens','')~'^[0-9]{1,12}$') OR
       NOT(COALESCE(token_usage->>'completion_tokens','')~'^[0-9]{1,12}$') THEN pending:='pending_usage';
     ELSE
       input_units:=(token_usage->>'prompt_tokens')::bigint; output_units:=(token_usage->>'completion_tokens')::bigint;
       raw_cost:=ceil((input_units::numeric*(e.price->>'input_price')::numeric+output_units::numeric*(e.price->>'output_price')::numeric)/1000);
     END IF;
   END IF;
 END IF;
 IF pending IS NOT NULL THEN
   UPDATE billing.executions SET status=pending,output_characters=output_chars,usage=token_usage,
     input_characters=COALESCE(actual_input_chars,input_characters),reason=why,updated_at=now()
     WHERE tenant_id=t AND user_id=u AND request_id=rid RETURNING * INTO e;
   RETURN jsonb_build_object('ok',true,'pending',true,'execution',to_jsonb(e));
 END IF;
 IF outcome='success' AND e.purpose='user' THEN fee:=LEAST(raw_cost,e.reserved::numeric)::bigint; END IF;
 UPDATE billing.wallets SET balance=balance-fee,held=held-e.reserved,updated_at=now() WHERE tenant_id=t AND user_id=u;
 UPDATE billing.executions SET status=CASE WHEN outcome='success' THEN 'settled' ELSE 'released' END,
   charged=fee,output_characters=output_chars,input_characters=COALESCE(actual_input_chars,input_characters),
   usage=token_usage,cost_microcredits=raw_cost,capped=(e.purpose='user' AND raw_cost>e.reserved),
   settlement_fingerprint=sf,reason=why,updated_at=now()
   WHERE tenant_id=t AND user_id=u AND request_id=rid RETURNING * INTO e;
 INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,held_change,reason,metadata)
 VALUES(t,u,'finish:'||rid,CASE WHEN outcome='success' THEN 'settle' ELSE 'release' END,-fee,-e.reserved,why,
   jsonb_build_object('request_id',rid,'model',e.model,'purpose',e.purpose,'cost_microcredits',raw_cost,'capped',e.capped));
 RETURN billing.wallet_view(t,u)||jsonb_build_object('ok',true,'replay',false,'execution',to_jsonb(e));
END;
$$;

-- Unknown executions never create an invented charge. Release after 24 hours;
-- retain the execution and zero-debit audit entry for operational reconciliation.
CREATE OR REPLACE FUNCTION billing.reconcile(batch_size integer DEFAULT 100) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE item record; result jsonb; n integer:=0;
BEGIN
 FOR item IN SELECT tenant_id,user_id,request_id FROM billing.executions
   WHERE status IN ('reserved','pending_usage','pending_reconcile') AND reconcile_after<=now()
   ORDER BY tenant_id,user_id,request_id LIMIT LEAST(GREATEST(batch_size,1),1000)
 LOOP
   -- Lock in the same wallet -> execution order as reserve/finish.
   PERFORM 1 FROM billing.wallets WHERE tenant_id=item.tenant_id AND user_id=item.user_id FOR UPDATE;
   PERFORM 1 FROM billing.executions WHERE tenant_id=item.tenant_id AND user_id=item.user_id AND request_id=item.request_id
     AND status IN ('reserved','pending_usage','pending_reconcile') AND reconcile_after<=now() FOR UPDATE;
   IF FOUND THEN
     result:=billing.finish(item.tenant_id,item.user_id,item.request_id,'failed',NULL,NULL,NULL,'unconfirmed_after_24h');
     IF result->>'ok'='true' THEN n:=n+1; END IF;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('ok',true,'released',n);
END;
$$;
