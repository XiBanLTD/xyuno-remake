-- Every work-order read excludes R4-routed review rounds (ordinaryCase). Those rows are few,
-- so a partial index lets the exclusion probe them instead of scanning all routed evidence.
CREATE INDEX received_events_restricted ON business_archive.received_events (case_id,attempt_id)
    WHERE domain='review' AND ai_evidence ? 'routing' AND ai_evidence#>>'{routing,level}'='R4';
