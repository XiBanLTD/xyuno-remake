-- PG6: support-ticket event polling (supportEvents) reads only these two kinds, about 1/200 of product_events. Without this index the
-- cursor aggregate and the page query scan the whole table (95 ms and 169 ms at 2,000,000 events in the baseline); with it they read the partial index.
-- The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed. The build scans product_events once
-- and holds a SHARE lock on it (blocks event writes, not reads) until it finishes (59 ms at 2,000,000 events).
CREATE INDEX product_events_support_seq ON product_events (seq) WHERE kind IN ('support_ticket_changed', 'support_reply');
