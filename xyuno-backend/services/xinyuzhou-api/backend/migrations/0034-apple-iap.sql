-- Batch 7 (E3): Apple in-app purchase. A StoreKit transaction is verified offline on the server before anything is delivered,
-- and one Apple transaction id belongs to one order. Append-only: no existing row or function is rewritten, and the WeChat and
-- Alipay tables of v22 are untouched.
DO $$
DECLARE mode_check text;
BEGIN
  SELECT conname INTO STRICT mode_check FROM pg_constraint
    WHERE conrelid='product_orders'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%payment_mode%';
  EXECUTE format('ALTER TABLE product_orders DROP CONSTRAINT %I',mode_check);
  ALTER TABLE product_orders ADD CONSTRAINT product_orders_payment_mode_v34 CHECK(payment_mode IN ('sandbox','wechat','alipay','apple'));
EXCEPTION WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
  RAISE EXCEPTION 'expected exactly one product order payment mode check';
END $$;

-- Which App Store product sells a payment offer. Price, points and the first-recharge gift stay in payment_offers; this only maps.
CREATE TABLE apple_offers (
  tenant_id text NOT NULL, sku text NOT NULL, revision integer NOT NULL CHECK(revision>0),
  apple_product_id text NOT NULL CHECK(apple_product_id ~ '^[A-Za-z0-9._-]{1,100}$'),
  enabled boolean NOT NULL DEFAULT true, updated_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,sku,revision)
);
CREATE TRIGGER apple_offers_append_only BEFORE UPDATE OR DELETE ON apple_offers FOR EACH ROW EXECUTE FUNCTION payment_append_only();

-- One row per Apple order: what was frozen at creation and what the verified transaction said.
CREATE TABLE apple_orders (
  order_id text PRIMARY KEY REFERENCES product_orders(id),
  token uuid NOT NULL UNIQUE,
  bundle_id text NOT NULL,
  environment text NOT NULL CHECK(environment IN ('Sandbox','Production')),
  product_id text NOT NULL,
  source_digest bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  transaction_id text UNIQUE CHECK(transaction_id ~ '^[0-9]{1,64}$'),
  original_transaction_id text, storefront text, currency text,
  -- Apple reports the price in thousandths of the currency unit.
  price bigint,
  purchased_at timestamptz, received_at timestamptz, delivered_at timestamptz, revoked_at timestamptz, revocation_reason integer,
  tx_environment text CHECK(tx_environment IN ('Sandbox','Production')),
  review text, checked_at timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 8),
  CHECK(received_at IS NULL OR transaction_id IS NOT NULL),
  CHECK(delivered_at IS NULL OR received_at IS NOT NULL),
  CHECK(revoked_at IS NULL OR transaction_id IS NOT NULL)
);
CREATE INDEX apple_orders_open ON apple_orders(expires_at) WHERE delivered_at IS NULL AND revoked_at IS NULL AND review IS NULL;
CREATE INDEX apple_orders_unfinished ON apple_orders(checked_at NULLS FIRST,order_id) WHERE transaction_id IS NOT NULL AND delivered_at IS NULL AND revoked_at IS NULL AND review IS NULL;
CREATE FUNCTION apple_order_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF (NEW.order_id,NEW.token,NEW.bundle_id,NEW.environment,NEW.product_id,NEW.source_digest,NEW.expires_at)
     IS DISTINCT FROM (OLD.order_id,OLD.token,OLD.bundle_id,OLD.environment,OLD.product_id,OLD.source_digest,OLD.expires_at)
  THEN RAISE EXCEPTION 'apple order identity is frozen' USING ERRCODE='23000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER apple_order_frozen BEFORE UPDATE ON apple_orders FOR EACH ROW EXECUTE FUNCTION apple_order_frozen();

-- Every server notification Apple sent, once by its UUID. A replay finds the row and changes nothing.
CREATE TABLE apple_notifications (
  notification_uuid uuid PRIMARY KEY,
  notification_type text NOT NULL, subtype text,
  transaction_id text, order_id text REFERENCES product_orders(id),
  signed_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('settled','replay','revoked','review','unmatched','ignored')),
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER apple_notifications_append_only BEFORE UPDATE OR DELETE ON apple_notifications FOR EACH ROW EXECUTE FUNCTION payment_append_only();

-- How far the notification history has been read, per environment.
CREATE TABLE apple_recovery (
  environment text PRIMARY KEY CHECK(environment IN ('Sandbox','Production')),
  history_checked_until timestamptz NOT NULL
);
