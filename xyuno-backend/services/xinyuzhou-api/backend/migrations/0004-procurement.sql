CREATE TABLE procurement_accounts (
  id text PRIMARY KEY, name text NOT NULL, vendor text NOT NULL CHECK(vendor IN ('qwen','deepseek','lingxin')),
  unit text NOT NULL, threshold numeric(24,8) NOT NULL CHECK(threshold>=0),
  revision integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
  sync_id text, attempted_at timestamptz, sync_state text NOT NULL DEFAULT 'manual'
);
-- One legacy gateway serves the reserved Lingxin route.
CREATE UNIQUE INDEX procurement_lingxin_gateway ON procurement_accounts(vendor) WHERE vendor='lingxin';
CREATE TABLE procurement_connections (
  provider_id text PRIMARY KEY REFERENCES model_providers(id), account_id text NOT NULL REFERENCES procurement_accounts(id)
);
CREATE INDEX procurement_account_keys ON procurement_connections(account_id,provider_id);
CREATE TABLE procurement_rates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, account_id text NOT NULL REFERENCES procurement_accounts(id),
  model text NOT NULL, effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  input_rate numeric(24,8) NOT NULL, cached_rate numeric(24,8) NOT NULL, output_rate numeric(24,8) NOT NULL,
  call_rate numeric(24,8) NOT NULL
);
CREATE INDEX procurement_rate_lookup ON procurement_rates(account_id,model,effective_at DESC,id DESC);
CREATE TABLE procurement_calls (
  user_account text NOT NULL, request_id text NOT NULL, account_id text NOT NULL REFERENCES procurement_accounts(id),
  model text NOT NULL, started_at timestamptz NOT NULL DEFAULT clock_timestamp(), rate_id bigint REFERENCES procurement_rates(id),
  PRIMARY KEY(user_account,request_id),
  FOREIGN KEY(user_account,request_id) REFERENCES provider_executions(account_id,request_id) ON DELETE CASCADE
);
CREATE INDEX procurement_daily_calls ON procurement_calls(account_id,started_at);
CREATE TABLE procurement_balances (
  account_id text NOT NULL REFERENCES procurement_accounts(id), reference text NOT NULL, balance numeric(24,8) NOT NULL,
  observed_at timestamptz NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source text NOT NULL, paid numeric(24,8), granted numeric(24,8), available boolean,
  PRIMARY KEY(account_id,reference)
);
CREATE INDEX procurement_latest_balance ON procurement_balances(account_id,observed_at DESC,recorded_at DESC);
CREATE TABLE procurement_bills (
  account_id text NOT NULL REFERENCES procurement_accounts(id), day date NOT NULL, reference text NOT NULL,
  amount numeric(24,8) NOT NULL, PRIMARY KEY(account_id,day), UNIQUE(account_id,reference)
);
CREATE TABLE procurement_operations (
  id text PRIMARY KEY, fingerprint text NOT NULL, result jsonb NOT NULL
);
