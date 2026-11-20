CREATE TABLE IF NOT EXISTS browser_sessions (
      digest text PRIMARY KEY, account_id text NOT NULL REFERENCES accounts(id),
      credential text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      idle_until timestamptz NOT NULL, expires_at timestamptz NOT NULL
    ); ALTER TABLE browser_sessions ADD COLUMN IF NOT EXISTS support_only boolean NOT NULL DEFAULT false; CREATE INDEX IF NOT EXISTS browser_sessions_expiry ON browser_sessions(idle_until);
