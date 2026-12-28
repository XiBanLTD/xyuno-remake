-- PG11: /me/generated-results pages by (decided_at, id) instead of by the sha256 id (docs/BACKEND_ARCHITECTURE_TODO.md PG11).
-- The existing generation_reviews_inbox (account_id, id) serves the old id order and stays. This partial index serves
-- WHERE account_id=$1 AND status='approved' AND (decided_at, id) > ($2, $3) ORDER BY decided_at, id.
-- The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed. The build holds a SHARE lock
-- on generation_reviews (blocks writes, not reads) until it finishes. Run the migration before serving traffic.
CREATE INDEX generation_reviews_inbox_decided ON generation_reviews (account_id, decided_at, id) WHERE status='approved';
