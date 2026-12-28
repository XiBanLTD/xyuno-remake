-- PG3 follow-up (docs/PAGINATION_EXPLAIN_BASELINE_20261225.md): the ledger listing reads WHERE tenant_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT n.
-- The unique index (tenant_id, user_id, operation_id) cannot give that order, so the planner walks the primary key backwards and filters. For a user
-- with a long history and no recent entries (about 5,000 entries all in the oldest tenth of a 1.5 million row table) that read 21,715 blocks, 101 ms;
-- with this index it reads 24 blocks, 0.1 ms. Other users already use the unique index and do not change.
-- The index is about 58 MB at 1.5 million entries and took about 2 s to build on a development machine.
-- The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed. The build holds a SHARE lock on the ledger table
-- (blocks inserts, not reads) until it finishes, and every reservation, settlement and adjustment inserts an entry. Run the migration before serving
-- traffic or in a maintenance window sized from the table size.
CREATE INDEX entries_user_page ON billing.entries (tenant_id, user_id, id);
