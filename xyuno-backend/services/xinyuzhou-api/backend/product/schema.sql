-- Product resources belong to the business schema. Accounting remains in billing.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS product_status text NOT NULL DEFAULT 'active';
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved';
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS age_rating text NOT NULL DEFAULT 'unrated';
CREATE TABLE IF NOT EXISTS product_relations (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id),
  target_id text NOT NULL REFERENCES accounts(id), kind text NOT NULL CHECK(kind IN ('follow','block','friend_request')),
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','pending','accepted')),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(account_id,target_id,kind), CHECK(account_id<>target_id)
);
CREATE INDEX IF NOT EXISTS product_relations_target ON product_relations(target_id,kind,account_id);
CREATE TABLE IF NOT EXISTS product_events (
  seq bigserial PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id),
  kind text NOT NULL, resource_id text NOT NULL, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_events_owner ON product_events(account_id,seq);
CREATE TABLE IF NOT EXISTS product_event_receipts (
  account_id text PRIMARY KEY REFERENCES accounts(id), through_seq bigint NOT NULL DEFAULT 0
);
ALTER TABLE product_event_receipts ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'all';
ALTER TABLE product_event_receipts DROP CONSTRAINT IF EXISTS product_event_receipts_pkey;
ALTER TABLE product_event_receipts ADD PRIMARY KEY(account_id,category);
CREATE TABLE IF NOT EXISTS product_posts (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), text text NOT NULL,
  publication_id text, status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','hidden','deleted')),
  visibility text NOT NULL DEFAULT 'friends' CHECK(visibility IN ('public','friends')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_comments (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), target_type text NOT NULL CHECK(target_type IN ('post','publication')),
  target_id text NOT NULL, text text NOT NULL, mentions jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','hidden','deleted')), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_comments_target ON product_comments(target_type,target_id,id);
CREATE TABLE IF NOT EXISTS product_likes (
  account_id text NOT NULL REFERENCES accounts(id), target_type text NOT NULL CHECK(target_type IN ('post','publication')),
  target_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,target_type,target_id)
);
CREATE TABLE IF NOT EXISTS product_threads (
  id text PRIMARY KEY, owner_id text NOT NULL REFERENCES accounts(id), kind text NOT NULL CHECK(kind IN ('direct','group')),
  direct_key text UNIQUE, title text NOT NULL, next_seq integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
-- Legacy likes retain a value of one. New publication clicks accumulate.
ALTER TABLE product_likes ADD COLUMN IF NOT EXISTS like_count integer NOT NULL DEFAULT 1 CHECK(like_count>0);
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS read_count bigint NOT NULL DEFAULT 0 CHECK(read_count>=0);
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS heat_seed integer NOT NULL DEFAULT (100+floor(random()*900)::integer);
UPDATE shared_works SET heat_seed = 100 + floor(random()*900)::integer WHERE heat_seed IS NULL OR heat_seed < 100 OR heat_seed > 999;
ALTER TABLE shared_works ALTER COLUMN heat_seed SET DEFAULT (100+floor(random()*900)::integer);
ALTER TABLE shared_works ADD COLUMN IF NOT EXISTS published_at timestamptz;
UPDATE shared_works SET published_at=updated_at WHERE published_at IS NULL AND visibility='public' AND moderation_status='approved';
CREATE TABLE IF NOT EXISTS product_read_receipts (
  account_id text NOT NULL REFERENCES accounts(id), publication_id text NOT NULL,
  counted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,publication_id)
);
CREATE TABLE IF NOT EXISTS product_like_notifications (
  account_id text NOT NULL REFERENCES accounts(id), target_id text NOT NULL,
  recipient_id text NOT NULL REFERENCES accounts(id), like_count integer NOT NULL CHECK(like_count>0),
  due_at timestamptz NOT NULL DEFAULT (now()+interval '1 minute'), payload jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(account_id,target_id)
);
CREATE INDEX IF NOT EXISTS product_like_notifications_due ON product_like_notifications(recipient_id,due_at);
CREATE TABLE IF NOT EXISTS product_thread_members (
  thread_id text NOT NULL REFERENCES product_threads(id) ON DELETE CASCADE, account_id text NOT NULL REFERENCES accounts(id),
  active boolean NOT NULL DEFAULT true, through_seq integer NOT NULL DEFAULT 0,
  joined_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(thread_id,account_id)
);
CREATE TABLE IF NOT EXISTS product_thread_messages (
  id text PRIMARY KEY, thread_id text NOT NULL REFERENCES product_threads(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id), seq integer NOT NULL, text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(thread_id,seq)
);
CREATE TABLE IF NOT EXISTS product_albums (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE product_albums ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS product_migrations (
  account_id text NOT NULL REFERENCES accounts(id), name text NOT NULL, report jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,name)
);
CREATE TABLE IF NOT EXISTS product_collections (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), publication_id text, work_id text,
  album_id text REFERENCES product_albums(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((publication_id IS NULL) <> (work_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS product_collection_publication ON product_collections(account_id,publication_id) WHERE publication_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS product_collection_work ON product_collections(account_id,work_id) WHERE work_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS product_history (
  account_id text NOT NULL REFERENCES accounts(id), publication_id text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,publication_id)
);
CREATE TABLE IF NOT EXISTS product_creators (
  id text PRIMARY KEY, account_id text NOT NULL UNIQUE REFERENCES accounts(id), statement text NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','approved','rejected')), reason text NOT NULL DEFAULT '',
  reviewed_by text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
-- Existing published authors retain their publishing entitlement.
INSERT INTO product_creators(id,account_id,statement,status)
SELECT 'creator_migrated_' || a.id,a.id,'既有公开作品作者','approved' FROM accounts a
WHERE EXISTS(SELECT 1 FROM shared_works p WHERE p.account_id=a.id AND p.visibility IN ('public','unlisted'))
ON CONFLICT(account_id) DO NOTHING;
CREATE TABLE IF NOT EXISTS product_reviews (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), work_id text NOT NULL,
  publication_id text NOT NULL, source_revision integer NOT NULL, snapshot jsonb NOT NULL,
  requested_visibility text NOT NULL CHECK(requested_visibility IN ('public','unlisted','private')),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
  reason text NOT NULL DEFAULT '', reviewed_by text, created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS product_review_pending ON product_reviews(publication_id) WHERE status='pending';
-- Repair legacy public copies left behind by deletion of their source work.
UPDATE shared_works p SET visibility='private',revision=revision+1,updated_at=now()
WHERE p.visibility<>'private' AND p.source_work_id IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM personal_works w WHERE w.id=p.source_work_id AND w.account_id=p.account_id);
UPDATE product_reviews r SET status='cancelled',reason='源作品已删除',decided_at=now()
WHERE r.status='pending' AND NOT EXISTS(SELECT 1 FROM personal_works w WHERE w.id=r.work_id AND w.account_id=r.account_id);
CREATE TABLE IF NOT EXISTS product_reports (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), target_type text NOT NULL,
  target_id text NOT NULL, target_account_id text NOT NULL REFERENCES accounts(id), reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')), resolution text NOT NULL DEFAULT '',
  reviewed_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_safety (
  account_id text PRIMARY KEY REFERENCES accounts(id), age integer CHECK(age BETWEEN 1 AND 120),
  youth_enabled boolean NOT NULL DEFAULT false, pin_hash text, attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_catalog (
  id text PRIMARY KEY, tenant_id text NOT NULL, name text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('credits','membership','decoration')), price bigint NOT NULL CHECK(price>=0),
  config jsonb NOT NULL DEFAULT '{}', enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE product_catalog ADD COLUMN IF NOT EXISTS beneficiary_id text REFERENCES accounts(id);
ALTER TABLE product_catalog ADD COLUMN IF NOT EXISTS share_bps integer NOT NULL DEFAULT 0 CHECK(share_bps BETWEEN 0 AND 10000);
CREATE TABLE IF NOT EXISTS product_orders (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), product_id text NOT NULL,
  snapshot jsonb NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','refunded','cancelled')),
  payment_mode text NOT NULL DEFAULT 'sandbox' CHECK(payment_mode='sandbox'),
  created_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz, refunded_at timestamptz
);
CREATE TABLE IF NOT EXISTS product_entitlements (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), order_id text UNIQUE,
  kind text NOT NULL CHECK(kind IN ('membership','decoration')), product_id text NOT NULL, config jsonb NOT NULL DEFAULT '{}',
  starts_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz, revoked boolean NOT NULL DEFAULT false, equipped boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS product_checkins (
  account_id text NOT NULL REFERENCES accounts(id), day date NOT NULL, amount bigint NOT NULL, PRIMARY KEY(account_id,day)
);
CREATE TABLE IF NOT EXISTS product_cdk (
  id text PRIMARY KEY, tenant_id text NOT NULL, code_hash text NOT NULL UNIQUE,
  amount bigint NOT NULL CHECK(amount>0), max_uses integer NOT NULL CHECK(max_uses>0), uses integer NOT NULL DEFAULT 0,
  expires_at timestamptz, enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_cdk_claims (
  code_id text NOT NULL REFERENCES product_cdk(id), account_id text NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(code_id,account_id)
);
CREATE TABLE IF NOT EXISTS product_withdrawals (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), amount bigint NOT NULL CHECK(amount>0),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','rejected')),
  mode text NOT NULL DEFAULT 'sandbox' CHECK(mode='sandbox'), reason text NOT NULL DEFAULT '',
  reviewed_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_earnings (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), order_id text NOT NULL UNIQUE REFERENCES product_orders(id),
  amount bigint NOT NULL CHECK(amount>0), status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','settled','cancelled')),
  available_at timestamptz NOT NULL, settled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_invites (
  account_id text PRIMARY KEY REFERENCES accounts(id), code text NOT NULL UNIQUE,
  inviter_id text REFERENCES accounts(id), bound_at timestamptz, CHECK(account_id IS DISTINCT FROM inviter_id)
);
ALTER TABLE product_invites ADD COLUMN IF NOT EXISTS reward_snapshot jsonb NOT NULL DEFAULT '{}';
ALTER TABLE product_invites ADD COLUMN IF NOT EXISTS conversation_claimed_at timestamptz;
CREATE TABLE IF NOT EXISTS product_invite_policies (
  tenant_id text PRIMARY KEY, bind_reward bigint NOT NULL DEFAULT 0 CHECK(bind_reward>=0),
  conversation_reward bigint NOT NULL DEFAULT 0 CHECK(conversation_reward>=0), enabled boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1, updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_activities (
  id text PRIMARY KEY, tenant_id text NOT NULL, title text NOT NULL, description text NOT NULL DEFAULT '',
  primary_reward bigint NOT NULL DEFAULT 0 CHECK(primary_reward>=0), secondary_reward bigint NOT NULL DEFAULT 0 CHECK(secondary_reward>=0),
  enabled boolean NOT NULL DEFAULT true, starts_at timestamptz NOT NULL DEFAULT now(), ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_participations (
  id text PRIMARY KEY, activity_id text NOT NULL REFERENCES product_activities(id), account_id text NOT NULL REFERENCES accounts(id),
  primary_claimed boolean NOT NULL DEFAULT false, secondary_claimed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(activity_id,account_id)
);
ALTER TABLE product_participations ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','approved','rejected'));
ALTER TABLE product_participations ADD COLUMN IF NOT EXISTS evidence text NOT NULL DEFAULT '';
ALTER TABLE product_participations ADD COLUMN IF NOT EXISTS review_reason text NOT NULL DEFAULT '';
ALTER TABLE product_participations ADD COLUMN IF NOT EXISTS reviewed_by text;
CREATE TABLE IF NOT EXISTS product_tickets (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id), subject text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','answered','closed')), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_ticket_messages (
  id text PRIMARY KEY, ticket_id text NOT NULL REFERENCES product_tickets(id) ON DELETE CASCADE,
  author_id text NOT NULL, author_role text NOT NULL CHECK(author_role IN ('user','operator')),
  text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE product_ticket_messages ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]';
ALTER TABLE product_tickets ADD COLUMN IF NOT EXISTS operator_read_at timestamptz;
CREATE INDEX IF NOT EXISTS product_tickets_admin_read ON product_tickets(operator_read_at,created_at,id);
ALTER TABLE asset_references DROP CONSTRAINT IF EXISTS asset_references_kind_check;
ALTER TABLE asset_references ADD CONSTRAINT asset_references_kind_check CHECK(kind IN ('upload','work','publication','conversation','save','support','persona'));
CREATE TABLE IF NOT EXISTS product_operations (
  id text PRIMARY KEY, actor_id text NOT NULL, tenant_id text NOT NULL,
  action text NOT NULL, resource_id text NOT NULL, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_operations_resource ON product_operations(resource_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS product_admin_requests (
  actor_id text NOT NULL, request_id text NOT NULL, fingerprint text NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,request_id)
);

-- Foreground usage is reported as bounded intervals, never extrapolated by reads.
CREATE TABLE IF NOT EXISTS account_activity (
  account_id text PRIMARY KEY REFERENCES accounts(id),
  total_ms bigint NOT NULL DEFAULT 0,
  last_active_at timestamptz,
  accounted_until timestamptz
);
CREATE INDEX IF NOT EXISTS account_activity_recent ON account_activity(last_active_at);
CREATE TABLE IF NOT EXISTS account_activity_visits (
  account_id text NOT NULL REFERENCES accounts(id), visit_id text NOT NULL,
  sequence bigint NOT NULL, last_seen_at timestamptz NOT NULL,
  PRIMARY KEY(account_id,visit_id)
);
CREATE TABLE IF NOT EXISTS account_activity_days (
  account_id text NOT NULL REFERENCES accounts(id), day date NOT NULL,
  active_ms bigint NOT NULL DEFAULT 0 CHECK(active_ms BETWEEN 0 AND 57600000),
  PRIMARY KEY(account_id,day)
);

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
CREATE OR REPLACE FUNCTION dashboard_weight_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'dashboard weight audits are immutable'; END; $$;
DROP TRIGGER IF EXISTS dashboard_weight_audit_no_edit ON dashboard_weight_audits;
CREATE TRIGGER dashboard_weight_audit_no_edit BEFORE UPDATE OR DELETE ON dashboard_weight_audits FOR EACH ROW EXECUTE FUNCTION dashboard_weight_audit_immutable();
