-- Batch 2 (D2): permanent free balance, per-bucket ledger columns and the Beijing 04:00 reward day.
-- Append only. billing.adjust, reserve, finish, reconcile and wallet_view keep their definitions; the new
-- balances use new columns and new functions. Existing wallets and entries get zero in every new column.
ALTER TABLE billing.wallets
  ADD COLUMN IF NOT EXISTS free_balance bigint NOT NULL DEFAULT 0 CHECK(free_balance BETWEEN 0 AND 9000000000000000),
  ADD COLUMN IF NOT EXISTS free_held bigint NOT NULL DEFAULT 0 CHECK(free_held BETWEEN 0 AND free_balance);
ALTER TABLE billing.entries
  ADD COLUMN IF NOT EXISTS free_amount bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_held_change bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS timed_amount bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS timed_held_change bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS timed_general_amount bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS timed_general_held_change bigint NOT NULL DEFAULT 0;

-- A reward day runs from 04:00 to the next 04:00 Beijing time. Used by FREE counts, check-in,
-- membership daily rewards and the expiry of timed batches, so no caller computes dates itself.
CREATE OR REPLACE FUNCTION billing.reward_day(at timestamptz DEFAULT clock_timestamp()) RETURNS date
LANGUAGE sql IMMUTABLE AS $$
 SELECT (((at) AT TIME ZONE 'Asia/Shanghai') - interval '4 hours')::date;
$$;
CREATE OR REPLACE FUNCTION billing.next_reset(at timestamptz DEFAULT clock_timestamp()) RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$
 SELECT ((billing.reward_day(at) + 1 + time '04:00') AT TIME ZONE 'Asia/Shanghai');
$$;

-- Permanent free credit. Same validation and idempotency as billing.adjust, on the free bucket.
-- An operation id that already posted to the general balance conflicts instead of posting twice.
CREATE OR REPLACE FUNCTION billing.adjust_free(t text,u text,op text,delta bigint,why text,meta jsonb DEFAULT '{}') RETURNS jsonb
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
   IF e.amount<>0 OR e.free_amount<>delta OR e.reason<>why OR e.metadata<>meta THEN
     RETURN jsonb_build_object('ok',false,'http',409,'code','idempotency_conflict');
   END IF;
   RETURN billing.wallet_view(t,u)||jsonb_build_object('free_balance',w.free_balance,'free_held',w.free_held,'free_available',w.free_balance-w.free_held,
     'ok',true,'replay',true,'entry_id',e.id);
 END IF;
 IF w.free_balance+delta::numeric>9000000000000000 THEN
   RETURN jsonb_build_object('ok',false,'http',400,'code','balance_limit');
 END IF;
 IF w.free_balance-w.free_held+delta::numeric<0 THEN
   RETURN jsonb_build_object('ok',false,'http',402,'code','insufficient_balance');
 END IF;
 UPDATE billing.wallets SET free_balance=free_balance+delta,updated_at=now() WHERE tenant_id=t AND user_id=u RETURNING * INTO w;
 INSERT INTO billing.entries(tenant_id,user_id,operation_id,kind,amount,free_amount,reason,metadata)
 VALUES(t,u,'adjust:'||op,CASE WHEN delta>0 THEN 'credit' ELSE 'debit' END,0,delta,why,meta) RETURNING * INTO e;
 RETURN billing.wallet_view(t,u)||jsonb_build_object('free_balance',w.free_balance,'free_held',w.free_held,'free_available',w.free_balance-w.free_held,
   'ok',true,'replay',false,'entry_id',e.id);
END;
$$;
