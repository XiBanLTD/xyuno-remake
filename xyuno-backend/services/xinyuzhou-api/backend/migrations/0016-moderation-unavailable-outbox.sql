CREATE TABLE moderation_unavailable_outbox (
    id text PRIMARY KEY,
    payload jsonb NOT NULL,
    retry_after timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX moderation_unavailable_outbox_due ON moderation_unavailable_outbox(retry_after,id);
