// Bind unvalidated legacy inputs and pre-serialized JSON without a column encoder.
// Keep undefined as PostgreSQL NULL; typed values below are validated primitives only.
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { DashboardRepository, DashboardFilters, RangeArgs, CardMetricRow, KpiDailyRow, WorkMetricRow, WorkSource, WeightAudit, WorkTrend, FeatureStat, ActivityMetric, Cohort } from '../../business/ports/product-dashboard.js';
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw('')); }
// Historical local board fixtures have their own tenant. Their synthetic global
// snapshots have no tenant, but carry the seed's reserved record prefix.
const demoTenant = 'local-board-demo';
const dashboardTenant = (column: string) => `(${column} IS DISTINCT FROM '${demoTenant}' AND ($1::text IS NULL OR ${column}=$1))`;
// Resolve the large snapshot once per active conversation, not once per work/message pair.
// Work rankings include all readers. Card attribution additionally scopes the reader.
function conversationTurns(start: number, end: number, scopedReaders: boolean) {
    return `conversation_turns AS MATERIALIZED (
        SELECT m.conversation_id, v.work_id, v.work_snapshot->>'publication_id' AS publication_id, m.turns
        FROM (SELECT conversation_id, count(*) AS turns FROM messages
              WHERE active AND role='user' AND created_at BETWEEN $${start} AND $${end}
              GROUP BY conversation_id) m
        JOIN conversations v ON v.id=m.conversation_id
        ${scopedReaders ? `JOIN accounts reader ON reader.id=v.account_id WHERE ${dashboardTenant('reader.tenant_id')}` : ''}
    )`;
}
const samples = tables.dashboardOnlineSnapshots;
const scopeFilter = (scope: string | null) => scope === null ? sql`${samples.tenant_id} IS NULL` : sql`${samples.tenant_id}=${scope}`;
const versionedSample = sql`starts_with(${samples.id}, 'online2_')`;
// Legacy sampling could write both an unassigned guest group and a global total at the same instant.
const realSnapshot = sql`${samples.id} NOT LIKE 'local-board-%' AND ${samples.tenant_id} IS DISTINCT FROM ${demoTenant}
    AND (${samples.tenant_id} IS NOT NULL OR ${versionedSample} OR NOT EXISTS (
        SELECT 1 FROM dashboard_online_snapshots other WHERE (other.tenant_id IS NULL OR other.tenant_id=${demoTenant})
            AND other.captured_at=${samples.captured_at} AND other.id<>${samples.id} AND other.id NOT LIKE 'local-board-%'))`;
const sampleFields = {
    captured_at: samples.captured_at, logged_in_count: samples.logged_in_count, guest_count: samples.guest_count,
    active_sessions: samples.active_sessions, voice_playing: samples.voice_playing,
    running_tasks: sql<number | null>`CASE WHEN ${versionedSample} THEN ${samples.running_tasks} END`,
};
function filters(input: DashboardFilters) { const values: unknown[] = [input.scope], clauses = [dashboardTenant('a.tenant_id')]; const add = (clause: string, value: string) => { values.push(value); clauses.push(clause.replace('$N', '$' + values.length)); }; if (input.tenant)
    add('a.tenant_id=$N', input.tenant); if (input.kind)
    add('p.kind=$N', input.kind); if (input.moderation)
    add('p.moderation_status=$N', input.moderation); if (input.tag)
    add(`EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.content->'tags')='array' THEN p.content->'tags' ELSE '[]'::jsonb END) t(value) WHERE t.value=$N)`, input.tag); if (input.author)
    add(`strpos(lower(concat_ws(' ',p.account_id,p.author_name,a.display->>'name')),lower($N))>0`, input.author); if (input.workName)
    add(`p.name ILIKE '%' || $N || '%'`, input.workName); return { values, where: clauses.join(' AND ') }; }
export class PgDashboardRepository implements DashboardRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) { if (this.connection instanceof Database) {
        const client = await this.connection.connect();
        try {
            return pgResult(await drizzle({ client }).execute<T>(query));
        }
        catch (error) {
            throw databaseError(error, 'query');
        }
        finally {
            client.release();
        }
    } return pgResult(await drizzle({ client: this.connection }).execute<T>(query)); }
    kpiDaily(input: DashboardFilters, from: Date, to: Date) {
        const f = filters(input), start = f.values.length + 1, end = start + 1, status = end + 1;
        // Aggregate the last seven Shanghai days in one query. Duration uses persisted
        // day facts: lifetime account_activity.total_ms cannot reconstruct past days.
        return this.run<KpiDailyRow>(statement(`WITH bounds AS (
            SELECT ($${start}::timestamptz AT TIME ZONE 'Asia/Shanghai')::date AS first_day,
                (($${end}::timestamptz - interval '1 microsecond') AT TIME ZONE 'Asia/Shanghai')::date AS last_day
        ), days AS (
            SELECT generate_series(greatest(first_day,last_day-6),last_day,interval '1 day')::date AS day FROM bounds
        ), activity AS (
            SELECT d.day,count(*)::integer AS dau,avg(d.active_ms)::float8/60000 AS average_online_minutes
            FROM account_activity_days d JOIN accounts a ON a.id=d.account_id
            WHERE ${dashboardTenant('a.tenant_id')} AND d.day BETWEEN (SELECT min(day) FROM days) AND (SELECT max(day) FROM days)
            GROUP BY d.day
        ), registrations AS (
            SELECT (a.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,count(*)::integer AS new_users,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=a.id
                    AND d.day=(a.created_at AT TIME ZONE 'Asia/Shanghai')::date+1))::float8/count(*) AS d1_retention
            FROM accounts a WHERE ${dashboardTenant('a.tenant_id')} AND a.created_at >= $${start} AND a.created_at < $${end}
                AND (a.created_at AT TIME ZONE 'Asia/Shanghai')::date >= (SELECT min(day) FROM days)
            GROUP BY day
        ), usage AS (
            SELECT (created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,count(*)::integer AS feature_calls
            FROM product_usage_events WHERE ${dashboardTenant('tenant_id')} AND created_at >= $${start} AND created_at < $${end}
                AND (created_at AT TIME ZONE 'Asia/Shanghai')::date >= (SELECT min(day) FROM days)
            GROUP BY day
        ), daily_conversations AS MATERIALIZED (
            SELECT m.day,v.work_id,v.work_snapshot->>'publication_id' AS publication_id
            FROM (SELECT DISTINCT conversation_id,(created_at AT TIME ZONE 'Asia/Shanghai')::date AS day
                  FROM messages WHERE active AND role='user' AND created_at >= $${start} AND created_at < $${end}
                    AND (created_at AT TIME ZONE 'Asia/Shanghai')::date >= (SELECT min(day) FROM days)) m
            JOIN conversations v ON v.id=m.conversation_id
        ), active_works AS (
            SELECT p.id,p.source_work_id FROM shared_works p JOIN accounts a ON a.id=p.account_id
            WHERE ${f.where} AND (p.visibility IN ('public','unlisted') OR p.moderation_status='taken_down')
                AND p.moderation_status=$${status}
        ), active AS (
            -- Two equality joins instead of one OR join; DISTINCT keeps a work matched both ways counted once.
            SELECT day,count(DISTINCT id)::integer AS active_works FROM (
                SELECT v.day,p.id FROM active_works p JOIN daily_conversations v ON v.work_id=p.source_work_id
                UNION ALL
                SELECT v.day,p.id FROM active_works p JOIN daily_conversations v ON v.publication_id=p.id
            ) matched
            GROUP BY day
        ) SELECT days.day::text,activity.average_online_minutes,coalesce(activity.dau,0) AS dau,
            coalesce(registrations.new_users,0) AS new_users,
            CASE WHEN days.day+2 <= (now() AT TIME ZONE 'Asia/Shanghai')::date THEN registrations.d1_retention END AS d1_retention,
            coalesce(active.active_works,0) AS active_works,coalesce(usage.feature_calls,0) AS feature_calls
            FROM days LEFT JOIN activity USING(day) LEFT JOIN registrations USING(day)
                LEFT JOIN usage USING(day) LEFT JOIN active USING(day) ORDER BY days.day`,
            [...f.values, from, to, input.moderation || 'approved']));
    }
    recordUsage(values: [
        id: string,
        accountId: string | null,
        tenant: string | null,
        feature: string,
        source: string,
        result: string,
        duration: number,
        errorCode: string,
        publicationId: unknown
    ]) {
        return this.query(async orm => orm.insert(tables.productUsageEvents).values({ id: values[0], account_id: values[1], tenant_id: values[2], feature: values[3], source: values[4], result: values[5], duration_ms: values[6], error_code: values[7], publication_id: sql`${sql.param(values[8])}` }).execute());
    }
    latestScopedSamples([scope, from, to]: RangeArgs) {
        return this.query(orm => orm.select(sampleFields).from(samples)
            .where(sql`${realSnapshot} AND ${scopeFilter(scope)} AND ${samples.captured_at} BETWEEN ${from} AND ${to}`)
            .orderBy(desc(samples.captured_at)).limit(2));
    }
    onlineSeries([scope, from, to]: RangeArgs) {
        return this.query(async orm => rowsResult(await orm.select(sampleFields).from(samples)
            .where(sql`${realSnapshot} AND ${scopeFilter(scope)} AND ${samples.captured_at} BETWEEN ${from} AND ${to}`)
            .orderBy(asc(samples.captured_at))));
    }
    workRows(input: DashboardFilters, status: string, from: Date, to: Date) {
        const f = filters(input);
        f.values.push(status);
        const statusParam = f.values.length;
        return this.run<WorkMetricRow>(statement(`
    WITH ${conversationTurns(statusParam + 1, statusParam + 2, false)}
    SELECT p.id,p.name,p.kind,p.published_at,p.read_count,p.account_id AS author_id,
      COALESCE(NULLIF(btrim(a.display->>'name'),''),NULLIF(btrim(p.author_name),''),p.account_id) AS author_label,
      ARRAY(SELECT DISTINCT btrim(category #>> '{}')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.content->'categories')='array' THEN p.content->'categories' ELSE '[]'::jsonb END) category
        WHERE jsonb_typeof(category)='string' AND btrim(category #>> '{}')<>'') AS categories,
      COALESCE(w.turns,0)::integer AS conversation_turns,
      COALESCE(l.likes,0)::integer AS likes,
      COALESCE(k.collections,0)::integer AS collections,
      COALESCE(x.multiplier_bps,10000)::integer AS multiplier_bps,
      x.expires_at AS weight_expires_at
    FROM shared_works p JOIN accounts a ON a.id=p.account_id
    -- A conversation counts once per work whether it matches by source, by publication or both.
    LEFT JOIN (SELECT id,sum(turns) AS turns FROM (
        SELECT s.id,v.conversation_id,v.turns FROM shared_works s JOIN conversation_turns v ON v.work_id=s.source_work_id
        UNION
        SELECT s.id,v.conversation_id,v.turns FROM shared_works s JOIN conversation_turns v ON v.publication_id=s.id
      ) matched GROUP BY id) w ON w.id=p.id
    LEFT JOIN LATERAL (SELECT COALESCE(sum(like_count),0)::integer AS likes FROM product_likes WHERE target_type='publication' AND target_id=p.id) l ON true
    LEFT JOIN (SELECT publication_id,count(*)::integer AS collections FROM product_collections
      WHERE publication_id IS NOT NULL GROUP BY publication_id) k ON k.publication_id=p.id
    LEFT JOIN publication_push_weights x ON x.publication_id=p.id AND (x.expires_at IS NULL OR x.expires_at>now())
    WHERE ${f.where} AND (p.visibility IN ('public','unlisted') OR p.moderation_status='taken_down') AND p.moderation_status=$${statusParam}
    ORDER BY p.id`, [...f.values, from, to]));
    }
    cardRows(input: DashboardFilters, from: Date, to: Date) {
        const f = filters(input);
        const start = f.values.length + 1, end = start + 1;
        return this.run<CardMetricRow>(statement(`WITH ${conversationTurns(start, end, true)},
            views AS (
                SELECT e.publication_id,count(*) AS n FROM product_usage_events e
                WHERE e.feature='work_view' AND e.result='success' AND ${dashboardTenant('e.tenant_id')}
                    AND e.created_at BETWEEN $${start} AND $${end}
                GROUP BY e.publication_id
            )
            SELECT p.id,p.name,p.kind,
            COALESCE(views.n,0)::integer AS views, COALESCE(uses.n,0)::integer AS uses
            FROM shared_works p JOIN accounts a ON a.id=p.account_id
            LEFT JOIN views ON views.publication_id=p.id
            -- Turns with this publication id, plus turns without one on the work's source when no sibling shares it.
            -- The two sets are disjoint (non-blank vs blank publication id), so their sums add.
            LEFT JOIN (SELECT publication_id,sum(turns) AS n FROM conversation_turns GROUP BY publication_id) by_publication
                ON by_publication.publication_id=p.id
            -- No sibling shares the source exactly when this work is the only one with it.
            LEFT JOIN (SELECT source_work_id,count(*) AS works FROM shared_works GROUP BY source_work_id) source_works
                ON source_works.source_work_id=p.source_work_id
            LEFT JOIN (SELECT work_id,sum(turns) AS n FROM conversation_turns WHERE NULLIF(publication_id,'') IS NULL GROUP BY work_id) by_source
                ON by_source.work_id=p.source_work_id AND source_works.works=1
            CROSS JOIN LATERAL (SELECT CASE WHEN by_publication.n IS NULL AND by_source.n IS NULL THEN NULL
                ELSE COALESCE(by_publication.n,0)+COALESCE(by_source.n,0) END AS n) uses
            WHERE ${f.where} AND p.kind='character' AND p.visibility IN ('public','unlisted') AND p.moderation_status='approved'
            ORDER BY p.id`, [...f.values, from, to]));
    }
    workSources(values: [
        ids: string[],
        scope: string | null
    ]) { return this.run<WorkSource>(statement(`SELECT publication_id,source,count(*)::integer AS count FROM product_usage_events WHERE tenant_id IS DISTINCT FROM '${demoTenant}' AND publication_id=ANY($1::text[]) AND ($2::text IS NULL OR tenant_id=$2) GROUP BY publication_id,source`, values)); }
    weightAuditsForWorks(values: [
        ids: string[]
    ]) { return this.query(async orm => rowsResult(await orm.select({ publication_id: tables.dashboardWeightAudits.publication_id, action: tables.dashboardWeightAudits.action, old_multiplier_bps: tables.dashboardWeightAudits.old_multiplier_bps, new_multiplier_bps: tables.dashboardWeightAudits.new_multiplier_bps, reason: tables.dashboardWeightAudits.reason, created_at: tables.dashboardWeightAudits.created_at, actor_id: tables.dashboardWeightAudits.actor_id }).from(tables.dashboardWeightAudits).where(sql`${tables.dashboardWeightAudits.publication_id}=ANY(${sql.param(values[0])}::text[])`).orderBy(desc(tables.dashboardWeightAudits.created_at)))); }
    workTrends(values: [
        ids: string[]
    ]) { return this.run<WorkTrend>(statement(`SELECT publication_id,date_trunc('day',created_at)::date::text AS day,count(*) FILTER (WHERE feature='conversation_turn')::integer AS conversation_turns,count(*) FILTER (WHERE feature='work_like')::integer AS likes,count(*) FILTER (WHERE feature='work_collection')::integer AS collections FROM product_usage_events WHERE tenant_id IS DISTINCT FROM '${demoTenant}' AND publication_id=ANY($1::text[]) AND created_at>now()-interval '7 days' GROUP BY publication_id,day ORDER BY day`, values)); }
    onlineAggregates(values: RangeArgs) {
        return this.query(async orm => rowsResult(await orm.select({ online_peak: sql<number>`COALESCE(max(${tables.dashboardOnlineSnapshots.logged_in_count}),0)::integer`.as("online_peak"), online_average: sql<string>`COALESCE(avg(${tables.dashboardOnlineSnapshots.logged_in_count}),0)::numeric`.as("online_average"), active_sessions: sql<string>`COALESCE(avg(${tables.dashboardOnlineSnapshots.active_sessions}),0)::numeric`.as("active_sessions") }).from(tables.dashboardOnlineSnapshots).where(sql`${realSnapshot} AND ((${sql.param(values[0])}::text IS NULL AND ${tables.dashboardOnlineSnapshots.tenant_id} IS NULL) OR ${tables.dashboardOnlineSnapshots.tenant_id}=${sql.param(values[0])}) AND ${tables.dashboardOnlineSnapshots.captured_at} BETWEEN ${sql.param(values[1])} AND ${sql.param(values[2])}`)));
    }
    userAggregates(values: RangeArgs) {
        return this.run<{
            new_users: number;
            dau: number;
            active_accounts: number;
        }>(statement(`SELECT (SELECT count(*) FROM accounts WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3)::integer AS new_users,
      (SELECT count(DISTINCT d.account_id) FROM account_activity_days d JOIN accounts aa ON aa.id=d.account_id WHERE ${dashboardTenant('aa.tenant_id')} AND d.day BETWEEN ($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date AND (($3::timestamptz - interval '1 microsecond') AT TIME ZONE 'Asia/Shanghai')::date)::integer AS dau,
      (SELECT count(*) FROM accounts WHERE ${dashboardTenant('tenant_id')} AND product_status='active')::integer AS active_accounts`, values));
    }
    usageAggregates(values: RangeArgs) {
        return this.query(async orm => rowsResult(await orm.select({ calls: sql<number>`count(*)::integer`.as("calls"), successes: sql<number>`count(*) FILTER (WHERE ${tables.productUsageEvents.result}='success')::integer`.as("successes") }).from(tables.productUsageEvents).where(sql`${tables.productUsageEvents.tenant_id} IS DISTINCT FROM ${demoTenant} AND (${sql.param(values[0])}::text IS NULL OR ${tables.productUsageEvents.tenant_id}=${sql.param(values[0])}) AND ${tables.productUsageEvents.created_at} BETWEEN ${sql.param(values[1])} AND ${sql.param(values[2])}`)));
    }
    durationAggregates(values: RangeArgs) {
        return this.query(async orm => rowsResult(await orm.select({ zero_one: sql<number>`count(*) FILTER (WHERE COALESCE(${alias(tables.accountActivity,"u").total_ms},0)<60000)::integer`.as("zero_one"), one_five: sql<number>`count(*) FILTER (WHERE ${alias(tables.accountActivity,"u").total_ms}>=60000 AND ${alias(tables.accountActivity,"u").total_ms}<300000)::integer`.as("one_five"), five_fifteen: sql<number>`count(*) FILTER (WHERE ${alias(tables.accountActivity,"u").total_ms}>=300000 AND ${alias(tables.accountActivity,"u").total_ms}<900000)::integer`.as("five_fifteen"), over_fifteen: sql<number>`count(*) FILTER (WHERE ${alias(tables.accountActivity,"u").total_ms}>=900000)::integer`.as("over_fifteen"), users: sql<number>`count(*)::integer`.as("users"), total_ms: sql<string>`COALESCE(avg(${alias(tables.accountActivity,"u").total_ms}),0)::numeric`.as("total_ms") }).from(alias(tables.accountActivity,"u")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.accountActivity,"u").account_id}`).where(sql`${alias(tables.accounts,"a").tenant_id} IS DISTINCT FROM ${demoTenant} AND (${sql.param(values[0])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[0])}) AND ${alias(tables.accountActivity,"u").last_active_at} BETWEEN ${sql.param(values[1])} AND ${sql.param(values[2])}`)));
    }
    topFeatures(values: RangeArgs) {
        return this.run<{
            feature: string;
            calls: number;
            users: number;
        }>(statement(`SELECT feature,count(*)::integer AS calls,count(DISTINCT account_id)::integer AS users FROM product_usage_events
      WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3 GROUP BY feature ORDER BY calls DESC LIMIT 5`, values));
    }
    funnelAccounts(values: RangeArgs) {
        return this.query(async orm => rowsResult(await orm.select({ registered: sql<number>`count(*) FILTER (WHERE ${tables.accounts.created_at} BETWEEN ${sql.param(values[1])} AND ${sql.param(values[2])})::integer`.as("registered"), active: sql<number>`count(*) FILTER (WHERE ${tables.accounts.product_status}='active')::integer`.as("active") }).from(tables.accounts).where(sql`${tables.accounts.tenant_id} IS DISTINCT FROM ${demoTenant} AND (${sql.param(values[0])}::text IS NULL OR ${tables.accounts.tenant_id}=${sql.param(values[0])})`)));
    }
    topErrors(values: RangeArgs, codes: string[]) {
        return this.run<{
            error_code: string;
            count: number;
        }>(statement(`SELECT error_code,count(*)::integer AS count FROM product_usage_events WHERE ${dashboardTenant('tenant_id')}
      AND result='failure' AND error_code=ANY($4::text[]) AND created_at BETWEEN $2 AND $3 GROUP BY error_code ORDER BY count DESC LIMIT 5`, [...values, codes]));
    }
    retention(values: RangeArgs) {
        return this.run<{
            registered: number;
            retained: number;
        }>(statement(`WITH cohort AS (SELECT a.id,date_trunc('day',a.created_at)::date AS day FROM accounts a WHERE ${dashboardTenant('a.tenant_id')} AND a.created_at BETWEEN $2 AND ($3::timestamptz - interval '1 day'))
      SELECT count(*)::integer AS registered,count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=cohort.id AND d.day=cohort.day+1))::integer AS retained FROM cohort`, values));
    }
    startedConversations(values: RangeArgs) { return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`count(DISTINCT ${tables.productUsageEvents.account_id})::integer`.as("n") }).from(tables.productUsageEvents).where(sql`${tables.productUsageEvents.feature}='conversation_turn' AND ${tables.productUsageEvents.tenant_id} IS DISTINCT FROM ${demoTenant} AND (${sql.param(values[0])}::text IS NULL OR ${tables.productUsageEvents.tenant_id}=${sql.param(values[0])}) AND ${tables.productUsageEvents.created_at} BETWEEN ${sql.param(values[1])} AND ${sql.param(values[2])}`))); }
    finishedConversations(values: RangeArgs) { return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`count(DISTINCT ${tables.productUsageEvents.account_id})::integer`.as("n") }).from(tables.productUsageEvents).where(sql`${tables.productUsageEvents.feature}='conversation_turn' AND ${tables.productUsageEvents.result}='success' AND ${tables.productUsageEvents.tenant_id} IS DISTINCT FROM ${demoTenant} AND (${sql.param(values[0])}::text IS NULL OR ${tables.productUsageEvents.tenant_id}=${sql.param(values[0])}) AND ${tables.productUsageEvents.created_at} BETWEEN ${sql.param(values[1])} AND ${sql.param(values[2])}`))); }
    taskStatuses(values: RangeArgs) {
        return this.run<{
            status: string;
            count: number;
        }>(statement(`SELECT j.status,count(*)::integer AS count FROM generation_jobs j JOIN accounts a ON a.id=j.account_id
      WHERE ${dashboardTenant('a.tenant_id')} AND (j.status IN ('pending','running')
        OR (j.status IN ('completed','failed','cancelled') AND j.updated_at BETWEEN $2 AND $3))
      GROUP BY j.status`, values));
    }
    latencies(values: RangeArgs) {
        return this.run<{
            feature: string;
            average_ms: number;
            p95_ms: number;
        }>(statement(`SELECT feature,round(avg(duration_ms))::integer AS average_ms,round(percentile_cont(.95) within group(order by duration_ms))::integer AS p95_ms
      FROM product_usage_events WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3 GROUP BY feature ORDER BY p95_ms DESC LIMIT 20`, values));
    }
    async failureDetails(values: RangeArgs, code: string, feature: string | null, limit: number, offset: number) {
        const predicate = `${dashboardTenant('tenant_id')} AND result='failure' AND error_code=$4 AND created_at BETWEEN $2 AND $3 AND ($5::text IS NULL OR feature=$5)`;
        const args = [...values, code, feature];
        const result = await this.run<{items: Record<string, unknown>[]; total: number}>(statement(`SELECT
          (SELECT count(*)::integer FROM product_usage_events WHERE ${predicate}) AS total,
          COALESCE((SELECT jsonb_agg(detail ORDER BY detail.created_at DESC, detail.id DESC) FROM
            (SELECT id,created_at,tenant_id,account_id,feature,source,error_code,duration_ms,publication_id
             FROM product_usage_events WHERE ${predicate} ORDER BY created_at DESC,id DESC LIMIT $6 OFFSET $7) detail),'[]'::jsonb) AS items`, [...args, limit, offset]));
        return result.rows[0];
    }
    errors(values: RangeArgs, codes: string[]) { return this.run<{
        error_code: string;
        count: number;
    }>(statement(`SELECT error_code,count(*)::integer AS count FROM product_usage_events WHERE ${dashboardTenant('tenant_id')} AND result='failure' AND error_code=ANY($4::text[]) AND created_at BETWEEN $2 AND $3 GROUP BY error_code ORDER BY count DESC LIMIT 20`, [...values, codes])); }
    featureStats(values: RangeArgs) {
        return this.run<FeatureStat>(statement(`SELECT feature,count(*)::integer AS calls,count(DISTINCT account_id)::integer AS users,
      count(*) FILTER (WHERE result='success')::integer AS successes,count(*) FILTER (WHERE result='failure')::integer AS failures,
      count(*) FILTER (WHERE result='cancelled')::integer AS cancelled,round(avg(duration_ms))::integer AS average_ms
      FROM product_usage_events WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3 GROUP BY feature`, values));
    }
    featureTrends(values: RangeArgs, bucket: 'hour' | 'day' | 'week') {
        return this.run<{
            bucket: Date;
            feature: string;
            calls: number;
        }>(statement(`SELECT date_trunc('${bucket}',created_at) AS bucket,feature,count(*)::integer AS calls FROM product_usage_events
      WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3 GROUP BY bucket,feature ORDER BY bucket`, values));
    }
    featureHeat(values: RangeArgs) {
        return this.run<{
            hour: number;
            feature: string;
            calls: number;
        }>(statement(`SELECT extract(hour from created_at)::integer AS hour,feature,count(*)::integer AS calls FROM product_usage_events
      WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3 GROUP BY hour,feature ORDER BY hour`, values));
    }
    featureErrors(values: RangeArgs, codes: string[]) { return this.run<{
        feature: string;
        error_code: string;
        count: number;
    }>(statement(`SELECT feature,error_code,count(*)::integer AS count FROM product_usage_events WHERE ${dashboardTenant('tenant_id')} AND result='failure' AND error_code=ANY($4::text[]) AND created_at BETWEEN $2 AND $3 GROUP BY feature,error_code ORDER BY count DESC`, [...values, codes])); }
    activitySeries(values: RangeArgs, metric: 'dau' | 'wau' | 'mau', days: number) {
        return this.run<ActivityMetric>(statement(`
      WITH dates AS (SELECT generate_series(($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date,
        ($3::timestamptz AT TIME ZONE 'Asia/Shanghai')::date, interval '1 day')::date AS day)
      SELECT dates.day::text, count(DISTINCT a.id)::integer AS ${metric}
      FROM dates LEFT JOIN account_activity_days d ON d.day BETWEEN dates.day-${days} AND dates.day AND d.active_ms>0
      LEFT JOIN accounts a ON a.id=d.account_id AND ${dashboardTenant('a.tenant_id')}
      GROUP BY dates.day ORDER BY dates.day`, values));
    }
    registrationSources(values: RangeArgs) { return this.run<{
        source: string;
        count: number;
    }>(statement(`SELECT CASE WHEN m.created_by_admin THEN 'admin' ELSE COALESCE(a.registration_source,'unknown') END AS source,count(*)::integer AS count FROM accounts a LEFT JOIN account_management m ON m.account_id=a.id WHERE ${dashboardTenant('tenant_id')} AND created_at BETWEEN $2 AND $3 GROUP BY source ORDER BY count DESC`, values)); }
    cohorts(values: RangeArgs) {
        return this.run<Cohort>(statement(`WITH cohorts AS (SELECT a.id,(a.created_at AT TIME ZONE 'Asia/Shanghai')::date AS cohort FROM accounts a WHERE ${dashboardTenant('a.tenant_id')} AND a.created_at BETWEEN $2 AND $3)
      SELECT c.cohort::text,count(*)::integer AS registered,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=c.id AND d.day=c.cohort+1))::integer AS d1,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=c.id AND d.day BETWEEN c.cohort+3 AND c.cohort+3))::integer AS d3,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=c.id AND d.day=c.cohort+7))::integer AS d7,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=c.id AND d.day=c.cohort+14))::integer AS d14,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM account_activity_days d WHERE d.account_id=c.id AND d.day=c.cohort+30))::integer AS d30
      FROM cohorts c GROUP BY c.cohort ORDER BY c.cohort`, values));
    }
    segments(values: [
        scope: string | null
    ]) {
        return this.run<{
            segment: string;
            count: number;
        }>(statement(`SELECT CASE
        WHEN COALESCE(u.total_ms,0)=0 THEN '未活跃'
        WHEN u.total_ms<300000 THEN '尝鲜用户'
        WHEN u.total_ms<1800000 THEN '轻度活跃'
        WHEN u.total_ms<3600000 THEN '稳定活跃'
        WHEN u.total_ms<7200000 THEN '高频活跃'
        WHEN u.total_ms<18000000 THEN '重度活跃'
        ELSE '核心用户' END AS segment,count(*)::integer AS count
      FROM accounts a LEFT JOIN account_activity u ON u.account_id=a.id WHERE ${dashboardTenant('a.tenant_id')}
      GROUP BY segment ORDER BY segment`, values));
    }
    recentWeightAudits(values: [
        scope: string | null,
        limit?: number
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ publication_id: tables.dashboardWeightAudits.publication_id, action: tables.dashboardWeightAudits.action, old_multiplier_bps: tables.dashboardWeightAudits.old_multiplier_bps, new_multiplier_bps: tables.dashboardWeightAudits.new_multiplier_bps, reason: tables.dashboardWeightAudits.reason, created_at: tables.dashboardWeightAudits.created_at, actor_id: tables.dashboardWeightAudits.actor_id }).from(tables.dashboardWeightAudits).where(sql`${tables.dashboardWeightAudits.tenant_id} IS DISTINCT FROM ${demoTenant} AND (${sql.param(values[0])}::text IS NULL OR ${tables.dashboardWeightAudits.tenant_id}=${sql.param(values[0])})`).orderBy(desc(tables.dashboardWeightAudits.created_at)).limit(values[1] ?? 100)));
    }
    lockPublication(values: [
        id: string,
        tenant: string | null
    ]) {
        return this.run<{
            id: string;
            account_id: string;
            tenant_id: string;
        }>(statement(`SELECT p.id,p.account_id,a.tenant_id FROM shared_works p JOIN accounts a ON a.id=p.account_id
      WHERE p.id=$1 AND ($2::text IS NULL OR a.tenant_id=$2) FOR UPDATE OF p`, values));
    }
    recentBoost(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.dashboardWeightAudits).where(sql`${tables.dashboardWeightAudits.publication_id}=${sql.param(values[0])} AND ${tables.dashboardWeightAudits.action}='boost' AND ${tables.dashboardWeightAudits.created_at}>now()-interval '24 hours'`).limit(1))); }
    lockWeight(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ multiplier_bps: sql<number>`CASE WHEN ${tables.publicationPushWeights.expires_at} IS NULL OR ${tables.publicationPushWeights.expires_at}>now() THEN ${tables.publicationPushWeights.multiplier_bps} ELSE 10000 END`.as("multiplier_bps") }).from(tables.publicationPushWeights).where(sql`${tables.publicationPushWeights.publication_id}=${sql.param(values[0])}`).for("update"))); }
    saveWeight(values: [
        id: string,
        tenant: string,
        multiplier: number,
        expiresAt: Date | null,
        reason: string,
        actor: string
    ]) {
        return this.query(async orm => orm.insert(tables.publicationPushWeights).values({ publication_id: values[0], tenant_id: values[1], multiplier_bps: sql<number>`${sql.param(values[2])}`, expires_at: sql`${sql.param(values[3])}`, reason: values[4], updated_by: values[5] }).onConflictDoUpdate({ target: [tables.publicationPushWeights.publication_id], set: { multiplier_bps: sql<number>`${sql.param(values[2])}`, expires_at: sql`${sql.param(values[3])}`, reason: values[4], updated_by: values[5], updated_at: sql`now()` } }).execute());
    }
    auditWeight(values: [
        id: string,
        actor: string,
        tenant: string,
        publication: string,
        action: string,
        old: number,
        multiplier: number,
        reason: string
    ]) {
        return this.query(async orm => orm.insert(tables.dashboardWeightAudits).values({ id: values[0], actor_id: values[1], tenant_id: values[2], publication_id: values[3], action: values[4], old_multiplier_bps: sql<number>`${sql.param(values[5])}`, new_multiplier_bps: sql<number>`${sql.param(values[6])}`, reason: values[7] }).execute());
    }
}
