CREATE TABLE content_provenance_filing_settings (
 tenant_id text NOT NULL, model text NOT NULL CHECK (length(btrim(model)) > 0),
 status text NOT NULL CHECK (status IN ('not_recorded','algorithm_filed','filing_pending','filing_failed')),
 revision integer NOT NULL CHECK (revision > 0),
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id, model)
);
