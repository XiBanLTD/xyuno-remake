-- PG3: indexes for per-account and per-conversation reads that were sequential scans (see docs/PAGINATION_EXPLAIN_BASELINE_20261225.md 5.1).
-- Queries are unchanged. The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed and each
-- CREATE INDEX holds a SHARE lock on its table (blocks writes, not reads) until the build finishes. Run the migration before serving traffic.
-- The core-owned tables (personas, shared_works, conversation_memories, conversation_saves) are indexed here, not in a core version:
-- the product baseline adoption compares shared_works against the frozen catalog, so a core index on it would break adopting an old database.
-- The existing product_collection_publication / product_collection_work indexes are partial (publication_id / work_id IS NOT NULL),
-- so they cannot serve account_id = $1 AND album_id = $2; the album count subquery of the album list needs product_collections_album.
CREATE INDEX personas_owner ON personas (account_id, id);
CREATE INDEX shared_works_owner ON shared_works (account_id, id);
CREATE INDEX conversation_memories_conversation ON conversation_memories (conversation_id, id);
CREATE INDEX conversation_saves_conversation ON conversation_saves (conversation_id, created_at DESC, id DESC);
CREATE INDEX product_ticket_messages_ticket ON product_ticket_messages (ticket_id);
CREATE INDEX product_albums_owner ON product_albums (account_id, id);
CREATE INDEX product_collections_album ON product_collections (account_id, album_id);
CREATE INDEX product_collections_owner ON product_collections (account_id, id);
CREATE INDEX product_orders_owner ON product_orders (account_id, id);
CREATE INDEX product_tickets_owner ON product_tickets (account_id, id);
CREATE INDEX product_reports_owner ON product_reports (account_id, id);
CREATE INDEX product_thread_members_account ON product_thread_members (account_id);
CREATE INDEX product_invites_inviter ON product_invites (inviter_id);
