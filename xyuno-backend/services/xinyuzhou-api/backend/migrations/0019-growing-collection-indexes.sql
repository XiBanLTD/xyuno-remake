-- PG13: cursor pagination of the growing per-ticket, per-conversation and per-account collections (docs/PG13_GROWING_COLLECTIONS_20261228.md).
-- product_ticket_messages had only (ticket_id), message_candidates only (conversation_id, anchor_message_id, created_at, id), and conversation_shares
-- and account_profiles had no index besides the primary key, so each listing scanned its whole table. These indexes serve the page queries:
-- the newest N messages / candidates of a ticket / conversation, the shares of a conversation newest first, and the facts of an account by id.
-- The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed. Each build holds a SHARE lock on its table
-- (blocks writes, not reads) until it finishes. Run the migration before serving traffic.
CREATE INDEX product_ticket_messages_page ON product_ticket_messages (ticket_id, created_at, id);
CREATE INDEX message_candidates_page ON message_candidates (conversation_id, created_at, id);
CREATE INDEX conversation_shares_page ON conversation_shares (account_id, conversation_id, created_at DESC, id DESC);
CREATE INDEX account_profiles_owner ON account_profiles (account_id, id);
