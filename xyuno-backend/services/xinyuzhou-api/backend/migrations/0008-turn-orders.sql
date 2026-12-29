-- Batch 2 (D1): operator price versions and per-turn orders with frozen prices.
-- A turn order reserves its shares from four balances, then settles on success or releases on failure.
-- An order whose outcome is unknown past its deadline is released; nothing is ever charged by guess.
CREATE TABLE IF NOT EXISTS billing.purpose_prices (
  revision integer PRIMARY KEY CHECK(revision>0),
  rules jsonb NOT NULL CHECK(jsonb_typeof(rules)='array'),
  settings jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(settings)='object'),
  updated_by text NOT NULL,
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS billing.chat_turns (
  action_id text PRIMARY KEY,
  account_id text NOT NULL, tenant_id text NOT NULL, user_id text NOT NULL,
  intent text NOT NULL,
  operation text NOT NULL CHECK(operation IN ('turn','replace','candidate','rewrite','summary','short','long','regenerate')),
  model text NOT NULL, model_revision integer NOT NULL DEFAULT 0, purpose_revision integer NOT NULL DEFAULT 0,
  price bigint NOT NULL DEFAULT 0 CHECK(price BETWEEN 0 AND 9000000000000000),
  free_price bigint NOT NULL DEFAULT 0 CHECK(free_price BETWEEN 0 AND 9000000000000000),
  general_share bigint NOT NULL DEFAULT 0 CHECK(general_share>=0),
  free_share bigint NOT NULL DEFAULT 0 CHECK(free_share>=0),
  timed_share bigint NOT NULL DEFAULT 0 CHECK(timed_share>=0),
  timed_general_share bigint NOT NULL DEFAULT 0 CHECK(timed_general_share>=0),
  state text NOT NULL CHECK(state IN ('reserved','charged','released','free','rejected')),
  reason text NOT NULL DEFAULT '',
  request_id text NOT NULL DEFAULT '',
  free_quota_day date,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline timestamptz NOT NULL,
  decided_at timestamptz,
  FOREIGN KEY(tenant_id,user_id) REFERENCES billing.wallets,
  CHECK(timed_share<=free_share AND timed_general_share<=general_share),
  CHECK(free_price=0 OR price>0)
);
CREATE INDEX IF NOT EXISTS chat_turns_due ON billing.chat_turns(deadline) WHERE state IN ('reserved','free') AND decided_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_turns_owner ON billing.chat_turns(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS chat_turns_request ON billing.chat_turns(account_id,request_id) WHERE request_id<>'';
CREATE INDEX IF NOT EXISTS chat_turns_free_day ON billing.chat_turns(account_id,free_quota_day) WHERE free_quota_day IS NOT NULL;
CREATE TABLE IF NOT EXISTS billing.timed_allocations (
  action_id text NOT NULL REFERENCES billing.chat_turns(action_id),
  grant_id bigint NOT NULL REFERENCES billing.timed_grants(id),
  amount bigint NOT NULL CHECK(amount>0),
  PRIMARY KEY(action_id,grant_id)
);

CREATE OR REPLACE FUNCTION billing.immutable_price_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'billing price versions are append-only' USING ERRCODE='23000'; END;
$$;
DROP TRIGGER IF EXISTS purpose_prices_immutable ON billing.purpose_prices;
CREATE TRIGGER purpose_prices_immutable BEFORE UPDATE OR DELETE ON billing.purpose_prices
FOR EACH ROW EXECUTE FUNCTION billing.immutable_price_version();
-- The frozen quote of an order never changes; only its decision fields and deadline move.
CREATE OR REPLACE FUNCTION billing.immutable_turn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'billing turn orders are immutable' USING ERRCODE='23000'; END IF;
 IF (to_jsonb(NEW)-'state'-'reason'-'decided_at'-'deadline') IS DISTINCT FROM (to_jsonb(OLD)-'state'-'reason'-'decided_at'-'deadline') THEN
   RAISE EXCEPTION 'billing turn order snapshot is immutable' USING ERRCODE='23000';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS chat_turns_immutable ON billing.chat_turns;
CREATE TRIGGER chat_turns_immutable BEFORE UPDATE OR DELETE ON billing.chat_turns
FOR EACH ROW EXECUTE FUNCTION billing.immutable_turn();

-- Take `need` from one bucket's unexpired batches, earliest expiry first, and record where it came from.
CREATE OR REPLACE FUNCTION billing.timed_hold(t text,u text,aid text,source_bucket text,need bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE batch record; take bigint; left_over bigint:=need;
BEGIN
 IF need<=0 THEN RETURN; END IF;
 FOR batch IN SELECT id,remaining-held AS usable FROM billing.timed_grants
   WHERE tenant_id=t AND user_id=u AND bucket=source_bucket AND remaining>held AND expires_at>clock_timestamp()
   ORDER BY expires_at,id FOR UPDATE
 LOOP
   take:=LEAST(batch.usable,left_over);
   INSERT INTO billing.timed_allocations(action_id,grant_id,amount) VALUES(aid,batch.id,take);
   UPDATE billing.timed_grants SET held=held+take WHERE id=batch.id;
   left_over:=left_over-take;
   EXIT WHEN left_over=0;
 END LOOP;
 IF left_over<>0 THEN RAISE EXCEPTION 'timed allocation mismatch' USING ERRCODE='23000'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION billing.turn_view(aid text) RETURNS jsonb
LANGUAGE sql AS $$
 SELECT to_jsonb(o)||jsonb_build_object('wallet',billing.wallet_balances(o.tenant_id,o.user_id)) FROM billing.chat_turns o WHERE o.action_id=aid;
$$;

CREATE OR REPLACE FUNCTION billing.turn_reserve(t text,u text,account text,aid text,intent_hash text,op text,m text,model_rev integer,purpose_rev integer,
  price_micro bigint,free_price_micro bigint,general_limit bigint DEFAULT 0,quota_day date DEFAULT NULL,quota_limit integer DEFAULT NULL,
  ttl_seconds integer DEFAULT 1200,req_id text DEFAULT '') RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE w billing.wallets%ROWTYPE; o billing.chat_turns%ROWTYPE; tf bigint; tg bigint; free_av bigint; gen_av bigint;
  timed bigint:=0; free_total bigint:=0; general bigint:=0; timed_general bigint:=0; used integer; denied text; code_http integer; new_state text;
BEGIN
 IF t IS NULL OR u IS NULL OR account IS NULL OR aid IS NULL OR intent_hash IS NULL OR op IS NULL OR m IS NULL OR model_rev IS NULL OR purpose_rev IS NULL
   OR price_micro IS NULL OR free_price_micro IS NULL OR general_limit IS NULL OR ttl_seconds IS NULL OR req_id IS NULL
   OR t='' OR u='' OR account='' OR length(aid) NOT BETWEEN 1 AND 200 OR length(intent_hash)>256 OR length(m) NOT BETWEEN 1 AND 200 OR length(req_id)>180
   OR op NOT IN ('turn','replace','candidate','rewrite','summary','short','long','regenerate') OR model_rev<0 OR purpose_rev<0
   OR price_micro NOT BETWEEN 0 AND 9000000000000000 OR free_price_micro NOT BETWEEN 0 AND 9000000000000000
   OR (free_price_micro>0 AND price_micro=0) OR general_limit NOT BETWEEN 0 AND 9000000000000000
   OR ttl_seconds NOT BETWEEN 1 AND 86400 OR (quota_limit IS NOT NULL AND (quota_limit<1 OR quota_day IS NULL)) THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 INSERT INTO billing.wallets(tenant_id,user_id) VALUES(t,u) ON CONFLICT DO NOTHING;
 SELECT * INTO w FROM billing.wallets WHERE tenant_id=t AND user_id=u FOR UPDATE;
 SELECT * INTO o FROM billing.chat_turns WHERE action_id=aid FOR UPDATE;
 IF FOUND THEN
   IF o.account_id<>account OR o.tenant_id<>t OR o.user_id<>u OR o.intent<>intent_hash THEN
     RETURN jsonb_build_object('ok',false,'http',409,'code','idempotency_conflict');
   END IF;
   IF o.state='rejected' THEN
     RETURN jsonb_build_object('ok',false,'http',CASE WHEN o.reason='free_daily_limit' THEN 409 ELSE 402 END,'code',o.reason,'replay',true,'order',billing.turn_view(aid));
   END IF;
   RETURN jsonb_build_object('ok',true,'replay',true,'order',billing.turn_view(aid));
 END IF;
 PERFORM billing.expire_timed(t,u);
 SELECT COALESCE(sum(remaining-held) FILTER (WHERE bucket='free'),0),COALESCE(sum(remaining-held) FILTER (WHERE bucket='general'),0) INTO tf,tg
   FROM billing.timed_grants WHERE tenant_id=t AND user_id=u AND remaining>held AND expires_at>clock_timestamp();
 free_av:=w.free_balance-w.free_held;gen_av:=w.balance-w.held;
 IF quota_limit IS NOT NULL THEN
   SELECT count(*) INTO used FROM billing.chat_turns WHERE account_id=account AND free_quota_day=quota_day
     AND operation IN ('turn','replace','candidate','rewrite')
     AND (state IN ('charged','free') OR (state='reserved' AND deadline>clock_timestamp()));
   IF used>=quota_limit THEN denied:='free_daily_limit'; END IF;
 END IF;
 IF denied IS NULL THEN
   IF free_price_micro>0 THEN
     timed:=LEAST(tf,free_price_micro);
     free_total:=timed+LEAST(free_av,free_price_micro-timed);
     -- Only the final share rounds, and it rounds up: the free part is never worth more than its rate.
     general:=div(price_micro::numeric*(free_price_micro-free_total)+free_price_micro-1,free_price_micro::numeric)::bigint;
   ELSE
     general:=price_micro;
   END IF;
   timed_general:=LEAST(tg,general);
   IF free_price_micro>0 AND general>general_limit THEN denied:='free_balance_insufficient';
   ELSIF gen_av<general-timed_general THEN denied:='insufficient_balance';
   END IF;
 END IF;
 IF denied IS NOT NULL THEN
   INSERT INTO billing.chat_turns(action_id,account_id,tenant_id,user_id,intent,operation,model,model_revision,purpose_revision,price,free_price,
     state,reason,request_id,deadline)
   VALUES(aid,account,t,u,intent_hash,op,m,model_rev,purpose_rev,price_micro,free_price_micro,'rejected',denied,req_id,clock_timestamp());
   code_http:=CASE WHEN denied='free_daily_limit' THEN 409 ELSE 402 END;
   RETURN jsonb_build_object('ok',false,'http',code_http,'code',denied,'replay',false,'order',billing.turn_view(aid),
     'required_general',general,'free_share',free_total);
 END IF;
 new_state:=CASE WHEN price_micro>0 THEN 'reserved' ELSE 'free' END;
 INSERT INTO billing.chat_turns(action_id,account_id,tenant_id,user_id,intent,operation,model,model_revision,purpose_revision,price,free_price,
   general_share,free_share,timed_share,timed_general_share,state,request_id,free_quota_day,deadline,decided_at)
 VALUES(aid,account,t,u,intent_hash,op,m,model_rev,purpose_rev,price_micro,free_price_micro,general,free_total,timed,timed_general,new_state,req_id,
   quota_day,clock_timestamp()+make_interval(secs=>ttl_seconds),NULL);
 IF new_state='reserved' THEN
   UPDATE billing.wallets SET held=held+(general-timed_general),free_held=free_held+(free_total-timed),updated_at=now() WHERE tenant_id=t AND user_id=u;
   PERFORM billing.timed_hold(t,u,aid,'free',timed);
   PERFORM billing.timed_hold(t,u,aid,'general',timed_general);
   INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,held_change,free_held_change,timed_held_change,timed_general_held_change,reason,metadata)
   VALUES(t,u,'chat:hold:'||aid,'reserve',0,general-timed_general,free_total-timed,timed,timed_general,'chat_turn',
     jsonb_build_object('action_id',aid,'model',m,'operation',op,'price',price_micro,'free_price',free_price_micro,'purpose_revision',purpose_rev));
 END IF;
 RETURN jsonb_build_object('ok',true,'replay',false,'order',billing.turn_view(aid));
END;
$$;

-- Shared end of an order. Locks wallet, then order; the order must still be reserved to move funds.
CREATE OR REPLACE FUNCTION billing.turn_end(aid text,outcome text,why text) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE o billing.chat_turns%ROWTYPE; owner_t text; owner_u text; perm_general bigint; perm_free bigint; sign integer;
BEGIN
 IF aid IS NULL OR outcome NOT IN ('settle','release') OR why IS NULL OR length(why)>200 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 SELECT tenant_id,user_id INTO owner_t,owner_u FROM billing.chat_turns WHERE action_id=aid;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'http',404,'code','turn_not_found'); END IF;
 PERFORM 1 FROM billing.wallets WHERE tenant_id=owner_t AND user_id=owner_u FOR UPDATE;
 SELECT * INTO o FROM billing.chat_turns WHERE action_id=aid FOR UPDATE;
 -- A free order moves no funds. Success keeps it counted for the day's FREE limit; failure gives the count back.
 IF o.state='free' AND o.decided_at IS NULL THEN
   UPDATE billing.chat_turns SET state=CASE WHEN outcome='settle' THEN 'free' ELSE 'released' END,reason=why,decided_at=clock_timestamp() WHERE action_id=aid;
   RETURN jsonb_build_object('ok',true,'replay',false,'order',billing.turn_view(aid));
 END IF;
 IF o.state<>'reserved' THEN
   RETURN jsonb_build_object('ok',true,'replay',true,'order',billing.turn_view(aid));
 END IF;
 perm_general:=o.general_share-o.timed_general_share;perm_free:=o.free_share-o.timed_share;sign:=CASE WHEN outcome='settle' THEN 1 ELSE 0 END;
 UPDATE billing.wallets SET balance=balance-perm_general*sign,held=held-perm_general,
   free_balance=free_balance-perm_free*sign,free_held=free_held-perm_free,updated_at=now() WHERE tenant_id=owner_t AND user_id=owner_u;
 UPDATE billing.timed_grants g SET held=g.held-a.amount,remaining=g.remaining-a.amount*sign
   FROM billing.timed_allocations a WHERE a.action_id=aid AND g.id=a.grant_id;
 UPDATE billing.chat_turns SET state=CASE WHEN outcome='settle' THEN 'charged' ELSE 'released' END,reason=why,decided_at=clock_timestamp() WHERE action_id=aid;
 INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,held_change,free_amount,free_held_change,timed_amount,timed_held_change,
   timed_general_amount,timed_general_held_change,reason,metadata)
 VALUES(owner_t,owner_u,'chat:end:'||aid,outcome,-perm_general*sign,-perm_general,-perm_free*sign,-perm_free,-o.timed_share*sign,-o.timed_share,
   -o.timed_general_share*sign,-o.timed_general_share,'chat_turn',
   jsonb_build_object('action_id',aid,'model',o.model,'operation',o.operation,'price',o.price,'free_price',o.free_price,'purpose_revision',o.purpose_revision,'why',why));
 PERFORM billing.expire_timed(owner_t,owner_u);
 RETURN jsonb_build_object('ok',true,'replay',false,'order',billing.turn_view(aid));
END;
$$;
CREATE OR REPLACE FUNCTION billing.turn_settle(aid text) RETURNS jsonb LANGUAGE sql AS $$ SELECT billing.turn_end(aid,'settle','accepted'); $$;
CREATE OR REPLACE FUNCTION billing.turn_release(aid text,why text DEFAULT 'released') RETURNS jsonb LANGUAGE sql AS $$ SELECT billing.turn_end(aid,'release',why); $$;

-- A task that is still running keeps its hold; the deadline moves, never past 24 hours after creation.
CREATE OR REPLACE FUNCTION billing.turn_defer(aid text,seconds integer) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE owner_t text; owner_u text; o billing.chat_turns%ROWTYPE;
BEGIN
 IF aid IS NULL OR seconds IS NULL OR seconds NOT BETWEEN 1 AND 86400 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 SELECT tenant_id,user_id INTO owner_t,owner_u FROM billing.chat_turns WHERE action_id=aid;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'http',404,'code','turn_not_found'); END IF;
 PERFORM 1 FROM billing.wallets WHERE tenant_id=owner_t AND user_id=owner_u FOR UPDATE;
 SELECT * INTO o FROM billing.chat_turns WHERE action_id=aid FOR UPDATE;
 IF o.state IN ('reserved','free') AND o.decided_at IS NULL THEN
   UPDATE billing.chat_turns SET deadline=LEAST(created_at+interval '24 hours',GREATEST(deadline,clock_timestamp()+make_interval(secs=>seconds))) WHERE action_id=aid;
 END IF;
 RETURN jsonb_build_object('ok',true,'order',billing.turn_view(aid));
END;
$$;

-- Release every reserved order past its deadline. Unknown outcomes never become a charge.
CREATE OR REPLACE FUNCTION billing.turn_reconcile(batch_size integer DEFAULT 100) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE item record; result jsonb; n integer:=0;
BEGIN
 FOR item IN SELECT action_id,tenant_id,user_id FROM billing.chat_turns WHERE state IN ('reserved','free') AND decided_at IS NULL AND deadline<=clock_timestamp()
   ORDER BY deadline,action_id LIMIT LEAST(GREATEST(batch_size,1),1000)
 LOOP
   PERFORM 1 FROM billing.wallets WHERE tenant_id=item.tenant_id AND user_id=item.user_id FOR UPDATE;
   PERFORM 1 FROM billing.chat_turns WHERE action_id=item.action_id AND state IN ('reserved','free') AND decided_at IS NULL AND deadline<=clock_timestamp() FOR UPDATE;
   IF FOUND THEN
     result:=billing.turn_release(item.action_id,'unconfirmed');
     IF result->>'ok'='true' AND result->>'replay'='false' THEN n:=n+1; END IF;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('ok',true,'released',n);
END;
$$;
