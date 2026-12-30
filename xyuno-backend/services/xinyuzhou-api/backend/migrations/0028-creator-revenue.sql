-- Batch 5 (F1, F2): creator revenue. What other readers spend on a published work is shared with its author as battery packs,
-- once a day. The ledger is only read: a day's facts are the permanent general credit that charged turns took, the author of the
-- work a turn came from is frozen when the turn's task is created, and a day is settled by recomputing it and posting the difference.
CREATE TABLE creator_revenue_rules (
  version serial PRIMARY KEY, effective_day date NOT NULL, enabled boolean NOT NULL,
  rate numeric(10,6) NOT NULL CHECK(rate BETWEEN 0 AND 100),
  cost numeric(10,6) NOT NULL CHECK(cost BETWEEN 0 AND 9999),
  factor numeric(10,6) NOT NULL CHECK(factor BETWEEN 0 AND 100),
  exchange integer NOT NULL CHECK(exchange BETWEEN 1 AND 9999),
  minimum integer NOT NULL CHECK(minimum BETWEEN 1 AND 9999),
  settle_time time NOT NULL, actor_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(rate*factor*exchange<100)
);
-- The first version is off: an upgrade starts paying nobody until an operator publishes a rule (it takes effect the next day).
INSERT INTO creator_revenue_rules(effective_day,enabled,rate,cost,factor,exchange,minimum,settle_time,actor_id)
  VALUES((now() AT TIME ZONE 'Asia/Shanghai')::date,false,15,0.02374,0.1,10,1,'14:00','system');
CREATE FUNCTION creator_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='23000'; END $$;
CREATE TRIGGER creator_revenue_rules_append_only BEFORE UPDATE OR DELETE ON creator_revenue_rules FOR EACH ROW EXECUTE FUNCTION creator_append_only();
CREATE TABLE creator_revenue_daily (
  day date NOT NULL, author_id text NOT NULL REFERENCES accounts(id), publication_id text NOT NULL,
  title text NOT NULL, version integer NOT NULL REFERENCES creator_revenue_rules,
  micros numeric(30,0) NOT NULL CHECK(micros>=0), reversed numeric(30,0) NOT NULL DEFAULT 0,
  CHECK(reversed BETWEEN 0 AND micros), PRIMARY KEY(day,author_id,publication_id)
);
CREATE INDEX creator_revenue_author ON creator_revenue_daily(author_id,day);
CREATE TABLE creator_battery_wallets (
  author_id text PRIMARY KEY REFERENCES accounts(id), packs numeric(30,0) NOT NULL CHECK(packs>=0)
);
CREATE TABLE creator_battery_entries (
  id bigserial PRIMARY KEY, author_id text NOT NULL REFERENCES accounts(id), day date NOT NULL,
  version integer NOT NULL REFERENCES creator_revenue_rules, delta numeric(30,0) NOT NULL,
  kind text NOT NULL CHECK(kind IN ('settle','supplement','reverse')), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id text NOT NULL, reason text NOT NULL, publication_id text, reversal_delta numeric(30,0) NOT NULL DEFAULT 0
);
CREATE INDEX creator_battery_history ON creator_battery_entries(author_id,day,id);
CREATE INDEX creator_battery_day ON creator_battery_entries(day,author_id);
CREATE TRIGGER creator_battery_entries_append_only BEFORE UPDATE OR DELETE ON creator_battery_entries FOR EACH ROW EXECUTE FUNCTION creator_append_only();
CREATE TABLE creator_revenue_batches (
  day date PRIMARY KEY, version integer NOT NULL REFERENCES creator_revenue_rules,
  settled_at timestamptz NOT NULL DEFAULT clock_timestamp(), unassigned integer NOT NULL, actor_id text NOT NULL
);
-- Where a billed turn came from. Written when the turn's task is created, so a reader who later deletes the conversation or the
-- copy of the work does not take the author's share with them. Only ids; no text. Nothing reads it back to a player or an operator.
CREATE TABLE creator_turn_sources (
  account_id text NOT NULL REFERENCES accounts(id), request_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('turn','candidate')),
  conversation_id text NOT NULL, publication_id text NOT NULL, author_id text NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
  PRIMARY KEY(account_id,request_id), CHECK(author_id<>account_id)
);
CREATE INDEX creator_turn_sources_author ON creator_turn_sources(author_id,created_at);
CREATE INDEX creator_turn_sources_publication ON creator_turn_sources(publication_id,created_at);
CREATE FUNCTION creator_turn_source() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  INSERT INTO creator_turn_sources(account_id,request_id,kind,conversation_id,publication_id,author_id)
  SELECT NEW.account_id,NEW.request_id,NEW.kind,NEW.conversation_id,p.id,p.account_id
  FROM conversations c JOIN personal_works w ON w.id=c.work_id AND w.account_id=c.account_id
    JOIN shared_works p ON p.id=w.source_publication_id
  WHERE c.id=NEW.conversation_id AND c.account_id=NEW.account_id AND p.account_id<>NEW.account_id
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER creator_turn_source AFTER INSERT ON generation_jobs FOR EACH ROW
  WHEN (NEW.kind IN ('turn','candidate') AND NEW.conversation_id IS NOT NULL) EXECUTE FUNCTION creator_turn_source();
CREATE FUNCTION creator_turn_done() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  UPDATE creator_turn_sources SET completed_at=clock_timestamp() WHERE account_id=NEW.account_id AND request_id=NEW.request_id AND completed_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER creator_turn_done AFTER UPDATE OF status ON generation_jobs FOR EACH ROW
  WHEN (NEW.status='completed' AND OLD.status IS DISTINCT FROM 'completed' AND NEW.kind IN ('turn','candidate')) EXECUTE FUNCTION creator_turn_done();
