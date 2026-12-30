-- Batch 5 (F1): the daily creator settlement and the creator center read one day of chat charges. This is an index only: no ledger
-- function, column or row changes.
CREATE INDEX entries_chat_charge_day ON billing.entries (created_at) WHERE kind='settle' AND reason='chat_turn' AND amount<0;
-- The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed: the build holds a SHARE lock on the
-- ledger table (blocks inserts, not reads). Only chat charges are indexed, so it is far smaller than the table; run the migration before
-- serving traffic, as for entries_user_page.
