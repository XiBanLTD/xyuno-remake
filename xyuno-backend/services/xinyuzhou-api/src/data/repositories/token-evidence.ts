import { sql } from 'drizzle-orm';

// Execution, external provider, and gateway observations may describe the same
// model call. Keep one complete pair and flag discrepancies across the sources.
const display = sql`(array_agg(jsonb_strip_nulls(jsonb_build_object('prompt_tokens',prompt,'completion_tokens',completion,
                'total_tokens',total,'cached_tokens',cached)) ORDER BY (prompt IS NOT NULL AND completion IS NOT NULL) DESC,
                (cached IS NOT NULL) DESC,source_order) FILTER (WHERE prompt IS NOT NULL OR completion IS NOT NULL OR total IS NOT NULL))[1] display_usage,`;
export function tokenEvidence(includeDisplay = false) {
    return sql`CROSS JOIN LATERAL (
        SELECT count(DISTINCT (prompt,completion)) FILTER (WHERE prompt IS NOT NULL AND completion IS NOT NULL) pairs,
            min(prompt) FILTER (WHERE completion IS NOT NULL) prompt,min(completion) FILTER (WHERE prompt IS NOT NULL) completion,
            min(source_order) FILTER (WHERE prompt IS NOT NULL AND completion IS NOT NULL) source_order,
            count(DISTINCT prompt)>1 OR count(DISTINCT completion)>1 inconsistent,
            min(total) total_min,max(total) total_max,
            count(DISTINCT cached) FILTER (WHERE prompt IS NOT NULL AND completion IS NOT NULL) cached_values,
            min(cached) FILTER (WHERE prompt IS NOT NULL AND completion IS NOT NULL) cached,
            bool_or(u ?| ARRAY['prompt_tokens','completion_tokens','total_tokens','invalid_total']) IS TRUE seen,
            ${includeDisplay ? display : sql`` }
            bool_or((u ? 'total_tokens' AND total IS NULL) OR u->'invalid_total'='true'::jsonb) IS TRUE bad_total
        FROM (SELECT u,source_order,
            CASE WHEN jsonb_typeof(u->'cached_tokens')='number' AND u->>'cached_tokens' ~ '^[0-9]{1,12}$'
                AND jsonb_typeof(u->'prompt_tokens')='number' AND (u->'cached_tokens') <= (u->'prompt_tokens')
                THEN (u->>'cached_tokens')::bigint END AS cached,
            CASE WHEN jsonb_typeof(u->'total_tokens')='number' AND u->>'total_tokens' ~ '^[0-9]{1,13}$'
                THEN (u->>'total_tokens')::bigint END AS total,
            CASE WHEN jsonb_typeof(u->'prompt_tokens')='number' AND u->>'prompt_tokens' ~ '^[0-9]{1,12}$'
                THEN (u->>'prompt_tokens')::bigint END AS prompt,
            CASE WHEN jsonb_typeof(u->'completion_tokens')='number' AND u->>'completion_tokens' ~ '^[0-9]{1,12}$'
                THEN (u->>'completion_tokens')::bigint END AS completion
          FROM (VALUES(1,e.usage),(2,p.observed_usage),(3,p.response->'usage'),(2,g.usage)) observation(source_order,u)) validated
      ) obs CROSS JOIN LATERAL (SELECT COALESCE(g.conflicting,false) OR obs.inconsistent OR obs.bad_total OR
        (obs.total_min IS NOT NULL AND (obs.total_min<>obs.total_max OR
            (obs.pairs>0 AND obs.total_min<>obs.prompt+obs.completion))) conflict) integrity`;
}
