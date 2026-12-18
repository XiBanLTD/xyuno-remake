-- In-app alert subscriptions: which alert kinds and levels an operator follows, and when they last read them.
CREATE TABLE business_archive.moderation_alert_subscriptions (
    admin_id text PRIMARY KEY,
    kinds text[] NOT NULL CHECK (kinds <@ ARRAY['r4_exposure','guardrail_bypass','guardrail_unavailable']),
    levels text[] NOT NULL CHECK (levels <@ ARRAY['R3','R4']),
    seen_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
