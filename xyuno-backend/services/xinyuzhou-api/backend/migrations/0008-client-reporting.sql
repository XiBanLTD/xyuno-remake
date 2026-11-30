-- Dirty invalidations commit and roll back with every account write, including savepoints.
CREATE TABLE client_reporting_dirty (
 account_id text PRIMARY KEY, changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE client_reporting_streams (
 stream text PRIMARY KEY CHECK(stream IN ('account.summary','account.stats')),
 last_seq bigint NOT NULL DEFAULT 0 CHECK(last_seq>=0)
);
INSERT INTO client_reporting_streams(stream) VALUES('account.summary'),('account.stats');
CREATE TABLE client_reporting_versions (
 stream text NOT NULL REFERENCES client_reporting_streams(stream), account_id text NOT NULL,
 revision bigint NOT NULL CHECK(revision>0), PRIMARY KEY(stream,account_id)
);
CREATE TABLE client_reporting_outbox (
 stream text NOT NULL REFERENCES client_reporting_streams(stream), seq bigint NOT NULL,
 account_id text NOT NULL, revision bigint NOT NULL, payload jsonb NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','acked','blocked','superseded')),
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 owner text, lease_until timestamptz, last_error text, receipt jsonb, replacement_seq bigint,
 PRIMARY KEY(stream,seq), UNIQUE(stream,account_id,revision)
);
CREATE INDEX client_reporting_due ON client_reporting_outbox(next_attempt_at,occurred_at) WHERE state IN ('pending','sending');
CREATE TABLE client_reporting_state (key text PRIMARY KEY,value jsonb NOT NULL);
CREATE FUNCTION client_reporting_invalidate() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE aid text;
BEGIN
 IF TG_TABLE_NAME='accounts' THEN
  aid:=NEW.id;
  IF TG_OP='UPDATE' AND (to_jsonb(NEW) - ARRAY['preferences','profile_settings','freeze_publication_author'])
   IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['preferences','profile_settings','freeze_publication_author']) THEN RETURN NEW; END IF;
 ELSE
  IF TG_OP='DELETE' THEN aid:=OLD.account_id; ELSE aid:=NEW.account_id; END IF;
  IF TG_OP='UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='email_accounts' AND TG_OP='UPDATE' THEN
   IF NEW.email IS NOT DISTINCT FROM OLD.email AND NEW.account_id IS NOT DISTINCT FROM OLD.account_id THEN RETURN NEW; END IF;
  END IF;
 END IF;
 INSERT INTO client_reporting_dirty(account_id) VALUES(aid) ON CONFLICT(account_id) DO UPDATE SET changed_at=clock_timestamp();
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER client_reporting_accounts AFTER INSERT OR UPDATE ON accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate();
CREATE TRIGGER client_reporting_management AFTER INSERT OR UPDATE OR DELETE ON account_management FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate();
CREATE TRIGGER client_reporting_phone AFTER INSERT OR UPDATE OR DELETE ON account_contact_phones FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate();
