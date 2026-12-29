-- Batch 2 (D2): expiring credit batches. Two buckets: 'free' (timed free) and 'general' (timed general).
-- Every batch expires at the next Beijing 04:00. All writes run under the owner's wallet row lock.
CREATE TABLE IF NOT EXISTS billing.timed_grants (
  id bigserial PRIMARY KEY, tenant_id text NOT NULL, user_id text NOT NULL,
  operation_id text NOT NULL, bucket text NOT NULL CHECK(bucket IN ('free','general')),
  reason text NOT NULL, metadata jsonb NOT NULL,
  requested bigint NOT NULL CHECK(requested BETWEEN 1 AND 9000000000000000),
  granted bigint NOT NULL CHECK(granted BETWEEN 1 AND requested),
  remaining bigint NOT NULL CHECK(remaining BETWEEN 0 AND granted),
  held bigint NOT NULL DEFAULT 0 CHECK(held BETWEEN 0 AND remaining),
  issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK(expires_at>issued_at),
  policy_revision integer NOT NULL DEFAULT 0,
  UNIQUE(tenant_id,user_id,operation_id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES billing.wallets
);
CREATE INDEX IF NOT EXISTS timed_grants_owner ON billing.timed_grants(tenant_id,user_id,bucket,expires_at,id) WHERE remaining>0;
CREATE INDEX IF NOT EXISTS timed_grants_due ON billing.timed_grants(expires_at,id) WHERE remaining>held;

-- Caller holds the wallet row lock. An expired batch keeps only the part a turn still holds; that part
-- leaves with the turn's decision. Returns the number of batches that lost balance.
CREATE OR REPLACE FUNCTION billing.expire_timed(t text,u text) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
 WITH due AS (
   SELECT id,remaining-held AS expired FROM billing.timed_grants
   WHERE tenant_id=t AND user_id=u AND remaining>held AND expires_at<=clock_timestamp() FOR UPDATE
 ), closed AS (
   UPDATE billing.timed_grants g SET remaining=g.held FROM due WHERE g.id=due.id
   RETURNING g.id,g.tenant_id,g.user_id,g.expires_at,g.remaining,g.bucket,due.expired
 ), posted AS (
   INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,timed_amount,timed_general_amount,reason,metadata)
   SELECT tenant_id,user_id,'expire:'||id||':'||remaining,'debit',0,
     CASE WHEN bucket='free' THEN -expired ELSE 0 END,CASE WHEN bucket='general' THEN -expired ELSE 0 END,'point_expiry',
     jsonb_build_object('batch_id',id::text,'bucket',bucket,'expires_at',expires_at) FROM closed RETURNING 1
 )
 SELECT count(*) INTO n FROM posted;
 RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION billing.timed_view(t text,u text,at_time timestamptz,source_bucket text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
 WITH batches AS (
   SELECT expires_at,sum(held) frozen,sum(CASE WHEN expires_at>at_time THEN remaining-held ELSE 0 END) usable
   FROM billing.timed_grants WHERE tenant_id=t AND user_id=u AND remaining>0 AND bucket=source_bucket GROUP BY expires_at
 )
 SELECT jsonb_build_object('as_of',at_time,'available',coalesce(sum(usable),0),'held',coalesce(sum(frozen),0),
   'next_expiry',(SELECT jsonb_build_object('expires_at',expires_at,'available',usable) FROM batches WHERE usable>0 ORDER BY expires_at LIMIT 1))
 FROM batches;
$$;

-- All four balances in one read. wallet_view keeps its original shape.
CREATE OR REPLACE FUNCTION billing.wallet_balances(t text,u text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('balance',COALESCE(w.balance,0),'held',COALESCE(w.held,0),'available',COALESCE(w.balance-w.held,0),
   'free_balance',COALESCE(w.free_balance,0),'free_held',COALESCE(w.free_held,0),'free_available',COALESCE(w.free_balance-w.free_held,0),
   'timed_free',billing.timed_view(t,u,clock_timestamp(),'free'),'timed_general',billing.timed_view(t,u,clock_timestamp(),'general'),
   'currency','sandbox_microcredits','units_per_point',1000000)
 FROM (SELECT 1) seed LEFT JOIN billing.wallets w ON w.tenant_id=t AND w.user_id=u;
$$;

-- Issue one batch. limit_micro is the holding limit for the bucket (unexpired remaining, including
-- the held part); partial says whether an over-limit request is cut to the room left or refused.
CREATE OR REPLACE FUNCTION billing.issue_timed(t text,u text,op text,amount bigint,why text,meta jsonb,bucket_name text,
  limit_micro bigint,partial boolean DEFAULT true,quantum bigint DEFAULT 1,policy_rev integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE w billing.wallets%ROWTYPE; g billing.timed_grants%ROWTYPE; held_total bigint; room bigint; given bigint; issued timestamptz;
BEGIN
 IF t IS NULL OR u IS NULL OR op IS NULL OR amount IS NULL OR why IS NULL OR meta IS NULL OR bucket_name IS NULL OR limit_micro IS NULL
   OR partial IS NULL OR quantum IS NULL OR policy_rev IS NULL OR t='' OR u='' OR length(op) NOT BETWEEN 1 AND 180
   OR amount<1 OR amount>9000000000000000 OR length(why)>200 OR jsonb_typeof(meta)<>'object' OR length(meta::text)>16000
   OR bucket_name NOT IN ('free','general') OR limit_micro<1 OR limit_micro>9000000000000000 OR quantum<1 OR policy_rev<0 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','invalid_billing_operation');
 END IF;
 INSERT INTO billing.wallets(tenant_id,user_id) VALUES(t,u) ON CONFLICT DO NOTHING;
 SELECT * INTO w FROM billing.wallets WHERE tenant_id=t AND user_id=u FOR UPDATE;
 SELECT * INTO g FROM billing.timed_grants WHERE tenant_id=t AND user_id=u AND operation_id=op;
 IF FOUND THEN
   IF g.requested<>amount OR g.reason<>why OR g.metadata<>meta OR g.bucket<>bucket_name THEN
     RETURN jsonb_build_object('ok',false,'http',409,'code','idempotency_conflict');
   END IF;
   RETURN jsonb_build_object('ok',true,'replay',true,'batch_id',g.id,'granted',g.granted,'expires_at',g.expires_at);
 END IF;
 IF EXISTS(SELECT 1 FROM billing.entries WHERE tenant_id=t AND user_id=u AND operation_id='adjust:'||op) THEN
   RETURN jsonb_build_object('ok',false,'http',409,'code','idempotency_conflict');
 END IF;
 PERFORM billing.expire_timed(t,u);
 SELECT COALESCE(sum(remaining),0) INTO held_total FROM billing.timed_grants
   WHERE tenant_id=t AND user_id=u AND bucket=bucket_name AND remaining>0 AND expires_at>clock_timestamp();
 room:=limit_micro-held_total;
 given:=LEAST(amount,(GREATEST(room,0)/quantum)*quantum);
 IF given<=0 OR (given<amount AND NOT partial) THEN
   RETURN jsonb_build_object('ok',false,'http',409,'code','timed_balance_limit');
 END IF;
 issued:=clock_timestamp();
 INSERT INTO billing.timed_grants(tenant_id,user_id,operation_id,bucket,reason,metadata,requested,granted,remaining,issued_at,expires_at,policy_revision)
 VALUES(t,u,op,bucket_name,why,meta,amount,given,given,issued,billing.next_reset(issued),policy_rev) RETURNING * INTO g;
 INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,timed_amount,timed_general_amount,reason,metadata)
 VALUES(t,u,'adjust:'||op,'credit',0,CASE WHEN bucket_name='free' THEN given ELSE 0 END,CASE WHEN bucket_name='general' THEN given ELSE 0 END,why,
   meta||jsonb_build_object('batch_id',g.id,'bucket',bucket_name,'expires_at',g.expires_at,'policy_revision',policy_rev));
 RETURN jsonb_build_object('ok',true,'replay',false,'batch_id',g.id,'granted',g.granted,'expires_at',g.expires_at);
END;
$$;

-- For the one scheduler: expire due batches of up to batch_size wallets, skipping wallets that are busy.
CREATE OR REPLACE FUNCTION billing.sweep_timed(batch_size integer DEFAULT 100) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE item record; n integer:=0; wallets integer:=0;
BEGIN
 FOR item IN SELECT DISTINCT tenant_id,user_id FROM billing.timed_grants
   WHERE remaining>held AND expires_at<=clock_timestamp() ORDER BY tenant_id,user_id LIMIT LEAST(GREATEST(batch_size,1),1000)
 LOOP
   PERFORM 1 FROM billing.wallets WHERE tenant_id=item.tenant_id AND user_id=item.user_id FOR UPDATE SKIP LOCKED;
   IF FOUND THEN n:=n+billing.expire_timed(item.tenant_id,item.user_id); wallets:=wallets+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('ok',true,'wallets',wallets,'expired',n);
END;
$$;
