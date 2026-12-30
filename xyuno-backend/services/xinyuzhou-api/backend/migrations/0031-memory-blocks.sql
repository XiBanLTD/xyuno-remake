-- Batch 6 (C4): block memory. A conversation's history is tidied in blocks: every `interval` turns a short block of those turns, and three
-- adjacent short blocks become one long block. A block that failed is kept as `skipped`, so the range is not tried again by itself and its
-- original messages stay in the history. A block replaces its range of messages in the context only while those messages still read the same.
CREATE TABLE conversation_memory_blocks (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK(kind IN ('short','long')),
  from_seq integer NOT NULL CHECK(from_seq > 0),
  through_seq integer NOT NULL CHECK(through_seq >= from_seq),
  -- Fingerprint of the active messages of the range when the block was made; a block whose range now reads differently is not used.
  source_hash text NOT NULL CHECK(source_hash ~ '^[a-f0-9]{32,64}$'),
  text text NOT NULL DEFAULT '' CHECK(length(text) <= 4000),
  status text NOT NULL CHECK(status IN ('ok','skipped')),
  skip_reason text NOT NULL DEFAULT '',
  task_id text,
  -- The order of the block's own charge, when it was charged (the key of `billing.chat_turns`); empty when it cost nothing.
  action_id text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((status='ok' AND text<>'') OR (status='skipped' AND text='')),
  UNIQUE(conversation_id, kind, from_seq)
);
CREATE INDEX conversation_memory_blocks_scan ON conversation_memory_blocks(conversation_id, through_seq);
-- A block's own charge follows the work the conversation came from, as the turn that caused it does (batch 5): the memory task is
-- attributed in the same statement that creates it, by the same chain from the conversation.
ALTER TABLE creator_turn_sources DROP CONSTRAINT creator_turn_sources_kind_check;
ALTER TABLE creator_turn_sources ADD CONSTRAINT creator_turn_sources_kind_check CHECK(kind IN ('turn','candidate','memory'));
DROP TRIGGER creator_turn_source ON generation_jobs;
CREATE TRIGGER creator_turn_source AFTER INSERT ON generation_jobs FOR EACH ROW
  WHEN (NEW.kind IN ('turn','candidate','memory') AND NEW.conversation_id IS NOT NULL) EXECUTE FUNCTION creator_turn_source();
DROP TRIGGER creator_turn_done ON generation_jobs;
CREATE TRIGGER creator_turn_done AFTER UPDATE OF status ON generation_jobs FOR EACH ROW
  WHEN (NEW.status='completed' AND OLD.status IS DISTINCT FROM 'completed' AND NEW.kind IN ('turn','candidate','memory')) EXECUTE FUNCTION creator_turn_done();
