CREATE TABLE IF NOT EXISTS email_accounts (
  email text PRIMARY KEY,
  account_id text UNIQUE NOT NULL REFERENCES accounts(id),
  password_hash text NOT NULL,
  credential text NOT NULL,
  allocation_subject text UNIQUE NOT NULL,
  consent_version text NOT NULL,
  invitation text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS email_challenges (
  email_key text PRIMARY KEY,
  generation text NOT NULL,
  digest text NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','sent','failed','used')),
  attempts integer NOT NULL DEFAULT 0,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  resend_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS email_auth_limits (
  bucket text PRIMARY KEY,
  hits integer NOT NULL,
  until_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS email_auth_limits_expiry ON email_auth_limits(until_at);

CREATE TABLE IF NOT EXISTS registration_invites (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text UNIQUE NOT NULL,
  app_id text NOT NULL,
  created_by text NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused','deleted')),
  used_by text UNIQUE REFERENCES accounts(id),
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 0,
  CHECK ((used_by IS NULL) = (used_at IS NULL))
);
CREATE INDEX IF NOT EXISTS registration_invites_page ON registration_invites(app_id,id DESC);
CREATE TABLE IF NOT EXISTS registration_invite_actions (
  actor_id text NOT NULL,
  request_id text NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,request_id)
);

-- Only verified historical invitation records establish a source; never guess IDs.
UPDATE accounts a SET registration_source='invitation'
FROM email_accounts e WHERE e.account_id=a.id AND e.invitation<>'' AND a.registration_source='';
