CREATE TABLE dashboard_refresh_settings (
  singleton boolean PRIMARY KEY CHECK (singleton),
  interval_minutes integer NOT NULL CHECK (interval_minutes BETWEEN 1 AND 1440),
  revision integer NOT NULL DEFAULT 0
);
INSERT INTO dashboard_refresh_settings(singleton, interval_minutes) VALUES (true, 15);

CREATE TABLE dashboard_read_snapshots (
  spec jsonb PRIMARY KEY,
  payload jsonb,
  refreshed_at timestamptz,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  pinned boolean NOT NULL DEFAULT false
);
INSERT INTO dashboard_read_snapshots(spec, pinned)
VALUES ('{"scope":null,"query":{"view":"overview","range":"30d"}}', true);
