-- Explicit bridge for the verified isolated local copy only; never auto-run.
ALTER TABLE product_tickets ADD COLUMN IF NOT EXISTS operator_read_at timestamptz;
CREATE INDEX IF NOT EXISTS product_tickets_admin_read ON product_tickets(operator_read_at,created_at,id);

-- Dashboard telemetry contains bounded metadata only. It must never receive
-- message text, memory text, mask copy, or other user-generated content.
CREATE TABLE IF NOT EXISTS product_usage_events (
  id text PRIMARY KEY,
  account_id text REFERENCES accounts(id) ON DELETE SET NULL,
  tenant_id text,
  feature text NOT NULL CHECK(feature IN (
    'session_progress','session_memory','session_save','identity_mask',
    'speaker_click','conversation_turn','regenerate','background_setting',
    'inner_os','work_view','work_like','work_collection','work_share'
  )),
  source text NOT NULL CHECK(source IN ('conversation','discovery','studio','library','profile','system','unknown')),
  result text NOT NULL CHECK(result IN ('success','failure','cancelled')),
  duration_ms integer NOT NULL CHECK(duration_ms BETWEEN 0 AND 300000),
  error_code text NOT NULL DEFAULT '' CHECK(length(error_code)<=120),
  publication_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_usage_events_time ON product_usage_events(created_at,feature,result);
CREATE INDEX IF NOT EXISTS product_usage_events_account ON product_usage_events(account_id,created_at);
CREATE INDEX IF NOT EXISTS product_usage_events_publication ON product_usage_events(publication_id,created_at);

-- A presence row is refreshed by the foreground heartbeat. The 60-second
-- snapshots are the source for real-time charts; event tables are not used.
CREATE TABLE IF NOT EXISTS dashboard_presence (
  presence_id text PRIMARY KEY,
  account_id text REFERENCES accounts(id) ON DELETE CASCADE,
  tenant_id text,
  kind text NOT NULL CHECK(kind IN ('login','guest')),
  active_session boolean NOT NULL DEFAULT false,
  voice_playing boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CHECK((kind='login' AND account_id IS NOT NULL) OR (kind='guest' AND account_id IS NULL))
);
CREATE INDEX IF NOT EXISTS dashboard_presence_recent ON dashboard_presence(last_seen_at,kind);
CREATE TABLE IF NOT EXISTS dashboard_online_snapshots (
  id text PRIMARY KEY,
  tenant_id text,
  captured_at timestamptz NOT NULL DEFAULT now(),
  logged_in_count integer NOT NULL CHECK(logged_in_count>=0),
  guest_count integer NOT NULL CHECK(guest_count>=0),
  active_sessions integer NOT NULL CHECK(active_sessions>=0),
  running_tasks integer NOT NULL CHECK(running_tasks>=0),
  voice_playing integer NOT NULL CHECK(voice_playing>=0)
);
CREATE INDEX IF NOT EXISTS dashboard_online_snapshots_time ON dashboard_online_snapshots(captured_at,tenant_id);

CREATE TABLE IF NOT EXISTS publication_push_weights (
  publication_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  multiplier_bps integer NOT NULL DEFAULT 10000 CHECK(multiplier_bps IN (10000,15000,20000,25000,30000)),
  expires_at timestamptz,
  reason text NOT NULL DEFAULT '' CHECK(length(reason)<=2000),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS publication_push_weights_tenant ON publication_push_weights(tenant_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS dashboard_weight_audits (
  id text PRIMARY KEY,
  actor_id text NOT NULL,
  tenant_id text NOT NULL,
  publication_id text NOT NULL,
  action text NOT NULL CHECK(action IN ('boost','revoke')),
  old_multiplier_bps integer NOT NULL CHECK(old_multiplier_bps IN (10000,15000,20000,25000,30000)),
  new_multiplier_bps integer NOT NULL CHECK(new_multiplier_bps IN (10000,15000,20000,25000,30000)),
  reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dashboard_weight_audits_publication ON dashboard_weight_audits(publication_id,created_at DESC);
CREATE FUNCTION dashboard_weight_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'dashboard weight audits are immutable'; END; $$;
CREATE TRIGGER dashboard_weight_audit_no_edit BEFORE UPDATE OR DELETE ON dashboard_weight_audits FOR EACH ROW EXECUTE FUNCTION dashboard_weight_audit_immutable();
