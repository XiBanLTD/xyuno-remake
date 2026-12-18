-- Read marks for personal work-order notices; a notice is identified by order, derived event and history time.
CREATE TABLE business_archive.work_order_notice_reads (
    actor_id text NOT NULL,
    order_id text NOT NULL REFERENCES business_archive.work_orders(id) ON DELETE CASCADE,
    event text NOT NULL CHECK (event IN ('assigned','transferred_in','transferred_out','failed','unknown')),
    at timestamptz NOT NULL,
    read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (actor_id,order_id,event,at)
);
CREATE INDEX work_order_notice_reads_age ON business_archive.work_order_notice_reads(read_at);
