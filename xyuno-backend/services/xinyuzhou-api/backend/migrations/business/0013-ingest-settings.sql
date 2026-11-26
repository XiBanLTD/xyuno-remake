-- Data-access settings read by the Client worker; one row, changed with revision CAS and recorded per revision.
CREATE TABLE business_archive.ingest_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    stats_interval_minutes integer NOT NULL DEFAULT 15 CHECK (stats_interval_minutes BETWEEN 1 AND 1440),
    revision integer NOT NULL DEFAULT 0,
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO business_archive.ingest_settings DEFAULT VALUES;
CREATE TABLE business_archive.ingest_settings_revisions (
    revision integer PRIMARY KEY,
    stats_interval_minutes integer NOT NULL,
    actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
