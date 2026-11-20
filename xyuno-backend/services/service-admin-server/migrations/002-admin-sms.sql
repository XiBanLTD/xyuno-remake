ALTER TABLE platform.admin_login_profiles
 ADD COLUMN phone_lookup text UNIQUE,
 ADD COLUMN phone_masked text,
 ADD COLUMN phone_verified_at timestamptz;
ALTER TABLE platform.admin_sessions DROP CONSTRAINT admin_sessions_login_method_check,
 ADD CONSTRAINT admin_sessions_login_method_check CHECK(login_method IN ('token','password','sms'));

CREATE TABLE platform.admin_sms_challenges (
 id uuid PRIMARY KEY, request_id uuid UNIQUE NOT NULL,
 phone_lookup text NOT NULL, phone_masked text NOT NULL, code_hash text NOT NULL,
 purpose text NOT NULL, actor_id text, session_id uuid,
 account_id text REFERENCES platform.accounts(id), revision integer,
 ip_bucket text NOT NULL, state text NOT NULL DEFAULT 'pending'
 CHECK(state IN ('pending','sent','unknown','failed','suppressed')),
 attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL, consumed_at timestamptz, bound_at timestamptz
);
CREATE INDEX admin_sms_phone_time ON platform.admin_sms_challenges(phone_lookup,created_at DESC);
CREATE INDEX admin_sms_ip_time ON platform.admin_sms_challenges(ip_bucket,created_at DESC);
CREATE INDEX admin_sms_created_time ON platform.admin_sms_challenges(created_at);

CREATE OR REPLACE FUNCTION platform.disable_admin_login() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.disabled <> 0 AND OLD.disabled = 0 THEN
  UPDATE platform.admin_sessions SET revoked_at=now() WHERE account_id=NEW.id AND revoked_at IS NULL;
  UPDATE platform.admin_password_setup SET consumed_at=now() WHERE account_id=NEW.id AND consumed_at IS NULL;
  UPDATE platform.admin_sms_challenges SET consumed_at=now()
   WHERE (account_id=NEW.id OR actor_id=NEW.id) AND consumed_at IS NULL;
 END IF;
 RETURN NEW;
END $$;
