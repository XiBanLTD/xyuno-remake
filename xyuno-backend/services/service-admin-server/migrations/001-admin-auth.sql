CREATE TABLE platform.admin_login_profiles (
 account_id text PRIMARY KEY REFERENCES platform.accounts(id), username text UNIQUE,
 password_hash text, revision integer NOT NULL DEFAULT 0, last_login_at timestamptz
);
CREATE TABLE platform.admin_sessions (
 id uuid PRIMARY KEY, digest text UNIQUE NOT NULL, account_id text NOT NULL REFERENCES platform.accounts(id),
 login_method text NOT NULL CHECK(login_method IN ('token','password')), source_digest text,
 root_source boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 verified_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
CREATE INDEX admin_sessions_owner ON platform.admin_sessions(account_id,created_at DESC);
CREATE TABLE platform.admin_password_setup (
 request_id uuid PRIMARY KEY, digest text UNIQUE NOT NULL, actor_id text NOT NULL,
 account_id text NOT NULL REFERENCES platform.accounts(id), expires_at timestamptz NOT NULL, consumed_at timestamptz
);
CREATE TABLE platform.admin_auth_limits (bucket text PRIMARY KEY, starts_at timestamptz NOT NULL, attempts integer NOT NULL);
CREATE FUNCTION platform.disable_admin_login() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.disabled <> 0 AND OLD.disabled = 0 THEN
  UPDATE platform.admin_sessions SET revoked_at=now() WHERE account_id=NEW.id AND revoked_at IS NULL;
  UPDATE platform.admin_password_setup SET consumed_at=now() WHERE account_id=NEW.id AND consumed_at IS NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER disable_admin_login AFTER UPDATE OF disabled ON platform.accounts FOR EACH ROW EXECUTE FUNCTION platform.disable_admin_login();
