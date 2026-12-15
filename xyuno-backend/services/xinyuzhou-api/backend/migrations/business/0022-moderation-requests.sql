CREATE TABLE business_archive.moderation_requests (
 id text PRIMARY KEY,
 content_digest text NOT NULL,
 allowed boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz
);
