ALTER TABLE case_archive_outbox ADD COLUMN lease_generation bigint NOT NULL DEFAULT 0;
