ALTER TABLE business_archive.received_events
    ADD COLUMN ai_evidence jsonb,
    DROP CONSTRAINT received_events_domain_case_id_attempt_id_source_version_key;

CREATE UNIQUE INDEX received_events_state_version
    ON business_archive.received_events (domain,case_id,attempt_id,source_version)
    WHERE ai_evidence IS NULL;

CREATE INDEX received_events_review_ai_evidence
    ON business_archive.received_events (case_id,attempt_id,event_id)
    WHERE domain='review' AND ai_evidence IS NOT NULL;
