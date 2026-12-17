CREATE TABLE business_archive.moderation_outcome_evidence (
    tenant_id text NOT NULL,
    case_id text NOT NULL,
    attempt_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('exposure','confirmed_violation','spotcheck','guardrail_bypass','violation_revoked')),
    occurred_at timestamptz NOT NULL,
    evidence_id text NOT NULL,
    PRIMARY KEY (tenant_id,case_id,attempt_id,kind,evidence_id)
);
CREATE INDEX moderation_outcome_time ON business_archive.moderation_outcome_evidence(occurred_at,tenant_id);

CREATE TABLE business_archive.moderation_alerts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('r4_exposure','guardrail_bypass','guardrail_unavailable')),
    object_key text NOT NULL,
    level text NOT NULL CHECK (level IN ('R3','R4')),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','closed')),
    revision integer NOT NULL DEFAULT 0,
    count integer NOT NULL DEFAULT 1,
    first_at timestamptz NOT NULL,
    last_at timestamptz NOT NULL,
    claimed_by text,
    closed_at timestamptz,
    closed_by text,
    reason text,
    risk_review_id text REFERENCES business_archive.risk_reviews(id),
    UNIQUE (tenant_id,kind,object_key)
);
CREATE INDEX moderation_alerts_queue ON business_archive.moderation_alerts(tenant_id,status,last_at DESC);

CREATE TABLE business_archive.moderation_audit_access (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id text NOT NULL,
    tenant_id text,
    access_kind text NOT NULL,
    target text,
    row_count integer NOT NULL,
    accessed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION business_archive.refresh_case_moderation_alert(target_tenant text,target_case text,target_attempt text) RETURNS void LANGUAGE sql AS $$
    INSERT INTO business_archive.moderation_alerts(tenant_id,kind,object_key,level,count,first_at,last_at,risk_review_id)
    SELECT target_tenant,CASE WHEN e.kind='exposure' THEN 'r4_exposure' ELSE 'guardrail_bypass' END,
        jsonb_build_array(target_case,target_attempt)::text,
        CASE WHEN e.kind='exposure' THEN 'R4' ELSE 'R3' END,count(*)::integer,min(e.occurred_at),max(e.occurred_at),
        (SELECT min(r.id) FROM business_archive.risk_reviews r JOIN business_archive.security_audit_records a ON a.id=r.audit_record_id
          WHERE r.tenant_id=target_tenant AND r.direction='card' AND a.tenant_id=target_tenant
            AND a.link_evidence->>'case_id'=target_case AND a.link_evidence->>'attempt_id'=target_attempt)
    FROM business_archive.moderation_outcome_evidence e
    WHERE e.tenant_id=target_tenant AND e.case_id=target_case AND e.attempt_id=target_attempt
      AND (e.kind='guardrail_bypass' OR (e.kind='exposure' AND EXISTS (
        SELECT 1 FROM business_archive.received_events r WHERE r.domain='review' AND r.case_id=target_case
          AND r.attempt_id=target_attempt AND r.ai_evidence#>>'{routing,level}'='R4')))
    GROUP BY e.kind
    ON CONFLICT(tenant_id,kind,object_key) DO UPDATE SET count=excluded.count,
        first_at=excluded.first_at,last_at=excluded.last_at,risk_review_id=excluded.risk_review_id
$$;
