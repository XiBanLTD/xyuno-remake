-- Run only against the isolated local copy:
-- PGOPTIONS='-c default_transaction_read_only=on' psql -X -w -h 127.0.0.1 -d xyuno_95_20261214_1148 -v ON_ERROR_STOP=1 -f scripts/diagnostics/model-catalog-preflight.sql
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
WITH expected(id, provider, upstream, enabled) AS (
    VALUES
        ('qwen4max','agent-real-qwen','qwen4-max',true),
        ('qwen38-flash','agent-real-qwen','qwen3.8-flash',true),
        ('deepseek-flash','agent-real-qwen','deepseek-v4.1-flash-1017',true),
        ('minimax-m4','agent-real-qwen','MiniMax/MiniMax-M4',true),
        ('ling-3.2-air','agent-real-qwen','antdigital/ling-3.2-air',false),
        ('kimi-k3.1-pro-centos','agent-centos','[次]kimi-k3.1-pro',true),
        ('gemini-3.1-pro-preview-c-ep','agent-centos','gemini-3.1-pro-preview-c-p',true),
        ('gemini-3.8-flash-c-pg','agent-centos','gemini-3.8-flash-c-pg',true),
        ('gemini-4-argon-c-ep','agent-centos','gemini-4-argon-c-ep',true)
)
SELECT
    e.id,
    r.id IS NOT NULL AS present,
    r.provider_id = e.provider AS provider_matches,
    r.upstream_model=e.upstream AS upstream_matches,
    r.enabled=e.enabled AS enabled_matches,
    r.enabled AS route_enabled,
    p.id IS NOT NULL AS provider_present,
    p.enabled AS provider_enabled,
    r.enabled AND p.enabled AS effective_enabled,
    r.revision AS route_revision,
    p.revision AS provider_revision,
    cardinality(r.allowed_tenants) AS tenant_count,
    cardinality(r.allowed_configurations) AS configuration_count
FROM expected e
LEFT JOIN webapp2.model_routes r ON r.id=e.id
LEFT JOIN webapp2.model_providers p ON p.id=r.provider_id
ORDER BY e.id;

-- Classification is computed before aggregation: unknown IDs never leave the server.
-- unknown_id means absent from the current catalog, not necessarily historically invalid.
WITH known(id) AS (
    VALUES
        ('qwen4max'),
        ('qwen38-flash'),
        ('deepseek-flash'),
        ('minimax-m4'),
        ('ling-3.2-air'),
        ('kimi-k3.1-pro-centos'),
        ('gemini-3.1-pro-preview-c-ep'),
        ('gemini-3.8-flash-c-pg'),
        ('gemini-4-argon-c-ep')
), items AS (
    SELECT 'routes' AS source, id AS model, false AS snapshot_gap
    FROM webapp2.model_routes
    UNION ALL
    SELECT 'conversations', model, false
    FROM webapp2.conversations
    UNION ALL
    SELECT 'executions', model,
        price IS NULL OR price = 'null'::jsonb OR price = '{}'::jsonb
    FROM billing.executions
    UNION ALL
    SELECT 'prices', model, false
    FROM billing.prices
    UNION ALL
    SELECT 'provider_executions', route_id, false
    FROM webapp2.provider_executions
), classified AS (
    SELECT *,
        CASE
            WHEN model IS NULL THEN 'null'
            WHEN btrim(model) = '' THEN 'empty'
            WHEN model IN (SELECT id FROM known) THEN 'public_9'
            WHEN model = 'qwen3.7-plus' THEN 'builtin'
            WHEN EXISTS (
                SELECT 1
                FROM webapp2.model_routes r
                WHERE r.id = items.model
            ) THEN 'other_existing_route'
            ELSE 'unknown_id'
        END AS category
    FROM items
)
SELECT
    source,
    category,
    count(*) AS rows,
    count(DISTINCT model) AS distinct_ids,
    count(*) FILTER (WHERE snapshot_gap) AS missing_price_snapshots
FROM classified
GROUP BY source, category
ORDER BY source, category;

SELECT count(*) AS routes,
 count(*) FILTER(WHERE r.enabled) AS enabled_routes,
 count(*) FILTER(WHERE p.id IS NULL) AS missing_provider,
 count(*) FILTER(WHERE r.enabled AND p.enabled) AS effective_enabled,
 count(*) FILTER(WHERE r.revision IS NULL OR r.revision<0) AS invalid_route_revision
FROM webapp2.model_routes r
LEFT JOIN webapp2.model_providers p ON p.id=r.provider_id;
SELECT count(*) AS providers,
 count(*) FILTER(WHERE enabled) AS enabled_providers,
 count(*) FILTER(WHERE revision IS NULL OR revision<0) AS invalid_revision,
 count(*) FILTER(WHERE base_url ~* '^https://') AS https,
 count(*) FILTER(WHERE base_url ~* '^http://(localhost|127[.]0[.]0[.]1|\[::1\])(:[0-9]+)?(/|$)') AS loopback_http,
 count(*) FILTER(WHERE base_url IS NULL OR NOT(base_url ~* '^https://' OR base_url ~* '^http://(localhost|127[.]0[.]0[.]1|\[::1\])(:[0-9]+)?(/|$)')) AS other_channel
FROM webapp2.model_providers;
SELECT count(*) AS prices,
 count(*) FILTER(WHERE enabled) AS enabled_prices,
 count(*) FILTER(WHERE revision IS NULL OR revision<0) AS invalid_revision,
 count(*) FILTER(WHERE NOT EXISTS(SELECT 1
            FROM webapp2.model_routes r
            WHERE r.id = p.model
        ) AND p.model<>'qwen3.7-plus') AS without_route,
 count(*) FILTER(WHERE p.model IS NULL OR btrim(p.model)='') AS empty_model
FROM billing.prices p;
SELECT count(*) AS routes_without_price
FROM webapp2.model_routes r WHERE NOT EXISTS(SELECT 1
    FROM billing.prices p
    WHERE p.model = r.id
);
SELECT count(*) AS provider_executions,
 count(*) FILTER(WHERE route_id IS NULL) AS null_route,
 count(*) FILTER(WHERE btrim(route_id)='') AS empty_route,
 count(*) FILTER(WHERE route_id IS NOT NULL AND NOT EXISTS(SELECT 1
            FROM webapp2.model_routes r
            WHERE r.id = e.route_id
        )) AS missing_route
FROM webapp2.provider_executions e;
-- qwen-real is a known historical public ID (1212 integration baseline).
-- Correlated aggregates preserve one row per billing execution, even with
-- duplicate account mappings or provider executions. No identifiers are emitted.
WITH historical AS (
    SELECT
        b.status,
        b.charged,
        linkage.matches,
        linkage.current_flash_matches
    FROM billing.executions b
    CROSS JOIN LATERAL (
        SELECT
            count(*) AS matches,
            count(*) FILTER (
                WHERE p.route_id = 'qwen38-flash'
            ) AS current_flash_matches
        FROM webapp2.provider_executions p
        WHERE p.request_id::text = b.request_id::text
          AND EXISTS (
              SELECT 1
              FROM webapp2.accounts a
              WHERE a.tenant_id::text = b.tenant_id::text
                AND a.upstream_user_id::text = b.user_id::text
                AND p.account_id::text = a.id::text
          )
    ) linkage
    WHERE b.model = 'qwen-real'
)
SELECT
    status,
    count(*) AS total,
    count(*) FILTER (WHERE matches = 1) AS exactly_linked,
    count(*) FILTER (WHERE matches = 0) AS unmatched,
    count(*) FILTER (WHERE matches > 1) AS ambiguous,
    count(*) FILTER (WHERE charged > 0) AS positive_charge,
    count(*) FILTER (
        WHERE matches = 1 AND current_flash_matches = 1
    ) AS exactly_linked_to_current_flash
FROM historical
GROUP BY status
ORDER BY status;
ROLLBACK;
