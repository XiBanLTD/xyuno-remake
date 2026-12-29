-- Batch 3: real payments. WeChat Native and Alipay page payment, merchant offers, verified receipts, and the
-- facts that stop an order for a human check. Append-only: nothing here rewrites an existing row or function.
DO $$
DECLARE mode_check text;
BEGIN
  SELECT conname INTO STRICT mode_check FROM pg_constraint
    WHERE conrelid='product_orders'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%payment_mode%';
  EXECUTE format('ALTER TABLE product_orders DROP CONSTRAINT %I',mode_check);
  ALTER TABLE product_orders ADD CONSTRAINT product_orders_payment_mode_v22 CHECK(payment_mode IN ('sandbox','wechat','alipay'));
EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
  RAISE EXCEPTION 'expected exactly one product order payment mode check';
END $$;
CREATE INDEX product_orders_payment_owner ON product_orders(account_id,product_id) WHERE payment_mode<>'sandbox';

CREATE FUNCTION payment_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN RAISE EXCEPTION '% is append-only',TG_TABLE_NAME USING ERRCODE='23000'; END $$;

-- Offers the operator publishes. One row per (tenant, sku, revision); the current offer is the highest revision.
CREATE TABLE payment_offers (
  tenant_id text NOT NULL, sku text NOT NULL, revision integer NOT NULL CHECK(revision>0),
  kind text NOT NULL CHECK(kind IN ('credits','membership')), name text NOT NULL,
  amount_minor integer NOT NULL CHECK(amount_minor BETWEEN 1 AND 2147483647),
  base_points integer NOT NULL DEFAULT 0 CHECK(base_points BETWEEN 0 AND 1000000),
  first_bonus_points integer NOT NULL DEFAULT 0 CHECK(first_bonus_points BETWEEN 0 AND 1000000),
  regular_bonus_points integer NOT NULL DEFAULT 0 CHECK(regular_bonus_points BETWEEN 0 AND 1000000),
  days integer CHECK(days IS NULL OR days BETWEEN 1 AND 3660),
  channels text[] NOT NULL DEFAULT '{}' CHECK(channels <@ ARRAY['wechat','alipay']),
  enabled boolean NOT NULL DEFAULT true, updated_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,sku,revision),
  CHECK((kind='credits' AND base_points>0 AND days IS NULL)
     OR (kind='membership' AND days IS NOT NULL AND base_points=0 AND first_bonus_points=0 AND regular_bonus_points=0)),
  CHECK(base_points+first_bonus_points<=1000000 AND base_points+regular_bonus_points<=1000000)
);
CREATE TRIGGER payment_offers_append_only BEFORE UPDATE OR DELETE ON payment_offers FOR EACH ROW EXECUTE FUNCTION payment_append_only();

-- One row per real order: what was frozen at creation and how far the channel has got.
CREATE TABLE payment_attempts (
  order_id text PRIMARY KEY REFERENCES product_orders(id),
  channel text NOT NULL CHECK(channel IN ('wechat','alipay')),
  merchant text NOT NULL, app_id text NOT NULL, out_trade_no text NOT NULL,
  total integer NOT NULL CHECK(total>0), currency text NOT NULL CHECK(currency='CNY'),
  trade_type text NOT NULL CHECK(trade_type IN ('NATIVE','PAGE','JSAPI')),
  source_digest bytea NOT NULL, expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','issued','open','closing','closed','received','delivered')),
  review text, code_url text, token uuid, due_at timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 8),
  last_result text, checked_at timestamptz, issued_at timestamptz, closed_at timestamptz, payer_hash text,
  UNIQUE(channel,merchant,out_trade_no),
  CHECK(state<>'ready' OR issued_at IS NULL)
);
CREATE INDEX payment_attempts_due ON payment_attempts(channel,merchant,due_at) WHERE due_at IS NOT NULL;
CREATE INDEX payment_attempts_unsettled ON payment_attempts(channel,merchant) WHERE review IS NOT NULL OR state NOT IN ('closed','delivered');
CREATE FUNCTION payment_attempt_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF (NEW.order_id,NEW.channel,NEW.merchant,NEW.app_id,NEW.out_trade_no,NEW.total,NEW.currency,NEW.trade_type,NEW.source_digest,NEW.expires_at)
     IS DISTINCT FROM (OLD.order_id,OLD.channel,OLD.merchant,OLD.app_id,OLD.out_trade_no,OLD.total,OLD.currency,OLD.trade_type,OLD.source_digest,OLD.expires_at)
  THEN RAISE EXCEPTION 'payment attempt identity is frozen' USING ERRCODE='23000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_attempt_frozen BEFORE UPDATE ON payment_attempts FOR EACH ROW EXECUTE FUNCTION payment_attempt_frozen();
CREATE TRIGGER payment_attempt_kept BEFORE DELETE ON payment_attempts FOR EACH ROW EXECUTE FUNCTION payment_append_only();

-- A verified payment fact. delivered_at NULL is the durable delivery queue. A channel transaction number belongs to
-- at most one original order: the second claim is refused by the database, not by a check in the application.
CREATE TABLE payment_receipts (
  order_id text PRIMARY KEY REFERENCES payment_attempts(order_id),
  channel text NOT NULL, merchant text NOT NULL, transaction_id text NOT NULL,
  total integer NOT NULL CHECK(total>0), payer_total integer CHECK(payer_total IS NULL OR payer_total BETWEEN 0 AND total),
  currency text NOT NULL CHECK(currency='CNY'),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(), delivered_at timestamptz,
  UNIQUE(channel,merchant,transaction_id),
  CHECK(delivered_at IS NULL OR delivered_at>=received_at)
);
CREATE FUNCTION payment_receipt_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF (NEW.order_id,NEW.channel,NEW.merchant,NEW.transaction_id,NEW.total,NEW.currency,NEW.received_at)
     IS DISTINCT FROM (OLD.order_id,OLD.channel,OLD.merchant,OLD.transaction_id,OLD.total,OLD.currency,OLD.received_at)
     OR (OLD.payer_total IS NOT NULL AND NEW.payer_total IS DISTINCT FROM OLD.payer_total)
     OR (OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS DISTINCT FROM OLD.delivered_at)
  THEN RAISE EXCEPTION 'payment receipt is frozen' USING ERRCODE='23000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_receipt_frozen BEFORE UPDATE ON payment_receipts FOR EACH ROW EXECUTE FUNCTION payment_receipt_frozen();
CREATE TRIGGER payment_receipt_kept BEFORE DELETE ON payment_receipts FOR EACH ROW EXECUTE FUNCTION payment_append_only();

CREATE TABLE payment_notifications (
  channel text NOT NULL, merchant text NOT NULL, notification_id text NOT NULL,
  order_id text NOT NULL REFERENCES payment_receipts(order_id), transaction_id text NOT NULL, status text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(channel,merchant,notification_id)
);
CREATE TRIGGER payment_notifications_append_only BEFORE UPDATE OR DELETE ON payment_notifications FOR EACH ROW EXECUTE FUNCTION payment_append_only();

-- Facts that stopped an order. The evidence is read-only; the conclusion records a person's decision and moves no money.
CREATE TABLE payment_reviews (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id),
  order_id text NOT NULL, peer_order_id text,
  kind text NOT NULL CHECK(kind IN ('discrepancy','refund_signal','trade_contested','apple_sandbox_unlisted')),
  channel text NOT NULL CHECK(channel IN ('wechat','alipay','apple')),
  evidence jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','concluded')),
  conclusion text CHECK(conclusion IN ('verified_paid','verified_unpaid','refund_handled','no_action')),
  reason text NOT NULL DEFAULT '', reviewed_by text,
  created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz,
  CHECK((status='pending')=(conclusion IS NULL))
);
CREATE UNIQUE INDEX payment_reviews_open ON payment_reviews(order_id,kind) WHERE status='pending';
CREATE INDEX payment_reviews_account ON payment_reviews(account_id,created_at DESC);
CREATE FUNCTION payment_review_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'payment reviews are kept' USING ERRCODE='23000'; END IF;
  IF (NEW.id,NEW.account_id,NEW.order_id,NEW.peer_order_id,NEW.kind,NEW.channel,NEW.evidence,NEW.created_at)
     IS DISTINCT FROM (OLD.id,OLD.account_id,OLD.order_id,OLD.peer_order_id,OLD.kind,OLD.channel,OLD.evidence,OLD.created_at)
     OR (OLD.status='concluded' AND (NEW.status,NEW.conclusion,NEW.reason,NEW.reviewed_by,NEW.decided_at)
       IS DISTINCT FROM (OLD.status,OLD.conclusion,OLD.reason,OLD.reviewed_by,OLD.decided_at))
  THEN RAISE EXCEPTION 'payment review evidence and conclusion are frozen' USING ERRCODE='23000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_review_frozen BEFORE UPDATE OR DELETE ON payment_reviews FOR EACH ROW EXECUTE FUNCTION payment_review_frozen();
-- The existing case archive function captures the immutable submission and every state event of this table.
CREATE TRIGGER archive_payment_reviews AFTER INSERT OR UPDATE OR DELETE ON payment_reviews FOR EACH ROW EXECUTE FUNCTION capture_case_archive('payment_review');
