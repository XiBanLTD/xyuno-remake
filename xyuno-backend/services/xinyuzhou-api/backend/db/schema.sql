CREATE TABLE IF NOT EXISTS accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  upstream_user_id text NOT NULL,
  display jsonb NOT NULL DEFAULT '{}',
  preferences jsonb NOT NULL DEFAULT '{}',
  profile_settings jsonb NOT NULL DEFAULT '{"extraction_enabled":true,"injection_enabled":true}',
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, upstream_user_id)
);
-- Identity tombstones retain these fields after suspension/deactivation.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS xiaohongshu_id text
  CHECK (xiaohongshu_id ~ '^[a-z0-9_]{6,15}$');
CREATE UNIQUE INDEX IF NOT EXISTS accounts_xiaohongshu_unique ON accounts(xiaohongshu_id) WHERE xiaohongshu_id IS NOT NULL;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS registration_source text NOT NULL DEFAULT ''
  CHECK (registration_source IN ('','xiaohongshu','invitation'));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS suspension_reason text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS accounts_registration_order ON accounts(created_at DESC,id DESC);
-- Server-managed publishing capability; never accepted by profile/preferences APIs.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS freeze_publication_author boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS account_tokens (
  digest text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  upstream_token_id text NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auth_identities (
  provider text NOT NULL, subject text NOT NULL,
  account_id text NOT NULL REFERENCES accounts(id),
  PRIMARY KEY(provider, subject)
);
CREATE TABLE IF NOT EXISTS personal_works (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK(kind IN ('character','story')),
  name text NOT NULL,
  content jsonb NOT NULL DEFAULT '{}',
  source_publication_id text,
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS personal_works_owner ON personal_works(account_id, id);
CREATE TABLE IF NOT EXISTS shared_works (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  source_work_id text,
  kind text NOT NULL CHECK(kind IN ('character','story')),
  name text NOT NULL,
  content jsonb NOT NULL,
  visibility text NOT NULL CHECK(visibility IN ('private','unlisted','public')),
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shared_works_listing ON shared_works(visibility,id);
-- The source retains the first publishing pen name across withdrawal/republication.
ALTER TABLE personal_works ADD COLUMN IF NOT EXISTS author_name text;
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS author_name text;
-- Read the large author JSON once when a publication changes, not once per
-- field on every catalogue read. Old writers also run this trigger on rollback.
CREATE OR REPLACE FUNCTION compact_work_content(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(jsonb_object_agg(key, item), '{}'::jsonb)
  FROM jsonb_each(CASE WHEN jsonb_typeof(value)='object' THEN value ELSE '{}'::jsonb END) AS fields(key,item)
  WHERE key=ANY(ARRAY['cover','imageId','artwork','avatarImageId','introduction',
    'subtitle','tags','categories','cardType','gender','age']);
$$;
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS catalog_card jsonb;
CREATE OR REPLACE FUNCTION refresh_catalog_card() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  NEW.catalog_card := compact_work_content(NEW.content);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS shared_works_catalog_card ON shared_works;
CREATE TRIGGER shared_works_catalog_card BEFORE INSERT OR UPDATE OF content ON shared_works
FOR EACH ROW EXECUTE FUNCTION refresh_catalog_card();
UPDATE shared_works SET catalog_card=compact_work_content(content) WHERE catalog_card IS NULL;
CREATE TABLE IF NOT EXISTS assets (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  object_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK(status IN ('pending','ready','deleting','deleted')),
  width integer NOT NULL, height integer NOT NULL, bytes integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS asset_references (
  asset_id text NOT NULL REFERENCES assets(id),
  account_id text NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK(kind IN ('upload','work','publication','conversation','save','persona')),
  resource_id text NOT NULL,
  PRIMARY KEY(asset_id,account_id,kind,resource_id)
);
CREATE INDEX IF NOT EXISTS asset_references_resource ON asset_references(account_id,kind,resource_id);
CREATE TABLE IF NOT EXISTS legacy_assets (
  account_id text NOT NULL REFERENCES accounts(id),
  legacy_id text NOT NULL,
  asset_id text NOT NULL REFERENCES assets(id),
  PRIMARY KEY(account_id,legacy_id)
);
CREATE TABLE IF NOT EXISTS personas (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE personas ADD COLUMN IF NOT EXISTS avatar_asset_id text REFERENCES assets(id);
CREATE TABLE IF NOT EXISTS conversations (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  work_id text,
  title text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('character','story')),
  work_snapshot jsonb NOT NULL,
  persona_snapshot jsonb NOT NULL DEFAULT '{}',
  configuration_id text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT 'qwen3.7-plus',
  revision integer NOT NULL DEFAULT 0,
  next_seq integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversations_owner ON conversations(account_id,id);
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS player_defaults jsonb NOT NULL DEFAULT '{}';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS appearance jsonb NOT NULL DEFAULT '{}';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS appearance_revision integer NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS chat_options jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS conversation_reads (
  account_id text NOT NULL REFERENCES accounts(id),
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  through_seq integer NOT NULL DEFAULT 0,
  PRIMARY KEY(account_id,conversation_id)
);
CREATE TABLE IF NOT EXISTS conversation_shares (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  title text NOT NULL,
  messages jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS messages (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  role text NOT NULL CHECK(role IN ('user','assistant','narrator')),
  content text NOT NULL,
  request_id text,
  state_snapshot jsonb NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(conversation_id,seq)
);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS state_snapshot jsonb NOT NULL DEFAULT '{}';
-- Candidate adoption retains the turn request_id for recovery, and records
-- the selected generation separately for later auxiliary requests.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS generation_request_id text;
CREATE INDEX IF NOT EXISTS messages_active_seq ON messages(conversation_id,seq) WHERE active;
CREATE TABLE IF NOT EXISTS conversation_memories (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  text text NOT NULL,
  source_message_ids jsonb NOT NULL DEFAULT '[]',
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE conversation_memories ADD COLUMN IF NOT EXISTS origin jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS message_candidates (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  anchor_message_id text NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  content text NOT NULL,
  source_revision integer NOT NULL,
  job_id text,
  state_snapshot jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE message_candidates ADD COLUMN IF NOT EXISTS state_snapshot jsonb NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS message_candidates_anchor ON message_candidates(conversation_id,anchor_message_id,created_at,id);
CREATE TABLE IF NOT EXISTS conversation_summaries (
  conversation_id text PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  text text NOT NULL DEFAULT '',
  covered_through_seq integer NOT NULL DEFAULT 0,
  source_revision integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE conversation_summaries ADD COLUMN IF NOT EXISTS memory_notice_id text;
ALTER TABLE conversation_summaries ADD COLUMN IF NOT EXISTS compression_notice_id text;
ALTER TABLE conversation_summaries ADD COLUMN IF NOT EXISTS memory_notice_reason text;
CREATE TABLE IF NOT EXISTS account_profiles (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  category text NOT NULL,
  fact text NOT NULL,
  source_message_ids jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL CHECK(status IN ('inferred','confirmed','disabled','deleted')),
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS conversation_states (
  conversation_id text PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  data jsonb NOT NULL DEFAULT '{}',
  revision integer NOT NULL DEFAULT 0
);
ALTER TABLE conversation_states ADD COLUMN IF NOT EXISTS invalidated boolean NOT NULL DEFAULT false;
ALTER TABLE conversation_states ADD COLUMN IF NOT EXISTS saved_at timestamptz;
CREATE TABLE IF NOT EXISTS conversation_saves (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  name text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS generation_jobs (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  conversation_id text REFERENCES conversations(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  kind text NOT NULL,
  fingerprint text NOT NULL,
  input jsonb NOT NULL,
  source_revision integer,
  status text NOT NULL CHECK(status IN ('pending','running','completed','failed','cancelled')),
  result jsonb,
  error jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,request_id)
);
ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS credential text;
ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS lease_owner text;
ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS not_before timestamptz NOT NULL DEFAULT now();
ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS action_id text;
CREATE TABLE IF NOT EXISTS generation_steps (
  job_id text NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
  name text NOT NULL,
  request_id text NOT NULL,
  request jsonb NOT NULL,
  result jsonb,
  PRIMARY KEY(job_id,name)
);
ALTER TABLE generation_steps ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE generation_steps ADD COLUMN IF NOT EXISTS reuse_key text;
CREATE INDEX IF NOT EXISTS generation_steps_summary_reuse ON generation_steps(reuse_key)
  WHERE reuse_key IS NOT NULL AND result IS NOT NULL;
CREATE TABLE IF NOT EXISTS generation_events (
  seq bigserial PRIMARY KEY,
  job_id text NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS generation_events_job_seq ON generation_events(job_id,seq);
CREATE INDEX IF NOT EXISTS generation_events_expiry ON generation_events(created_at);
CREATE TABLE IF NOT EXISTS profile_watermarks (
  conversation_id text PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  covered_through_seq integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS conversation_job_history ON generation_jobs(conversation_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS conversation_active_job ON generation_jobs(conversation_id)
  WHERE status IN ('pending','running') AND kind IN ('turn','summary','candidate');
-- Completed history must not be scanned on each scheduler wake-up.
CREATE INDEX IF NOT EXISTS generation_jobs_schedulable ON generation_jobs(not_before,lease_until,account_id)
  WHERE status IN ('pending','running');
CREATE INDEX IF NOT EXISTS generation_jobs_account_running ON generation_jobs(account_id,lease_until)
  WHERE status='running';

CREATE TABLE IF NOT EXISTS capability_policies (
  id text PRIMARY KEY,
  capability_id text NOT NULL,
  scope_key text NOT NULL UNIQUE,
  tenant_id text,
  app_id text,
  configuration_id text,
  state text NOT NULL CHECK(state IN ('enabled','sandbox','deferred','internal')),
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS capability_policies_lookup
  ON capability_policies(capability_id,tenant_id,configuration_id);
CREATE TABLE IF NOT EXISTS business_action_ledger (
  id text PRIMARY KEY,
  action_id text NOT NULL UNIQUE,
  action text NOT NULL,
  capability_id text,
  actor_id text,
  actor_role text,
  account_id text,
  tenant_id text,
  app_id text,
  api_path text,
  source text,
  task_id text,
  request_id text,
  provider text,
  status text NOT NULL CHECK(status IN ('accepted','queued','running','unknown','completed','failed','cancelled','expired','skipped')),
  result jsonb NOT NULL DEFAULT '{}',
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS business_action_ledger_time ON business_action_ledger(created_at DESC,id);
CREATE INDEX IF NOT EXISTS business_action_ledger_scope ON business_action_ledger(tenant_id,action,created_at DESC);
CREATE TABLE IF NOT EXISTS idempotency (
  account_id text NOT NULL REFERENCES accounts(id),
  key text NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,key)
);
CREATE TABLE IF NOT EXISTS migration_imports (
  account_id text NOT NULL REFERENCES accounts(id),
  source text NOT NULL,
  source_digest text NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,source)
);
CREATE TABLE IF NOT EXISTS migration_snapshots (
  account_id text NOT NULL REFERENCES accounts(id),
  source text NOT NULL,
  source_digest text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,source)
);
ALTER TABLE personal_works ADD COLUMN IF NOT EXISTS client_ref text;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS client_ref text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS client_ref text;
ALTER TABLE conversation_memories ADD COLUMN IF NOT EXISTS client_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS works_client_ref ON personal_works(account_id,client_ref) WHERE client_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS personas_client_ref ON personas(account_id,client_ref) WHERE client_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS conversations_client_ref ON conversations(account_id,client_ref) WHERE client_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS memories_client_ref ON conversation_memories(conversation_id,client_ref) WHERE client_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS model_providers (
  id text PRIMARY KEY,
  name text NOT NULL,
  base_url text NOT NULL,
  credential text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS model_routes (
  id text PRIMARY KEY,
  provider_id text NOT NULL REFERENCES model_providers(id),
  upstream_model text NOT NULL,
  context_tokens integer NOT NULL CHECK(context_tokens>=2048 AND context_tokens<=2000000),
  output_tokens integer NOT NULL CHECK(output_tokens>0 AND output_tokens<context_tokens),
  output_parameter text NOT NULL CHECK(output_parameter IN ('max_tokens','max_completion_tokens')),
  allowed_tenants text[] NOT NULL DEFAULT '{}',
  allowed_configurations text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE model_providers ADD COLUMN IF NOT EXISTS concurrency_limit integer NOT NULL DEFAULT 0 CHECK(concurrency_limit>=0 AND concurrency_limit<=10000);
CREATE TABLE IF NOT EXISTS provider_executions (
  account_id text NOT NULL REFERENCES accounts(id),
  request_id text NOT NULL,
  fingerprint text NOT NULL,
  route_id text NOT NULL REFERENCES model_routes(id),
  configuration_id text NOT NULL,
  reservation jsonb NOT NULL,
  status text NOT NULL CHECK(status IN ('prepared','submitted','completed','failed')),
  response jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,request_id)
);
CREATE TABLE IF NOT EXISTS provider_leases (
  account_id text NOT NULL,
  request_id text NOT NULL,
  provider_id text NOT NULL REFERENCES model_providers(id),
  owner text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(account_id,request_id),
  FOREIGN KEY(account_id,request_id) REFERENCES provider_executions(account_id,request_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS provider_leases_capacity ON provider_leases(provider_id,expires_at);

CREATE INDEX IF NOT EXISTS generation_jobs_inner_os_message ON generation_jobs(conversation_id,(input#>>'{target,id}'),created_at DESC) WHERE kind='inner_os';
