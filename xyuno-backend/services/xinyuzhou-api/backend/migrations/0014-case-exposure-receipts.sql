CREATE UNIQUE INDEX case_exposure_once ON case_archive_outbox (domain,case_id,attempt_id,status)
    WHERE status='exposure_observed';
