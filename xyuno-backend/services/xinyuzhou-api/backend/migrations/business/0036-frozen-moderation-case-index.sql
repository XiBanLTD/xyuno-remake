-- The locked work-order read checks for an unfinished frozen-work scan of the same case attempt.
-- Without this index it scans every unfinished job while holding the order row lock.
CREATE INDEX frozen_moderation_case ON business_archive.frozen_moderation_jobs (case_id,attempt_id)
    WHERE state IN ('pending','claimed','recorded');
