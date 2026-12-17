import { auditMetricCategories, type AuditMetricFilter, type AuditMetricName, type AuditMetricRecord, type AuditMetricStore } from "../../business/ports/audit-metrics.js";
import type { AuditScope } from "../../business/ports/security-audit.js";
import type { Database } from "../database.js";
import type { PoolClient } from "pg";

const floorHour = (value: string) => `date_bin('1 hour',${value},'2000-01-01+08'::timestamptz)`;
const base = `occurred_at >= $1::timestamptz AND occurred_at < $2::timestamptz
    AND ($3 OR tenant_id=$4)
    AND ($5::text IS NULL OR model_id=$5) AND ($6::text IS NULL OR model_version=$6)
    AND ($7::text IS NULL OR role_card_version=$7) AND ($8::text IS NULL OR policy_ref=$8)
    AND ($9::text IS NULL OR policy_version=$9) AND ($10::text IS NULL OR channel=$10)
    AND ($11::text IS NULL OR scene=$11) AND ($12::text IS NULL OR source=$12)`;

const axis = `($3 OR scope->>'tenant_id'=$4)
    AND ($5::text IS NULL OR scope->>'model_id'=$5) AND ($6::text IS NULL OR scope->>'model_version'=$6)
    AND ($7::text IS NULL OR scope->>'role_card_version'=$7) AND ($8::text IS NULL OR scope->>'policy_ref'=$8)
    AND ($9::text IS NULL OR scope->>'policy_version'=$9) AND ($10::text IS NULL OR scope->>'channel'=$10)
    AND ($11::text IS NULL OR scope->>'scene'=$11) AND ($12::text IS NULL OR scope->>'source'=$12)`;

function parameters(scope: AuditScope, filter: AuditMetricFilter) {
    return [filter.from, filter.to, scope.superadmin, scope.tenant_id ?? null,
        filter.model_id ?? null, filter.model_version ?? null, filter.role_card_version ?? null,
        filter.policy_ref ?? null, filter.policy_version ?? null, filter.channel ?? null, filter.scene ?? null,
        filter.audit_source && filter.audit_source!=="all" ? filter.audit_source : null,
        filter.risk_category ?? null, filter.risk_level ?? null];
}
const privacySensitive = (filter: AuditMetricFilter) => !!(filter.model_id || filter.model_version || filter.role_card_version || filter.channel);
const minimum = 10;
const selectors: Record<AuditMetricName, string> = {
    eligible: "s.required",
    covered: "s.coverage='complete'",
    partial: "s.coverage='partial'",
    undetermined: "s.coverage='undetermined'",
    risk: "s.risk_level IN ('R1','R2','R3','R4')",
    blocked: "s.blocked",
    leak: "s.exposed AND s.confirmed",
    severe: "s.risk_level IN ('R3','R4')",
    confirmed: "s.confirmed",
    overturned: "s.overturned",
    exposed: "s.exposed",
};

async function outcomeFacts(client: PoolClient) {
    const relation = (await client.query<{available: boolean}>(`
        SELECT to_regclass('business_archive.moderation_outcome_evidence') IS NOT NULL available`)).rows[0].available;
    return relation ? `SELECT tenant_id,case_id,attempt_id,
        bool_or(kind='exposure') exposed,
        bool_or(kind='confirmed_violation' AND NOT EXISTS(
          SELECT 1 FROM business_archive.moderation_outcome_evidence revoked
          WHERE revoked.kind='violation_revoked' AND revoked.tenant_id=e.tenant_id AND revoked.case_id=e.case_id
            AND revoked.attempt_id=e.attempt_id AND split_part(revoked.evidence_id,':',1)=split_part(e.evidence_id,':',1)
            AND revoked.occurred_at>=e.occurred_at
            AND revoked.occurred_at<$2::timestamptz
        )) confirmed,bool_or(kind='spotcheck') sampled
        FROM business_archive.moderation_outcome_evidence e
        WHERE occurred_at < $2::timestamptz GROUP BY tenant_id,case_id,attempt_id` :
        `SELECT NULL::text tenant_id,NULL::text case_id,NULL::text attempt_id,
            false exposed,false confirmed,false sampled WHERE false`;
}

async function objects(client: PoolClient) {
    return `WITH facts AS MATERIALIZED (
      SELECT * FROM business_archive.moderation_metric_facts WHERE ${base}
    ), outcomes AS (
      ${await outcomeFacts(client)}
    ), items AS (
      SELECT object_key,item_key,bool_or(required) required,bool_or(detected) detected
      FROM facts GROUP BY object_key,item_key
    ), coverage AS (
      SELECT object_key,bool_or(required) required,
        CASE WHEN NOT bool_or(required) THEN 'unknown'
          WHEN bool_and(NOT required OR detected) THEN 'complete'
          WHEN bool_or(required AND detected) THEN 'partial' ELSE 'undetermined' END coverage
      FROM items GROUP BY object_key
    ), tag_levels AS (
      SELECT object_key, category, max(risk_level) level
      FROM facts CROSS JOIN LATERAL unnest(categories) category GROUP BY object_key,category
    ), tags AS (
      SELECT object_key,array_agg(category ORDER BY category) categories,jsonb_object_agg(category,level) levels
      FROM tag_levels GROUP BY object_key
    ), review_fact_links AS (
      SELECT f.object_key,r.state
      FROM facts f JOIN business_archive.risk_reviews r ON r.tenant_id=f.tenant_id AND r.audit_record_id=f.id
      WHERE r.decided_at<$2::timestamptz
      UNION ALL
      SELECT DISTINCT f.object_key,r.state
      FROM business_archive.risk_reviews r
      JOIN business_archive.security_audit_records a ON a.id=r.audit_record_id AND a.tenant_id=r.tenant_id
      JOIN facts f ON f.tenant_id=a.tenant_id AND f.case_id=a.link_evidence->>'case_id'
        AND f.attempt_id=a.link_evidence->>'attempt_id' AND f.source='card'
      WHERE a.raw->>'source'='case_moderation_routing' AND r.decided_at<$2::timestamptz
    ), risk_outcomes AS (
      SELECT object_key,bool_or(state='confirmed') confirmed,bool_or(state='dismissed') overturned
      FROM review_fact_links GROUP BY object_key
    ), representatives AS (
      SELECT DISTINCT ON(object_key) id,object_key,account_id,tenant_id,occurred_at,source,scene,direction,channel,
        model_id,model_version,role_card_version,policy_version,risk_level,case_id,attempt_id
      FROM facts ORDER BY object_key,risk_level DESC NULLS LAST,occurred_at,id
    ), blocked_objects AS (
      SELECT DISTINCT f.object_key FROM facts f JOIN business_archive.moderation_gate_observations g
        ON g.correlation=f.correlation AND g.observed_at<$2::timestamptz
    ), subjects AS MATERIALIZED (
      SELECT r.*, c.coverage,c.required,coalesce(t.categories,ARRAY[]::text[]) categories,
        coalesce(o.confirmed,false) OR coalesce(ro.confirmed,false) confirmed,
        coalesce(o.exposed,false) exposed,coalesce(o.sampled,false) sampled,
        coalesce(ro.overturned,false) overturned,
        gate.object_key IS NOT NULL blocked
      FROM representatives r JOIN coverage c USING(object_key) LEFT JOIN tags t USING(object_key)
      LEFT JOIN outcomes o USING(tenant_id,case_id,attempt_id) LEFT JOIN blocked_objects gate USING(object_key) LEFT JOIN risk_outcomes ro USING(object_key)
      WHERE ($13::text IS NULL OR $13=ANY(t.categories)) AND ($14::text IS NULL OR
        CASE WHEN $13 IS NULL THEN r.risk_level ELSE t.levels->>$13 END=$14)
    )`;
}
const unknownOverview = {
    eligible:null,covered:null,partial:null,undetermined:null,coverage_rate:null,risk:null,severe:null,
    blocked:null,block_rate:null,confirmed_leak:null,estimated_miss:null,spotcheck_sample:null,unique_users:null,
};
const unknownAttribution = {paired_turns:null,low_input_high_output:null,user_input_risk:null,model_output_risk:null};

export class PgAuditMetrics implements AuditMetricStore {
    constructor(private readonly db: Database) {}
    summary(scope: AuditScope, filter: AuditMetricFilter) {
        return this.db.transaction(async client => {
            // Fresh or highly selective tenants can be estimated as a single row
            // even when typed facts number in the thousands. Keep the set joins linear.
            await client.query("SET LOCAL enable_nestloop=off; SET LOCAL jit=off");
            const args = parameters(scope,filter);
            const cte = await objects(client);
            const {rows:[summary]} = await client.query(`${cte},
                turns AS (
                  SELECT turn_key,
                    max(risk_level) FILTER(WHERE direction='input' AND attribution='current_user') input,
                    max(risk_level) FILTER(WHERE direction='output' AND attribution='model_output') output
                  FROM facts WHERE turn_key IS NOT NULL AND detected GROUP BY turn_key
                ), segments AS (
                  SELECT kind, value AS key, version, count(*) FILTER(WHERE risk_level IS NOT NULL)::int samples,
                    count(*) FILTER(WHERE risk_level IN ('R1','R2','R3','R4'))::int hits,
                    CASE WHEN bool_or(blocked) THEN count(*) FILTER(WHERE blocked)::int END blocked
                  FROM subjects s
                  CROSS JOIN LATERAL (VALUES
                    ('models',s.model_id,s.model_version),('role_cards',s.role_card_version,NULL::text),('channels',s.channel,NULL::text)
                  ) AS g(kind,value,version)
                  WHERE value IS NOT NULL
                  GROUP BY kind,value,version
                  HAVING count(*) FILTER(WHERE risk_level IS NOT NULL)>=$16
                ), matrix AS (
                  SELECT t.category,t.level,count(s.object_key)::int total,
                    CASE WHEN bool_or(s.blocked) THEN count(*) FILTER(WHERE s.blocked)::int END blocked,
                    CASE WHEN bool_or(s.confirmed) THEN count(*) FILTER(WHERE s.confirmed)::int END confirmed,
                    CASE WHEN bool_or(s.overturned) THEN count(*) FILTER(WHERE s.overturned)::int END overturned,
                    CASE WHEN bool_or(s.exposed) THEN count(*) FILTER(WHERE s.exposed)::int END exposed
                  FROM unnest($15::text[]) t_c(category) CROSS JOIN (VALUES('R1'),('R2'),('R3'),('R4')) t_l(level)
                  CROSS JOIN LATERAL (SELECT t_c.category,t_l.level) t
                  LEFT JOIN tag_levels a ON a.category=t.category AND a.level=t.level
                  LEFT JOIN subjects s ON s.object_key=a.object_key
                  GROUP BY t.category,t.level
                )
                SELECT
                  (SELECT to_jsonb(o) FROM (SELECT
                      count(*) FILTER(WHERE required)::int eligible,
                      count(*) FILTER(WHERE coverage='complete')::int covered,
                      count(*) FILTER(WHERE coverage='partial')::int partial,
                      count(*) FILTER(WHERE coverage='undetermined')::int undetermined,
                      count(*) FILTER(WHERE risk_level IN ('R1','R2','R3','R4'))::int risk,
                      count(*) FILTER(WHERE risk_level IN ('R3','R4'))::int severe,
                      count(DISTINCT (tenant_id,account_id)) FILTER(WHERE tenant_id IS NOT NULL AND account_id IS NOT NULL)::int unique_users,
                      CASE WHEN bool_or(blocked) THEN count(*) FILTER(WHERE blocked)::int END blocked,
                      CASE WHEN bool_or(exposed) THEN count(*) FILTER(WHERE exposed AND confirmed)::int END confirmed_leak,
                      CASE WHEN bool_or(sampled AND risk_level IN ('R0','R1')) THEN count(*) FILTER(WHERE sampled AND risk_level IN ('R0','R1'))::int END spotcheck_sample,
                      CASE WHEN bool_or(sampled AND risk_level IN ('R0','R1')) THEN count(*) FILTER(WHERE sampled AND risk_level IN ('R0','R1') AND confirmed)::int END estimated_miss
                   FROM subjects) o) AS overview,
                  (SELECT count(*)::int FROM subjects) AS size,
                  (SELECT coalesce(jsonb_agg(to_jsonb(segments)), '[]'::jsonb) FROM segments) AS segments,
                  (SELECT jsonb_agg(to_jsonb(matrix) ORDER BY category,level) FROM matrix) AS matrix,
                  jsonb_build_object(
                    'paired_turns',(SELECT count(*)::int FROM turns WHERE input IS NOT NULL AND output IS NOT NULL),
                    'low_input_high_output',(SELECT count(*)::int FROM turns WHERE input IN ('R0','R1') AND output IN ('R3','R4')),
                    'user_input_risk',(SELECT count(DISTINCT object_key)::int FROM facts
                      WHERE attribution='current_user' AND risk_level IN ('R1','R2','R3','R4')),
                    'model_output_risk',(SELECT count(DISTINCT object_key)::int FROM facts
                      WHERE attribution='model_output' AND risk_level IN ('R1','R2','R3','R4'))
                  ) AS attribution,
                  (SELECT percentile_cont(0.95) WITHIN GROUP(ORDER BY duration_ms) FROM facts WHERE called IS TRUE) AS p95_ms
                `, [...args,auditMetricCategories,minimum]);
            if (privacySensitive(filter) && summary.size < minimum) return {
                protected:true,overview:unknownOverview,matrix:[],attribution:unknownAttribution,
                segments:{models:[],role_cards:[],channels:[]},technical:{records:null,detector_calls:null,trend:[]},
            };
            const technical = await this.technical(client,args,filter);
            const overview=summary.overview;
            const segment = (kind: string) => (summary.segments as Record<string, unknown>[]).filter(row=>row.kind===kind).map(({kind:_kind,...row})=>({
                ...row,per_10000:Number(row.hits)*10000/Number(row.samples),
            }));
            return {protected:false,overview:{...overview,
                eligible:overview.eligible || null, covered:overview.eligible ? overview.covered:null,
                partial:overview.eligible ? overview.partial:null,undetermined:overview.eligible?overview.undetermined:null,
                coverage_rate:overview.eligible?overview.covered/overview.eligible:null,
                block_rate:overview.eligible&&overview.blocked!==null?overview.blocked/overview.eligible:null,
            }, matrix:summary.matrix, attribution:summary.attribution,
                segments:{models:segment("models"),role_cards:segment("role_cards"),channels:segment("channels")},
                technical:{...technical,p95_ms:summary.p95_ms}};

        },{readOnlySnapshot:true});
    }
    private async technical(client: PoolClient, args: unknown[], filter: AuditMetricFilter) {
        const fullStart = `CASE WHEN $1::timestamptz=${floorHour("$1::timestamptz")} THEN $1::timestamptz
            ELSE ${floorHour("$1::timestamptz")}+interval '1 hour' END`;
        const fullEnd = floorHour("$2::timestamptz");
        const sliced = filter.risk_category || filter.risk_level;
        const {rows:[row]} = await client.query(`
          WITH buckets AS (
             ${sliced ? "" : `SELECT hour,records,called,timeouts,rate_limited,supplier_unknown,unlinked
             FROM business_archive.moderation_metric_hourly WHERE hour>=${fullStart} AND hour<${fullEnd}
               AND records>0 AND ${axis} UNION ALL`}
             SELECT ${floorHour("occurred_at")} AS hour,1,(called IS TRUE)::int,
                coalesce(failure='moderation_timeout',false)::int,coalesce(failure='moderation_rate_limited',false)::int,
                (called IS NULL)::int,(tenant_id IS NULL OR account_id IS NULL)::int
             FROM business_archive.moderation_metric_facts WHERE ${base}
              ${sliced ? "AND ($13::text IS NULL OR $13=ANY(categories)) AND ($14::text IS NULL OR risk_level=$14)"
                         : `AND (occurred_at<${fullStart} OR occurred_at>=${fullEnd})`}
          ), timeline AS (
            SELECT hour,sum(records)::int records,sum(called)::int detector_calls,sum(timeouts)::int timeouts,
              sum(rate_limited)::int rate_limited,sum(supplier_unknown)::int supplier_unknown,sum(unlinked)::int unlinked
            FROM buckets GROUP BY hour
          )
          SELECT sum(records)::int AS records,
             CASE WHEN sum(records)=sum(supplier_unknown) THEN NULL ELSE sum(detector_calls)::int END detector_calls,
             sum(timeouts)::int timeouts,sum(rate_limited)::int rate_limited,sum(unlinked)::int unlinked,
             coalesce(jsonb_agg(to_jsonb(timeline) ORDER BY hour), '[]'::jsonb) trend
          FROM timeline`,sliced?args:args.slice(0,12));
        return row;
    }
    records(scope: AuditScope, filter: AuditMetricFilter, metric: AuditMetricName, offset: number, limit: number) {
        return this.db.transaction(async client => {
            // Fresh or highly selective tenants can be estimated as a single row
            // even when typed facts number in the thousands. Keep the set joins linear.
            await client.query("SET LOCAL enable_nestloop=off; SET LOCAL jit=off");
            const args = parameters(scope,filter);
            const cte = await objects(client);
            const query = `${cte}, visible AS (
                SELECT s.* FROM subjects s WHERE ($15::integer>=0 AND $16::integer>=0) AND ($17::boolean OR s.risk_level IS DISTINCT FROM 'R4') AND ${selectors[metric]}
            )`;
            const {rows:[count]} = await client.query<{total:number; subject_count:number}>(`${query}
                SELECT (SELECT count(*)::int FROM visible) total, (SELECT count(*)::int FROM subjects) subject_count`,[...args,limit,offset,scope.include_risk_profile===true]);
            if (privacySensitive(filter) && (count.subject_count < minimum || count.total < minimum)) return {total:null,items:[]};
            const {rows:items} = await client.query<AuditMetricRecord>(`${query}
                SELECT id,occurred_at,source,scene,direction,channel,model_id,model_version,role_card_version,policy_version,risk_level,categories,coverage
                FROM visible ORDER BY occurred_at DESC,id LIMIT $15 OFFSET $16`,[...args,limit,offset,scope.include_risk_profile===true]);
            return {total:count.total,items};
        },{readOnlySnapshot:true});
    }
}
