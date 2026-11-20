CREATE SCHEMA IF NOT EXISTS business_archive;

CREATE TABLE business_archive.case_files (
    domain text NOT NULL CHECK (domain IN ('review','creator','report','participation','withdrawal')),
    case_id text NOT NULL,
    attempt_id text NOT NULL,
    tenant_id text NOT NULL,
    account_id text NOT NULL,
    submitted_at timestamptz NOT NULL,
    evidence jsonb NOT NULL,
    outcome jsonb NOT NULL,
    status text NOT NULL,
    source_version bigint NOT NULL CHECK (source_version >= 0),
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (domain,case_id,attempt_id)
);
CREATE INDEX case_files_queue ON business_archive.case_files(domain,tenant_id,case_id,source_version DESC);
CREATE INDEX case_files_latest ON business_archive.case_files(domain,case_id,source_version DESC);
CREATE TABLE business_archive.received_events (
    event_id text PRIMARY KEY,
    digest text NOT NULL,
    domain text NOT NULL,
    case_id text NOT NULL,
    attempt_id text NOT NULL,
    source_version bigint NOT NULL,
    UNIQUE (domain,case_id,attempt_id,source_version)
);
CREATE TABLE business_archive.case_decisions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    domain text NOT NULL,
    case_id text NOT NULL,
    attempt_id text NOT NULL,
    actor_id text NOT NULL,
    actor_role text NOT NULL,
    tenant_scope text,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    operation text NOT NULL,
    method text NOT NULL,
    path text NOT NULL,
    instruction jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('sending','unknown','applied','refused')),
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (domain,case_id,attempt_id) REFERENCES business_archive.case_files
);
CREATE UNIQUE INDEX case_decisions_inflight ON business_archive.case_decisions(domain,case_id,attempt_id) WHERE state IN ('sending','unknown');
CREATE INDEX case_decisions_request ON business_archive.case_decisions(actor_id,request_key,id DESC);
