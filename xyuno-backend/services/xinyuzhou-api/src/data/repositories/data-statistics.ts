import { supplierCost, purchaseRate } from './supplier-cost.js';
import { contentFacts } from './account-content-bytes.js';
import { tokenEvidence } from './token-evidence.js';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { RankingColumn, StatisticsFilter, StatisticsRepository } from '../../business/ports/data-statistics.js';

// All joins from an execution are one-to-one on the composite business identity.
// Validate each observation independently. Cached/reasoning tokens are subsets.
function modelFacts(schema: string, f: StatisticsFilter) {
    const channel = sql`CASE WHEN e.model='qwen3.7-plus' THEN 'lingxin' ELSE COALESCE(pa.vendor,'unknown') END`;
    const purpose = sql`CASE WHEN e.purpose IN ('user','summary','profile','system_preview') THEN e.purpose ELSE 'unknown' END`;
    const predicates = [
        sql`e.created_at >= (${f.from}::date::timestamp AT TIME ZONE 'Asia/Shanghai')`,
        sql`e.created_at < ((${f.to}::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')`,
    ];
    if (f.tenant) predicates.push(sql`e.tenant_id=${f.tenant}`);
    if (f.user) predicates.push(sql`e.user_id=${f.user}`);
    if (f.account) predicates.push(sql`a.id=${f.account}`);
    if (f.model) predicates.push(sql`e.model=${f.model}`);
    if (f.pricingRef) predicates.push(sql`e.price->>'pricing_ref'=${f.pricingRef}`);
    if (f.priceRevision) predicates.push(sql`e.price->>'revision'=${f.priceRevision}`);
    if (f.request) predicates.push(sql`e.request_id=${f.request}`);
    if (f.status) predicates.push(sql`e.status=ANY(string_to_array(${f.status},','))`);
    if (f.channel) predicates.push(sql`${channel}=ANY(string_to_array(${f.channel},','))`);
    if (f.purpose) predicates.push(sql`${purpose}=${f.purpose}`);
    return sql`SELECT e.tenant_id,e.user_id,e.request_id,a.id AS account_id,e.model,e.model_version,e.status,
        e.price,e.reason,p.error_code,e.created_at,e.updated_at,${purpose} AS purpose,${channel} AS channel,
        (e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
        CASE WHEN obs.pairs=1 AND NOT integrity.conflict THEN obs.prompt END AS input,
        CASE WHEN obs.pairs=1 AND NOT integrity.conflict THEN obs.completion END AS output,
        obs.seen, integrity.conflict, obs.source_order, e.charged,
        pa.unit AS currency,
        ${supplierCost} AS supplier_cost
      FROM ${sql.identifier(schema)}.executions e
      LEFT JOIN accounts a ON a.tenant_id=e.tenant_id AND a.upstream_user_id=e.user_id
      LEFT JOIN provider_executions p ON p.account_id=a.id AND p.request_id=e.request_id
      LEFT JOIN gateway_token_observations g ON g.account_id=a.id AND g.request_id=e.request_id
      LEFT JOIN procurement_calls pc ON pc.user_account=a.id AND pc.request_id=e.request_id
      LEFT JOIN procurement_accounts pa ON pa.id=pc.account_id
      ${purchaseRate}
      ${tokenEvidence()} WHERE ${sql.join(predicates,sql` AND `)}`;
}
const modelCounters = sql`count(DISTINCT (tenant_id,user_id))::text user_count,count(*)::text request_count,
    count(input)::text complete_count,count(DISTINCT (tenant_id,user_id)) FILTER (WHERE input IS NOT NULL)::text known_user_count,count(*) FILTER (WHERE input IS NULL AND seen)::text partial_count,
    count(*) FILTER (WHERE NOT seen)::text missing_count,count(*) FILTER (WHERE conflict)::text conflict_count,
    sum(input)::text input_tokens,sum(output)::text output_tokens,sum(input+output)::text total_tokens,
    round(sum(input+output)/nullif(count(DISTINCT (tenant_id,user_id)),0),2)::text tokens_per_user,
    round(sum(input+output)/nullif(count(input),0),2)::text tokens_per_request,
    round(sum(input+output)/nullif(count(DISTINCT (tenant_id,user_id)) FILTER (WHERE input IS NOT NULL),0),2)::text tokens_per_known_user,
    round(count(input)*100.0/nullif(count(*),0),2)::text coverage_pct,
    count(*) FILTER (WHERE status='pending_usage')::text pending_usage_count,
    count(*) FILTER (WHERE status='pending_reconcile')::text pending_reconcile_count,
    count(*) FILTER (WHERE input IS NOT NULL AND source_order=1)::text billing_source_count,
    count(*) FILTER (WHERE input IS NOT NULL AND source_order=2)::text observed_source_count,
    count(*) FILTER (WHERE input IS NOT NULL AND source_order=3)::text response_source_count,
    count(*) FILTER (WHERE status='reserved')::text reserved_count,sum(charged)::text charged_microcredits`;

function accountsScope(f: StatisticsFilter) {
    const where = [sql`true`];
    if (f.tenant) where.push(sql`a.tenant_id=${f.tenant}`);
    if (f.account) where.push(sql`a.id=${f.account}`);
    return sql`SELECT a.id,a.tenant_id,a.upstream_user_id AS user_id,a.display->>'name' AS account_name,a.product_status
       FROM accounts a WHERE ${sql.join(where,sql` AND `)}`;
}
const contentCounters = sql`COALESCE(sum(structured_bytes),0)::text structured_bytes,
    COALESCE(sum(asset_bytes),0)::text asset_bytes,COALESCE(sum(structured_bytes+asset_bytes),0)::text total_bytes,
    count(*) FILTER (WHERE category='messages')::text message_count,count(*) FILTER (WHERE category='conversations')::text conversation_count,
    count(*) FILTER (WHERE category IN ('personal_works','shared_works'))::text work_count,
    count(*) FILTER (WHERE category='personal_works')::text personal_work_count,count(*) FILTER (WHERE category='shared_works')::text shared_work_count,
    count(*) FILTER (WHERE category='assets' AND dimension='ready')::text ready_asset_count,
    count(*) FILTER (WHERE category='assets' AND dimension='pending')::text pending_asset_count,
    count(*) FILTER (WHERE category='assets' AND dimension='deleting')::text deleting_asset_count`;
type Row = Record<string,unknown>;
export class PgStatisticsRepository implements StatisticsRepository {
    private readonly orm;
    constructor(client: PoolClient,private readonly schema:()=>string) { this.orm=drizzle({client}); }
    async modelSummary(f: StatisticsFilter) {
        const {rows} = await this.orm.execute<Row & {kind:string;key:string|null}>(sql`WITH facts AS (${modelFacts(this.schema(),f)})
            SELECT CASE WHEN GROUPING(day)=0 THEN 'day' WHEN GROUPING(model)=0 THEN 'model'
                       WHEN GROUPING(purpose)=0 THEN 'purpose' WHEN GROUPING(channel)=0 THEN 'channel' ELSE 'total' END kind,
                COALESCE(day::text,model,purpose,channel) AS key,${modelCounters},
                min(created_at) first_request_at,max(updated_at) updated_at
            FROM facts GROUP BY GROUPING SETS((),(day),(model),(purpose),(channel)) ORDER BY kind,key`);
        const groups: Record<string,Row[]> = {day:[],model:[],purpose:[],channel:[]};
        let total: Row = {};
        for (const {kind,key,...metrics} of rows) {
            if (kind==='total') total=metrics;
            else groups[kind].push(kind==='day'?{day:key,...metrics}:{key,...metrics});
        }
        const pricing = await this.orm.execute<Row>(sql`WITH facts AS (${modelFacts(this.schema(),f)})
            SELECT day::text AS date,model AS model_id,model_version,
                price->>'pricing_ref' AS pricing_ref,price->>'revision' AS price_revision,
                price AS price_snapshot,count(*)::text AS calls,
                count(*) FILTER (WHERE charged>0)::text AS charged_calls,
                count(*) FILTER (WHERE error_code IS NOT NULL)::text AS failed_calls,NULL::bigint AS supplier_failure_calls,
                NULL::bigint AS guardrail_rejected_calls,
                sum(input)::text AS input_tokens,sum(output)::text AS output_tokens,
                (sum(charged)::numeric/1000000)::text AS charged_points,
                CASE WHEN count(supplier_cost)=count(*) THEN sum(supplier_cost)::text END AS supplier_cost,currency,
                count(supplier_cost)::text AS supplier_cost_known_calls,
                count(*) FILTER (WHERE supplier_cost IS NULL)::text AS supplier_cost_unknown_calls
            FROM facts GROUP BY day,model,model_version,price,currency ORDER BY day,model,model_version,price::text,currency`);
        return {daily_pricing:pricing.rows,model:total,trend:groups.day,by_model:groups.model,by_purpose:groups.purpose,by_channel:groups.channel};
    }
    async contentSummary(f: StatisticsFilter) {
        const {rows} = await this.orm.execute<Row & {kind:string;category:string|null;dimension:string|null;pending:string[]}>(sql`
            WITH scoped AS (${accountsScope(f)}), facts AS (${contentFacts}), results AS (
                SELECT CASE WHEN grouping(category)=1 THEN 'total' WHEN grouping(dimension)=1 THEN 'category' ELSE 'dimension' END kind,
                    category,dimension,count(*) FILTER(WHERE category<>'assets' OR dimension='ready')::text AS item_count,${contentCounters}
                FROM facts GROUP BY GROUPING SETS((),(category),(category,dimension)))
            SELECT *, ARRAY(SELECT category FROM content_measurement_backfills WHERE NOT ready ORDER BY category) pending
            FROM results ORDER BY category,dimension`);
        const categories: Row[]=[], dimensions:Row[]=[];
        let total:Row={};
        for (const {kind,category,dimension,pending,...metrics} of rows) {
            if (kind==='total') total={...metrics,complete:pending.length===0,pending_categories:pending};
            else if(kind==='category') categories.push({category,...metrics});
            else dimensions.push({category,dimension,...metrics});
        }
        return {...total,categories,dimensions};
    }
    async userRanking(f: StatisticsFilter,sort: RankingColumn,limit: number,offset: number,direction: "asc" | "desc" = "desc") {
        const pending = await this.orm.execute(sql`SELECT 1 FROM content_measurement_backfills WHERE NOT ready LIMIT 1`);
        if (pending.rows.length) return {ready:false,items:[],fingerprint:'',more:false};
        const sortMetric=sql.identifier(sort);
        const typedMetric=sort === 'last_request_at' ? sortMetric : sql`${sortMetric}::numeric`;
        const order = direction === 'asc' ? sql`ASC` : sql`DESC`;
        const {rows:[result]} = await this.orm.execute<{items:Row[];fingerprint:string;total:string}>(sql`WITH scoped AS (${accountsScope(f)}),
          usage_facts AS (${modelFacts(this.schema(),f)}), model_users AS (
            SELECT tenant_id,user_id,max(created_at) last_request_at,${modelCounters} FROM usage_facts GROUP BY tenant_id,user_id
          ), content_facts AS (${contentFacts}), content_users AS (
            SELECT account_id,${contentCounters} FROM content_facts GROUP BY account_id
          ), users AS (
            SELECT a.id AS account_id,COALESCE(a.tenant_id,m.tenant_id) tenant_id,COALESCE(a.user_id,m.user_id) user_id,
                a.account_name,a.product_status,m.last_request_at,
                COALESCE(m.request_count,'0') request_count,COALESCE(m.user_count,'0') user_count,
                COALESCE(m.complete_count,'0') complete_count,COALESCE(m.partial_count,'0') partial_count,COALESCE(m.missing_count,'0') missing_count,
                m.input_tokens,m.output_tokens,m.total_tokens,m.tokens_per_user,m.tokens_per_request,m.coverage_pct,
                CASE WHEN a.id IS NOT NULL THEN COALESCE(c.structured_bytes,'0') END structured_bytes,
                CASE WHEN a.id IS NOT NULL THEN COALESCE(c.asset_bytes,'0') END asset_bytes,
                CASE WHEN a.id IS NOT NULL THEN COALESCE(c.total_bytes,'0') END total_bytes,
                CASE WHEN a.id IS NOT NULL THEN COALESCE(c.work_count,'0') END work_count,
                CASE WHEN a.id IS NOT NULL THEN COALESCE(c.message_count,'0') END message_count,
                CASE WHEN a.id IS NOT NULL THEN COALESCE(c.conversation_count,'0') END conversation_count
            FROM scoped a FULL JOIN model_users m ON m.tenant_id=a.tenant_id AND m.user_id=a.user_id
              LEFT JOIN content_users c ON c.account_id=a.id
          ), ordered AS MATERIALIZED (
            SELECT users.*,row_number() OVER (ORDER BY ${typedMetric} ${order} NULLS LAST, tenant_id COLLATE "C",user_id COLLATE "C",account_id COLLATE "C") AS position
            FROM users
          ), slice AS (
            SELECT * FROM ordered ORDER BY position OFFSET ${offset} LIMIT ${limit+1}
          ) SELECT COALESCE((SELECT jsonb_agg(to_jsonb(s)-'position' ORDER BY position) FROM slice s),'[]'::jsonb) items,
            count(*)::text total, md5(COALESCE(bit_xor(hashtextextended(jsonb_build_array(tenant_id,user_id,account_id,${sortMetric})::text,position))::text,'')||':'||count(*)::text) fingerprint
            FROM ordered`);
        return {ready:true,total:Number(result.total),items:result.items.slice(0,limit),fingerprint:result.fingerprint,more:result.items.length>limit};
    }
}
