-- Batch 4 (G2): a notification can be marked read one by one, next to the per-category watermark in product_event_receipts.
-- An event is read when it lies under a receipt of its category or has a row here; the rows go with the event.
CREATE TABLE product_event_reads (
  account_id text NOT NULL REFERENCES accounts(id), seq bigint NOT NULL REFERENCES product_events(seq) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,seq)
);
