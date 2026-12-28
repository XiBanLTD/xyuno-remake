import { supplierCost, purchaseRate } from './supplier-cost.js';
import { orderedSql } from '../list-sort.js';
import type { ListSort } from '../../business/ports/list-sort.js';
// Bind unvalidated legacy inputs and pre-serialized JSON without a column encoder.
// Keep undefined as PostgreSQL NULL; typed values below are validated primitives only.
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as M from '../../business/ports/product-operations-admin.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient, QueryResult } from 'pg';
import { pgResult } from '../pg-results.js';
import { ticketMessageExists, ticketMessagePage } from './ticket-message-page.js';
import { publicationHeatSql } from './product-featured.js';
const resources = { reviews: ['product_reviews', 'account_id'], creators: ['product_creators', 'account_id'], reports: ['product_reports', 'target_account_id'], tickets: ['product_tickets', 'account_id'], withdrawals: ['product_withdrawals', 'account_id'], participations: ['product_participations', 'account_id'], earnings: ['product_earnings', 'account_id'] } as const;
const readyEarning=sql`x.status='pending' AND x.available_at<=now() AND EXISTS (
    SELECT FROM product_orders ord WHERE ord.id=x.order_id AND ord.status='paid')`;
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(piece => /^\$\d+$/.test(piece) ? sql `${sql.param(values[Number(piece.slice(1)) - 1])}` : sql.raw(piece)), sql.raw('')); }
// The purchase account in procurement_calls was fixed at submission; a route can change later.
const executionChannel = sql`CASE WHEN e.model='qwen3.7-plus' THEN 'lingxin' ELSE COALESCE(pa.vendor,'unknown') END`;
const executionPurchase = sql`LEFT JOIN procurement_calls pc ON pc.user_account=a.id AND pc.request_id=e.request_id
        LEFT JOIN procurement_accounts pa ON pa.id=pc.account_id`;
import { tokenEvidence } from './token-evidence.js';
import { PgStatisticsRepository } from './data-statistics.js';
const cdkStatus = sql`CASE WHEN NOT c.enabled THEN 'revoked'
    WHEN c.expires_at <= now() THEN 'expired' WHEN c.uses >= c.max_uses THEN 'exhausted' ELSE 'active' END`;
const cdkColumns = sql`c.id, c.tenant_id, c.amount, c.max_uses, c.uses, c.expires_at, c.enabled,
    to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
    c.created_by, c.batch_id, ${cdkStatus} AS status, c.revoked_at, c.revoked_by`;
function cdkTenant(tenant: string | null) {
    return tenant === null ? sql`TRUE` : sql`c.tenant_id=${tenant}`;
}
export class PgAdminOperationsRepository implements M.AdminOperationsRepository {
    readonly statistics: PgStatisticsRepository;
    constructor(private readonly client: PoolClient, private readonly billingSchema: () => string) { this.statistics=new PgStatisticsRepository(client,billingSchema); }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.client, run); }
    private async run<T extends Record<string, unknown>>(query: SQL): Promise<QueryResult<T>> { return pgResult(await drizzle({ client: this.client }).execute<T>(query)) as QueryResult<T>; }
    async securityAuditLinks(requestIds: string[]): Promise<M.SecurityAuditLink[]> {
        // A procurement call fixes the supplier account at submission. Do not use
        // the current route configuration or response IDs to guess historical ownership.
        const { rows } = await this.client.query<M.SecurityAuditLink>(`
          WITH candidates AS (
            SELECT DISTINCT p.supplier_request_id bailian_request_id,p.account_id,a.tenant_id,
              context.conversation_id,CASE WHEN conv.kind='character' THEN conv.work_id END card_id,
              jsonb_build_object('source','provider_executions.supplier_request_id',
                'request_id',p.request_id,'job_id',context.job_id,'step_name',context.step_name,
                'supplier_response_id',p.supplier_response_id,'procurement_account_id',pa.id) evidence
            FROM provider_executions p
            JOIN accounts a ON a.id=p.account_id
            JOIN procurement_calls pc ON pc.user_account=p.account_id AND pc.request_id=p.request_id
            JOIN procurement_accounts pa ON pa.id=pc.account_id AND pa.vendor='qwen'
            LEFT JOIN LATERAL (
              SELECT j.id job_id,j.conversation_id,s.name step_name
              FROM generation_steps s JOIN generation_jobs j ON j.id=s.job_id
              WHERE s.request_id=p.request_id AND j.account_id=p.account_id
              UNION
              SELECT j.id,j.conversation_id,NULL::text FROM generation_jobs j
              WHERE j.request_id=p.request_id AND j.account_id=p.account_id
                AND NOT EXISTS (SELECT FROM generation_steps s WHERE s.job_id=j.id AND s.request_id=p.request_id)
            ) context ON true
            LEFT JOIN conversations conv ON conv.id=context.conversation_id AND conv.account_id=p.account_id
            WHERE p.supplier_request_id=ANY($1::text[])
          ), unambiguous AS (
            SELECT bailian_request_id FROM candidates GROUP BY bailian_request_id HAVING count(*)=1
          )
          SELECT c.* FROM candidates c JOIN unambiguous USING(bailian_request_id)
          ORDER BY c.bailian_request_id`, [requestIds]);
        return rows;
    }
    async supportEvents(tenant:string|null,after:number|null) {
        const scope=sql`e.kind IN ('support_ticket_changed','support_reply') AND (${tenant}::text IS NULL OR a.tenant_id=${tenant})`;
        // The newest visible seq is read only when it is returned (the first read and a reset), not on every poll.
        const newest=async()=>Number((await this.run<{cursor:string}>(sql`SELECT COALESCE(MAX(e.seq),0)::text cursor FROM product_events e JOIN accounts a ON a.id=e.account_id WHERE ${scope}`)).rows[0].cursor);
        if(after===null) return {items:[],cursor:await newest(),reset:false};
        const rows=(await this.run<{seq:string;ticket_id:string}>(sql`SELECT e.seq::text seq,e.resource_id ticket_id FROM product_events e JOIN accounts a ON a.id=e.account_id WHERE ${scope} AND e.seq>${after} ORDER BY e.seq LIMIT 1001`)).rows;
        // With no visible event after the cursor, the cursor is ahead of the newest visible seq (a reset) unless it is that seq; 0 is valid before any event.
        const ahead=rows.length===0 && after>0 && (await this.run(sql`SELECT 1 FROM product_events e JOIN accounts a ON a.id=e.account_id WHERE ${scope} AND e.seq=${after}`)).rows.length===0;
        if(ahead || rows.length>1000) return {items:[],cursor:await newest(),reset:true};
        const items=rows.slice(0,100).map(row=>({...row,seq:Number(row.seq)}));
        return {items,cursor:items.at(-1)?.seq??after,reset:false};
    }
    async lockGeneration(id:string,tenant:string|null) {
        return (await this.client.query<{id:string;account_id:string;status:string;product_status:string;has_output:boolean}>(
          `SELECT r.id,r.account_id,r.status,a.product_status,
              (COALESCE(trim(r.generated_text),'')<>'' OR cardinality(r.generated_images)>0 OR cardinality(r.generated_audio)>0) has_output
           FROM generation_reviews r JOIN accounts a ON a.id=r.account_id
           WHERE r.id=$1 AND ($2::text IS NULL OR a.tenant_id=$2) FOR UPDATE OF r`,[id,tenant])).rows[0];
    }
    async decideGeneration(id:string,status:string,reason:string,actor:string) {
        return (await this.client.query<M.AdminId>(`UPDATE generation_reviews SET status=$2,reason=$3,reviewed_by=$4,decided_at=now()
          WHERE id=$1 RETURNING id,account_id,source_id,source_version::float8 AS source_version,status,reason,reviewed_by,decided_at`,
          [id,status,reason,actor])).rows[0];
    }
    async creatorAttempt(id: string) {
        const {rows} = await this.client.query<{attempt_id:string}>(
            "SELECT attempt_id FROM case_archive_outbox WHERE domain='creator' AND case_id=$1 ORDER BY version DESC LIMIT 1",[id]);
        return rows[0]?.attempt_id ?? id; // imported first generation
    }
    auditDetailed(values: [
        id: string,
        actor: string,
        tenant: string | null,
        action: string,
        resource: string | null,
        details: string
    ]) { return this.query(async orm => orm.insert(tables.productOperations).values({ id: values[0], actor_id: values[1], tenant_id: sql`${sql.param(values[2])}`, action: values[3], resource_id: sql`${sql.param(values[4])}`, details: sql`${sql.param(values[5])}` }).execute()); }
    lockOperator(values: [
        key: string
    ]) { return this.run<Record<string, unknown>>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    replay(values: [
        actor: string,
        request: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productAdminRequests).where(sql`${tables.productAdminRequests.actor_id}=${sql.param(values[0])} AND ${tables.productAdminRequests.request_id}=${sql.param(values[1])}`))); }
    audit(values: [
        id: string,
        actor: string,
        tenant: string,
        action: string,
        resource: unknown
    ]) { return this.query(async orm => orm.insert(tables.productOperations).values({ id: values[0], actor_id: values[1], tenant_id: values[2], action: values[3], resource_id: sql`${sql.param(values[4])}` }).execute()); }
    saveReplay(values: [
        actor: string,
        request: string,
        hash: string,
        result: string
    ]) { return this.query(async orm => orm.insert(tables.productAdminRequests).values({ actor_id: values[0], request_id: values[1], fingerprint: values[2], result: sql`${sql.param(values[3])}` }).execute()); }
    owned<R extends M.AdminResource>(values: [
        resource: string,
        tenant: string | null
    ], resourceKind: R, lock = true) {
        const [table, owner] = resources[resourceKind];
        const accountColumn = owner;
        return this.run<M.AdminOwned<R>>(statement(`SELECT x.*,a.tenant_id,a.upstream_user_id${resourceKind === 'reviews' ? ',octet_length(x.snapshot::text)::text AS structured_bytes' : ''} FROM ${table} x JOIN accounts a ON a.id=x.${accountColumn}
      WHERE x.id=$1 AND ($2::text IS NULL OR a.tenant_id=$2)${lock ? ' FOR UPDATE OF x' : ''}`, values));
    }
    async contentAssets(records: {id:string;account_id:string}[]) {
        const result=await this.run<M.AdminAsset & {resource_id:string;bytes:number}>(sql`
            SELECT r.resource_id,a.id,a.bytes,a.object_key,a.width,a.height FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb) AS target(id text,account_id text)
            JOIN asset_references r ON r.resource_id=target.id AND r.account_id=target.account_id AND r.kind='publication'
            JOIN assets a ON a.id=r.asset_id AND a.status='ready'`);
        return result.rows;
    }
    reviewAssets(values: [
        ids: string[],
        account: string,
        id: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select(getTableColumns(alias(tables.assets,"a"))).from(alias(tables.assets,"a")).innerJoin(alias(tables.assetReferences,"r"), sql`${alias(tables.assetReferences,"r").asset_id}=${alias(tables.assets,"a").id}`).where(sql`${alias(tables.assets,"a").id}=ANY(${sql.param(values[0])}::text[]) AND ${alias(tables.assets,"a").status}='ready'
           AND ${alias(tables.assetReferences,"r").account_id}=${sql.param(values[1])} AND ${alias(tables.assetReferences,"r").kind}='publication' AND ${alias(tables.assetReferences,"r").resource_id}=${sql.param(values[2])}`)));
    }
    publications(values: [
        tenant: string | null,
        id: string,
        cursor: string,
        status: string,
        search: string,
        limit: number
    ], order?:ListSort,ageRating='') {
        const key = order?.field === 'structured_bytes' ? sql`(octet_length(p.name)::bigint + octet_length(p.content::text))` : order?.field === 'account_name' ? sql`a.display->>'name'` : sql`p.${sql.identifier(order?.field ?? 'id')}`;
        const sort = order && orderedSql(order,key,sql`p.id`);
        return this.run<M.AdminPublication>(sql`SELECT p.*, ${sort ? sql`${sort.value} AS sort_value,` : sql.empty()} ${statement(` (octet_length(p.name)::bigint + octet_length(p.content::text))::text AS structured_bytes,a.display->>'name' AS account_name,
        (SELECT min(r.id) FROM product_reviews r WHERE r.publication_id=p.id AND r.account_id=p.account_id
          AND r.status='approved' AND r.decided_at=p.published_at AND r.snapshot->>'name'=p.name
          AND r.snapshot->>'kind'=p.kind AND r.snapshot->'content'=p.content HAVING count(*)=1) AS published_review_id,
        (SELECT o.details->>'reason' FROM product_operations o WHERE o.resource_id=p.id
          AND o.action='POST /publications/'||p.id||'/takedown' ORDER BY o.created_at DESC,o.id DESC LIMIT 1) AS reason
        FROM shared_works p JOIN accounts a ON a.id=p.account_id
        WHERE ($1::text IS NULL OR a.tenant_id=$1)
          AND (($2<>'' AND p.id=$2) OR ($2='' AND ($3='' OR p.id>$3)
            AND (('published'=ANY(string_to_array($4,',')) AND p.visibility IN ('public','unlisted') AND p.moderation_status='approved')
              OR ('withdrawn'=ANY(string_to_array($4,',')) AND p.moderation_status='taken_down'))
            AND ($5='' OR strpos(lower(concat_ws(' ',p.name,a.display->>'name',p.id,p.source_work_id,p.account_id)),lower($5))>0)))
        `, values.slice(0,5))} AND (${ageRating}='' OR p.age_rating=ANY(string_to_array(${ageRating},','))) AND ${sort?.seek ?? sql`true`} ORDER BY ${sort ? sql.join(sort.keys,sql`, `) : sql`p.id`} LIMIT ${values[5]}`);
    }
    billingRoutes(tenant: string | null) {
        return this.run<{model: string; channel: string; enabled: boolean}>(sql`
            SELECT r.id AS model, COALESCE(pa.vendor,'unknown') AS channel, r.enabled AND p.enabled AS enabled
            FROM model_routes r JOIN model_providers p ON p.id=r.provider_id
            LEFT JOIN procurement_connections pc ON pc.provider_id=p.id
            LEFT JOIN procurement_accounts pa ON pa.id=pc.account_id
            WHERE (${tenant}::text IS NULL OR ${tenant}=ANY(r.allowed_tenants))
            UNION ALL SELECT 'qwen3.7-plus','lingxin',true
            ORDER BY model`);
    }
    modelUsage(filter: Parameters<M.AdminOperationsRepository['modelUsage']>[0]) {
        const schema = sql.identifier(this.billingSchema());
        const predicates: SQL[] = [sql`r.kind='reserve'`];
        if (filter.pricingRef) predicates.push(sql`e.price->>'pricing_ref'=${filter.pricingRef}`);
        if (filter.priceRevision) predicates.push(sql`e.price->>'revision'=${filter.priceRevision}`);
        if (filter.tenant) predicates.push(sql`r.tenant_id=${filter.tenant}`);
        if (filter.user) predicates.push(sql`e.user_id=${filter.user}`);
        if (filter.userName) predicates.push(sql`strpos(lower(a.display->>'name'), lower(${filter.userName})) > 0`);
        if (filter.model) predicates.push(sql`e.model=${filter.model}`);
        if (filter.request) predicates.push(sql`e.request_id=${filter.request}`);
        if (filter.channel) predicates.push(sql`${executionChannel}=ANY(string_to_array(${filter.channel},','))`);
        if (filter.status) predicates.push(sql`e.status=ANY(string_to_array(${filter.status},','))`);
        if (filter.dateFrom) predicates.push(sql`e.created_at >= (${filter.dateFrom}::date::timestamp AT TIME ZONE 'Asia/Shanghai')`);
        if (filter.dateTo) predicates.push(sql`e.created_at < ((${filter.dateTo}::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')`);
        if (!filter.order && filter.cursor) predicates.push(sql`r.id<${filter.cursor}::bigint`);
        if (filter.entry) predicates.push(sql`r.id=${filter.entry}::bigint`);
        // Reserve and finish use unique owner-scoped operation IDs. Released is the
        // unused portion returned to available balance, including capped settlements.
        const detail = filter.entry ? sql`, a.id AS account_id, e.price, e.reason, e.parent_request_id,
            ${supplierCost}::text AS supplier_cost,pa.unit AS currency,
            (SELECT jsonb_agg(jsonb_build_object('id',l.id::text,'kind',l.kind,'amount',l.amount::text,
                'held_change',l.held_change::text,'created_at',l.created_at) ORDER BY l.id)
             FROM ${schema}.entries l WHERE l.tenant_id=e.tenant_id AND l.user_id=e.user_id
               AND l.operation_id IN (r.operation_id,'finish:'||e.request_id)) AS ledger` : sql``;
        const source = sql`SELECT r.id::text AS id,e.request_id,e.tenant_id,e.user_id,
            COALESCE(NULLIF(btrim(a.display->>'name'),''),e.user_id) AS user_name,e.model,e.model_version,e.status,
            e.purpose,e.created_at,e.reserved,e.charged,e.input_characters,e.output_characters,
            ${executionChannel} AS channel,e.price->>'mode' AS mode,
            CASE WHEN NOT integrity.conflict THEN obs.display_usage END AS usage,integrity.conflict AS usage_conflict,p.error_code,
            CASE WHEN e.status IN ('released','settled') THEN e.reserved-e.charged ELSE 0 END AS released
            ${detail} FROM ${schema}.entries r JOIN ${schema}.executions e
              ON e.tenant_id=r.tenant_id AND e.user_id=r.user_id AND e.request_id=r.metadata->>'request_id'
            LEFT JOIN accounts a ON a.tenant_id=e.tenant_id AND a.upstream_user_id=e.user_id
            LEFT JOIN provider_executions p ON p.account_id=a.id AND p.request_id=e.request_id
            LEFT JOIN gateway_token_observations g ON g.account_id=a.id AND g.request_id=e.request_id
            ${tokenEvidence(true)}
            ${executionPurchase}
            ${purchaseRate}
            WHERE ${sql.join(predicates, sql` AND `)}`;
        if (filter.order) return this.sortedExecutions(source, filter.order, filter.limit);
        return this.run<M.AdminId>(sql`${source} ORDER BY r.id DESC LIMIT ${filter.limit}`);
    }
    private sortedExecutions(source: SQL, order: ListSort, limit: number) {
        const key = order.field === 'prompt_tokens' || order.field === 'completion_tokens'
            ? sql`(u.usage->>${order.field}::text)::numeric` : sql`u.${sql.identifier(order.field)}`;
        const parts = orderedSql(order,key,sql`u.id`);
        return this.run<M.AdminId>(sql`SELECT u.*, ${parts.value} AS sort_value FROM (${source}) u
            WHERE ${parts.seek} ORDER BY ${sql.join(parts.keys,sql`, `)} LIMIT ${limit}`);
    }
    async legacyGrantReceipt(actor:string,operation:string,auditId:string) {
        const {rows}=await this.run<{resource_id:string;tenant_id:string;result:M.AdminResult}>(sql`SELECT o.resource_id,o.tenant_id,r.result
            FROM product_admin_requests r JOIN product_operations o ON o.id=${auditId} AND o.actor_id=r.actor_id AND o.action='account_credit_grant'
            WHERE r.actor_id=${actor} AND r.request_id=${operation}`);
        return rows[0];
    }
    async grantReceipt(auditId:string) {
        const {rows}=await this.run<{resource_id:string;tenant_id:string;details:M.AdminResult}>(sql`SELECT resource_id,tenant_id,details FROM product_operations
            WHERE id=${auditId} AND action='account_credit_grant'`);
        return rows[0];
    }
    billingAccount([id,tenant]:[string,string|null],lock=false) {
        return this.query(async orm=>{
            const query=orm.select({id:tables.accounts.id,tenant_id:tables.accounts.tenant_id,upstream_user_id:tables.accounts.upstream_user_id,
                product_status:tables.accounts.product_status,display:tables.accounts.display}).from(tables.accounts)
                .where(sql`${tables.accounts.id}=${id} AND (${tenant}::text IS NULL OR ${tables.accounts.tenant_id}=${tenant})`);
            return rowsResult(await (lock?query.for('share'):query));
        });
    }
    executions(values: [
        tenant: string,
        user: string,
        cursor: string,
        limit: number
    ],order?: ListSort,status='',channel='') {
        const schema=sql.identifier(this.billingSchema());
        const [tenant,user,cursor,limit]=values;
        const source = sql`SELECT e.request_id AS id,e.request_id,e.model,e.purpose,e.parent_request_id,e.status,
            e.reserved,e.charged,e.input_characters,e.output_characters,CASE WHEN NOT integrity.conflict THEN obs.display_usage END AS usage,integrity.conflict AS usage_conflict,e.cost_microcredits,e.capped,e.reason,e.created_at,e.updated_at,
            ${executionChannel} AS channel,e.price->>'mode' AS mode,r.id::text AS usage_id
            FROM ${schema}.executions e
            LEFT JOIN accounts a ON a.tenant_id=e.tenant_id AND a.upstream_user_id=e.user_id
            LEFT JOIN provider_executions p ON p.account_id=a.id AND p.request_id=e.request_id
            LEFT JOIN gateway_token_observations g ON g.account_id=a.id AND g.request_id=e.request_id
            ${tokenEvidence(true)}
            ${executionPurchase}
            LEFT JOIN ${schema}.entries r ON r.tenant_id=e.tenant_id AND r.user_id=e.user_id
                AND r.kind='reserve' AND r.operation_id='reserve:'||e.request_id
            WHERE e.tenant_id=${tenant} AND e.user_id=${user} AND (${status}='' OR e.status=ANY(string_to_array(${status},',')))
                AND (${channel}='' OR ${executionChannel}=ANY(string_to_array(${channel},','))) `;
        if (order) return this.sortedExecutions(source,order,limit);
        return this.run<M.AdminId>(sql`${source} AND e.request_id>${cursor} ORDER BY e.request_id LIMIT ${limit}`);
    }
    tickets(values: [
        tenant: string | null,
        limit: number,
        read: boolean | null,
        created: string | null,
        id: string | null,
        status: string,
        asOf: string | null
    ], order?:ListSort,readStatus='') {
        // Q12: the default order groups unread tickets first. Opening a ticket changes its read state while a cursor is held,
        // so the group is evaluated as of the time the first page was read (microseconds since the epoch, kept in the cursor):
        // a ticket read after that moment still sorts in the unread group for the whole walk.
        const asOf = sql`COALESCE('epoch'::timestamptz+${sql.param(values[6])}::bigint*interval '1 microsecond',statement_timestamp())`;
        const read = sql`(x.operator_read_at IS NOT NULL AND x.operator_read_at<=${asOf})`;
        const key = order?.field==='name' ? sql`x.subject` : order?.field==='account_name' ? sql`a.display->>'name'`
            : order?.field==='is_read' ? sql`(x.operator_read_at IS NOT NULL)` : sql`x.${sql.identifier(order?.field ?? 'id')}`;
        const sort = order && orderedSql(order,key,sql`x.id`);
        return this.query(async orm => rowsResult(await orm.select({ ...(sort && {sort_value:sort.value.as('sort_value')}), ...getTableColumns(alias(tables.productTickets,"x")), review_attempt_id:sql<string|null>`x.review_attempt_id`, account_name: sql<string | null>`${alias(tables.accounts,"a").display}->>'name'`.as("account_name"), tenant_id: alias(tables.accounts,"a").tenant_id, is_read: sql<boolean>`(${alias(tables.productTickets,"x").operator_read_at} IS NOT NULL)`.as("is_read"), cursor_read: sql<boolean>`${read}`.as("cursor_read"), cursor_as_of: sql<string>`(extract(epoch from ${asOf})::numeric*1000000)::bigint::text`.as("cursor_as_of"), cursor_created_at: sql<string>`to_char(${alias(tables.productTickets,"x").created_at} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as("cursor_created_at") }).from(alias(tables.productTickets,"x")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.productTickets,"x").account_id}`).where(sql`(${sql.param(values[0])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[0])})
          AND (${readStatus}='' OR ${read}::text=ANY(string_to_array(${readStatus},',')))
          AND (${values[5]}='' OR ${alias(tables.productTickets,"x").status}=ANY(string_to_array(${values[5]},',')))
          AND ${sort?.seek ?? sql`true`} AND (${sql.param(values[2])}::boolean IS NULL OR (${read},${alias(tables.productTickets,"x").created_at},${alias(tables.productTickets,"x").id})>(${sql.param(values[2])}::boolean,${sql.param(values[3])}::timestamptz,${sql.param(values[4])}::text))`).orderBy(...(sort?.keys ?? [read, sql`${alias(tables.productTickets,"x").created_at}`, sql`${alias(tables.productTickets,"x").id}`])).limit(values[1])));
    }
    ticketAsset(values: [
        id: string,
        ticket: string
    ]) {
        return this.run<M.AdminAsset>(statement(`SELECT a.* FROM assets a WHERE a.id=$1 AND a.status='ready' AND EXISTS(
        SELECT 1 FROM product_ticket_messages m JOIN asset_references r ON r.resource_id=m.id AND r.kind='support'
        WHERE m.ticket_id=$2 AND r.asset_id=a.id AND m.attachments ? a.id)`, values));
    }
    async pendingOperations(tenant:string|null){
        const scope=sql`(${tenant}::text IS NULL OR a.tenant_id=${tenant})`;
        const count=(table:SQL,condition:SQL)=>sql`(SELECT count(*)::int FROM ${table} x
            JOIN accounts a ON a.id=x.account_id WHERE ${scope} AND ${condition})`;
        const result=await this.run<{tickets:number;earnings:number;withdrawals:number;participations:number}>(sql`SELECT
            ${count(sql`product_tickets`,sql`x.status='open'`)} tickets,
            ${count(sql`product_earnings`,readyEarning)} earnings,
            ${count(sql`product_withdrawals`,sql`x.status='pending'`)} withdrawals,
            ${count(sql`product_participations`,sql`x.review_status='pending'`)} participations`);
        return result.rows[0];
    }
    countResources(values: [
        tenant: string | null
    ], resourceKind: M.AdminResource) { switch(resourceKind){case 'reviews': { const x=tables.productReviews, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }
case 'creators': { const x=tables.productCreators, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }
case 'reports': { const x=tables.productReports, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.target_account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }
case 'tickets': { const x=tables.productTickets, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }
case 'withdrawals': { const x=tables.productWithdrawals, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }
case 'participations': { const x=tables.productParticipations, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }
case 'earnings': { const x=tables.productEarnings, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({n:sql<number>`count(*)::integer`}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]})`))); }} }
    markTicketRead(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.productTickets).set({ operator_read_at: sql`now()` }).where(sql`${tables.productTickets.id}=${sql.param(values[0])} AND ${tables.productTickets.operator_read_at} IS NULL`).execute()); }
    ticketMessagePage(values: [
        ticketId: string,
        cursor: string | null,
        limit: number
    ]) { return this.query(async orm => rowsResult(await ticketMessagePage(orm, values))); }
    ticketMessageExists(values: [
        ticketId: string,
        id: string
    ]) { return this.query(orm => ticketMessageExists(orm, values)); }
    listResources(values: [
        tenant: string | null,
        cursor: string,
        status: string,
        limit: number,
        ...search: string[]
    ], resourceKind: M.AdminResource, order?:ListSort) {
        const table = resourceKind==='earnings' ? 'x' : resources[resourceKind][0];
        const column = (field:string) => sql`${sql.identifier(table)}.${sql.identifier(field)}`;
        const key = order?.field==='structured_bytes' ? sql`octet_length(${column('snapshot')}::text)` : order?.field==='name' ? sql`${column('snapshot')}->>'name'` : column(order?.field ?? 'id');
        const sort = order && orderedSql(order,key,column('id'));
        switch(resourceKind){case 'reviews': { const x=tables.productReviews, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),structured_bytes:sql<string>`octet_length(${x.snapshot}::text)::text`,account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.status}=ANY(string_to_array(${values[2]},','))) AND ${x.requested_visibility} IN ('public','unlisted') AND (${values[5] || ''}='' OR ${x.requested_visibility}=ANY(string_to_array(${values[5] || ''},','))) AND (${values[4]}='' OR strpos(lower(concat_ws(' ',${x.snapshot}->>'name',${a.display}->>'name',${x.id},${x.work_id},${x.publication_id},${x.account_id})),lower(${values[4]}))>0)`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }
case 'creators': { const x=tables.productCreators, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.status}=ANY(string_to_array(${values[2]},',')))`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }
case 'reports': { const x=tables.productReports, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.target_account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND (${values[4] || ''}='' OR ${x.target_type}=ANY(string_to_array(${values[4] || ''},','))) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.status}=ANY(string_to_array(${values[2]},',')))`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }
case 'tickets': { const x=tables.productTickets, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),review_attempt_id:sql<string|null>`product_tickets.review_attempt_id`,account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.status}=ANY(string_to_array(${values[2]},',')))`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }
case 'withdrawals': { const x=tables.productWithdrawals, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.status}=ANY(string_to_array(${values[2]},',')))`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }
case 'participations': { const x=tables.productParticipations, a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.review_status}=ANY(string_to_array(${values[2]},',')))`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }
case 'earnings': { const x=alias(tables.productEarnings,"x"), a=tables.accounts; return this.query(async orm=>rowsResult(await orm.select({...(sort && {sort_value:sort.value.as('sort_value')}),...getTableColumns(x),account_name:sql<string|null>`${a.display}->>'name'`,tenant_id:a.tenant_id}).from(x).innerJoin(a,sql`${a.id}=${x.account_id}`).where(sql`(${values[0]}::text IS NULL OR ${a.tenant_id}=${values[0]}) AND ${sort?.seek ?? sql`${x.id}>${values[1]}`} AND (${values[2]}='' OR ${x.status}=ANY(string_to_array(${values[2]},',')) OR ('ready'=ANY(string_to_array(${values[2]},',')) AND ${readyEarning}))`).orderBy(...(sort?.keys ?? [asc(x.id)])).limit(values[3]))); }} }
    activitiesOrCatalog(values: [
        tenant: string | null,
        cursor: string,
        limit: number
    ], resourceKind: 'activities' | 'catalog', order?:ListSort,facets:Record<string,string>={}) { const t=resourceKind==='activities'?tables.productActivities:tables.productCatalog; const key=order?.field==="name" && resourceKind==="activities" ? "title" : order?.field; const sort=order && orderedSql(order,sql`${sql.identifier(key!)}`,sql`${t.id}`); return this.query(async orm=>rowsResult(await orm.select({...getTableColumns(t),...(sort && {sort_value:sort.value.as('sort_value')})}).from(t).where(sql`(${values[0]}::text IS NULL OR ${t.tenant_id}=${values[0]}) AND (${facets.enabled || ''}='' OR ${t.enabled}::text=ANY(string_to_array(${facets.enabled || ''},','))) AND ${resourceKind === 'catalog' && facets.kind ? sql`${tables.productCatalog.kind}=ANY(string_to_array(${facets.kind},','))` : sql`true`} AND ${sort?.seek ?? sql`${t.id}>${values[1]}`}`).orderBy(...(sort?.keys ?? [asc(t.id)])).limit(values[2]))); }
    publicationStats(values: [
        id: string,
        tenant: string | null
    ]) {
        return this.run<{
            id: string;
            likes: string;
            conversation_turns: number;
            collections: number;
            heat: number;
        }>(statement(`SELECT p.id,likes.total AS likes,
         (SELECT count(*) FROM messages m JOIN conversations v ON v.id=m.conversation_id
          WHERE m.active AND m.role='user'
            AND (v.work_id=p.source_work_id OR v.work_snapshot->>'publication_id'=p.id))::integer AS conversation_turns,
         (SELECT count(*) FROM product_collections x WHERE x.publication_id=p.id)::integer AS collections,
         ${publicationHeatSql('likes.total')} AS heat
       FROM shared_works p JOIN accounts a ON a.id=p.account_id
       LEFT JOIN LATERAL (SELECT COALESCE(sum(l.like_count),0) AS total FROM product_likes l
         WHERE l.target_type='publication' AND l.target_id=p.id) likes ON true
       LEFT JOIN publication_push_weights pw ON pw.publication_id=p.id AND (pw.expires_at IS NULL OR pw.expires_at>now())
       WHERE p.id=$1 AND ($2::text IS NULL OR a.tenant_id=$2)`, values));
    }
    invitePolicyRecords(tenant: string | null, filter: string, cursor: string, limit: number,order?:ListSort, enabled='') {
        const p = tables.productInvitePolicies;
        const field = order?.field==='rule' ? 'tenant_id' : order?.field==='status' ? 'enabled' : order?.field;
        const sort = order && orderedSql(order,sql`${sql.identifier(field!)}`,sql`${p.tenant_id}`);
        const scope = sql`(${tenant}::text IS NULL OR ${p.tenant_id}=${tenant} OR
            (${p.tenant_id}='*' AND NOT EXISTS (SELECT 1 FROM ${p} own WHERE own.tenant_id=${tenant})))
            AND (${filter}='' OR ${p.tenant_id}=${filter}) AND (${enabled}='' OR ${p.enabled}::text=ANY(string_to_array(${enabled},',')))`;
        return this.query(async orm => {
            const rows = await orm.select({
                ...(sort && {sort_value:sort.value.as('sort_value')}), tenant_id: p.tenant_id, bind_reward: p.bind_reward, conversation_reward: p.conversation_reward,
                enabled: p.enabled, revision: p.revision, updated_at: p.updated_at,
            }).from(p).where(sql`${scope} AND ${sort?.seek ?? sql`${p.tenant_id}>${cursor}`}`).orderBy(...(sort?.keys ?? [asc(p.tenant_id)])).limit(limit);
            return { rows, total: await orm.$count(p, scope), hasOwnRule: tenant ? !!(await orm.$count(p,sql`${p.tenant_id}=${tenant}`)) : false };
        });
    }
    saveInvitePolicy(values: [
        tenant: string,
        bind: number,
        conversation: number,
        enabled: boolean,
        actor: string
    ], createOnly = false) {
        const p = tables.productInvitePolicies;
        const [tenant_id, bind, conversation, enabled, updated_by] = values;
        const rewards = { bind_reward: String(bind), conversation_reward: String(conversation), enabled, updated_by };
        return this.query(async orm => {
            const insert = orm.insert(p).values({ tenant_id, ...rewards });
            const write = createOnly ? insert.onConflictDoNothing({ target: p.tenant_id })
                : insert.onConflictDoUpdate({ target: p.tenant_id, set: { ...rewards, revision: sql`${p.revision}+1`, updated_at: sql`now()` } });
            return rowsResult(await write.returning());
        });
    }
    decideParticipation(values: [
        id: string,
        status: unknown,
        reason: unknown,
        actor: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productParticipations).set({ review_status: sql`${sql.param(values[1])}`, review_reason: sql`${sql.param(values[2])}`, reviewed_by: values[3] }).where(sql`${tables.productParticipations.id}=${sql.param(values[0])}`).returning())); }
    earningOrder(values: [
        id: string,
        tenant: string | null
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ order_id: alias(tables.productEarnings,"x").order_id }).from(alias(tables.productEarnings,"x")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.productEarnings,"x").account_id}`).where(sql`${alias(tables.productEarnings,"x").id}=${sql.param(values[0])} AND (${sql.param(values[1])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[1])})`)));
    }
    lockOrder(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ status: tables.productOrders.status }).from(tables.productOrders).where(sql`${tables.productOrders.id}=${sql.param(values[0])}`).for("update"))); }
    settleEarning(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productEarnings).set({ status: sql`'settled'`, settled_at: sql`now()` }).where(sql`${tables.productEarnings.id}=${sql.param(values[0])}`).returning())); }
    decideCreator(values: [
        id: string,
        status: unknown,
        reason: unknown,
        actor: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productCreators).set({ status: sql`${sql.param(values[1])}`, reason: sql`${sql.param(values[2])}`, reviewed_by: values[3], updated_at: sql`now()` }).where(sql`${tables.productCreators.id}=${sql.param(values[0])}`).returning())); }
    lockAccount(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id, tenant_id: tables.accounts.tenant_id, product_status: tables.accounts.product_status }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).for("update"))); }
    async hideReportedVersion(reportId:string,targetId:string,targetType:'post'|'comment') {
        const table=targetType==='post'?'product_posts':'product_comments';
        const result=await this.client.query(`UPDATE ${table} t SET status='hidden' FROM case_archive_submissions s
            WHERE t.id=$1 AND s.domain='report' AND s.case_id=$2 AND s.attempt_id=s.case_id AND t.status IN ('active','hidden')
              AND s.evidence->>'target_account_id'=t.account_id AND s.evidence#>>'{target_evidence,text_sha256}'=
                  encode(sha256(convert_to(t.text,'UTF8')),'hex') RETURNING t.id`,[targetId,reportId]);
        return result.rows.length===1;
    }
    async pendingPublicationReview(publicationId:string) {
        return (await this.client.query<{id:string}>(`SELECT id FROM product_reviews WHERE publication_id=$1
            AND status='pending' ORDER BY created_at DESC,id DESC LIMIT 1`,[publicationId])).rows[0]?.id??null;
    }
    hideReported(values: [
        id: string
    ], targetType: string) { const t=targetType==='post'?tables.productPosts:tables.productComments; return this.query(orm=>orm.update(t).set({status:"hidden"}).where(sql`${t.id}=${values[0]}`).execute()); }
    resolveReport(values: [id:string,resolution:unknown,actor:string,conclusion?:unknown,disposition?:unknown]) {
        return this.run<M.AdminReport>(statement(`UPDATE product_reports SET status='resolved',resolution=$2,reviewed_by=$3,
            conclusion=$4,disposition=$5 WHERE id=$1 RETURNING *`,values));
    }
    replyTicket(values: [
        id: string,
        ticket: string,
        actor: string,
        text: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productTicketMessages).values({ id: values[0], ticket_id: values[1], author_id: values[2], author_role: sql`'operator'`, text: sql`${sql.param(values[3])}` }).returning())); }
    async archiveTicket(id:string,conclusion?:string) {
        return (await this.client.query<{attempt:string|null}>('SELECT archive_support_review($1,$2) AS attempt',[id,conclusion??null])).rows[0].attempt;
    }
    async closeReviewedTicket(id:string) {
        await this.query(orm=>orm.update(tables.productTickets).set({status:'closed',updated_at:sql`now()`}).where(sql`${tables.productTickets.id}=${id}`).execute());
    }
    answerTicket(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.productTickets).set({ status: sql`'answered'`, updated_at: sql`now()` }).where(sql`${tables.productTickets.id}=${sql.param(values[0])}`).execute()); }
    decideWithdrawal(values: [
        id: string,
        status: string,
        reason: unknown,
        actor: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productWithdrawals).set({ status: values[1], reason: sql`${sql.param(values[2])}`, reviewed_by: values[3] }).where(sql`${tables.productWithdrawals.id}=${sql.param(values[0])}`).returning())); }
    async createCdk(values: readonly M.CdkCreate[]) {
        const tuples = values.map(v => sql`(${v.id}, ${v.tenant}, ${v.hash}, ${v.amount},
            ${v.maxUses}, ${v.expires}, ${v.actor}, ${v.batch})`);
        return (await this.run<M.AdminCdk>(sql`WITH inserted AS (
            INSERT INTO product_cdk (id, tenant_id, code_hash, amount, max_uses, expires_at, created_by, batch_id)
            VALUES ${sql.join(tuples, sql`, `)} RETURNING *
        ) SELECT ${cdkColumns} FROM inserted c`)).rows;
    }
    async listCdk(filters: M.CdkListFilters) {
        const conditions = [cdkTenant(filters.tenant)];
        if (filters.batch !== null) conditions.push(sql`c.batch_id=${filters.batch}`);
        if (filters.status !== null) conditions.push(sql`${cdkStatus}=${filters.status}`);
        if (filters.createdFrom !== null) conditions.push(sql`c.created_at>=${filters.createdFrom}`);
        if (filters.createdTo !== null) conditions.push(sql`c.created_at<${filters.createdTo}`);
        if (filters.expiresFrom !== null) conditions.push(sql`c.expires_at>=${filters.expiresFrom}`);
        if (filters.expiresTo !== null) conditions.push(sql`c.expires_at<${filters.expiresTo}`);
        if (filters.cursor !== null) conditions.push(sql`(c.created_at,c.id)<(${filters.cursor[0]}::timestamptz,${filters.cursor[1]})`);
        return (await this.run<M.AdminCdk>(sql`
            SELECT ${cdkColumns} FROM product_cdk c WHERE ${sql.join(conditions, sql` AND `)}
            ORDER BY c.created_at DESC,c.id DESC LIMIT ${filters.limit}`
        )).rows;
    }
    async cdkOwned(id: string, tenant: string | null) {
        return (await this.run(sql`SELECT 1 FROM product_cdk c WHERE c.id=${id} AND ${cdkTenant(tenant)}`)).rows.length > 0;
    }
    async listCdkClaims(id: string, tenant: string | null, cursor: M.CdkCursor | null, limit: number) {
        const after = cursor === null ? sql`` : sql`AND (p.created_at,p.account_id)<(${cursor[0]}::timestamptz,${cursor[1]})`;
        return (await this.run<M.CdkClaim & Record<string, unknown>>(sql`
            SELECT p.account_id,c.amount,
              to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM product_cdk c JOIN product_cdk_claims p ON p.code_id=c.id
            WHERE c.id=${id} AND ${cdkTenant(tenant)} ${after}
            ORDER BY p.created_at DESC,p.account_id DESC LIMIT ${limit}`
        )).rows;
    }
    async revokeCdk(id: string, tenant: string | null, actor: string) {
        // UPDATE locks the same row as commerce redemption's SELECT FOR UPDATE.
        return (await this.run<M.AdminCdk>(sql`WITH revoked AS (
            UPDATE product_cdk c SET enabled=false, revoked_at=COALESCE(c.revoked_at,now()),
                revoked_by=COALESCE(c.revoked_by,${actor})
            WHERE c.id=${id} AND ${cdkTenant(tenant)} RETURNING c.*
        ) SELECT ${cdkColumns} FROM revoked c`)).rows[0];
    }
    lockPublication(values: [
        id: string,
        tenant: string | null
    ]) {
        return this.run<M.AdminPublication>(statement(`SELECT p.* FROM shared_works p JOIN accounts a ON a.id=p.account_id
      WHERE p.id=$1 AND ($2::text IS NULL OR a.tenant_id=$2) FOR UPDATE OF p`, values));
    }
    cancelReviews(values: [
        id: string,
        reason: string,
        actor: string
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.productReviews).set({ status: sql`'cancelled'`, reason: values[1], reviewed_by: values[2], decided_at: sql`now()` }).where(sql`${tables.productReviews.publication_id}=${sql.param(values[0])} AND ${tables.productReviews.status}='pending'`).returning({ id: tables.productReviews.id })));
    }
    deleteReviewReferences(values: [
        account: string,
        ids: string[]
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='publication' AND ${tables.assetReferences.resource_id}=ANY(${sql.param(values[1])}::text[])`).execute()); }
    withdrawPublication(values: [
        id: string
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.sharedWorks).set({ visibility: sql`'private'`, moderation_status: sql`'taken_down'`, revision: sql`${tables.sharedWorks.revision}+1`, updated_at: sql`now()` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).returning()));
    }
    locateReview(values: [
        id: string,
        tenant: string | null
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ publication_id: alias(tables.productReviews,"r").publication_id, account_id: alias(tables.productReviews,"r").account_id }).from(alias(tables.productReviews,"r")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.productReviews,"r").account_id}`).where(sql`${alias(tables.productReviews,"r").id}=${sql.param(values[0])} AND (${sql.param(values[1])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[1])})`)));
    }
    lockReviewPublication(values: [
        id: string,
        account: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.sharedWorks.id }).from(tables.sharedWorks).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])} AND ${tables.sharedWorks.account_id}=${sql.param(values[1])}`).for("update"))); }
    approvePublication(values: [
        id: string,
        kind: string | undefined,
        name: string | undefined,
        content: string,
        visibility: string,
        rating: string
    ]) {
        return this.query(async orm => orm.update(tables.sharedWorks).set({ kind: sql`${sql.param(values[1])}`, name: sql`${sql.param(values[2])}`, content: sql`${sql.param(values[3])}`, visibility: values[4], moderation_status: sql`'approved'`, age_rating: values[5], revision: sql`${tables.sharedWorks.revision}+1`, updated_at: sql`now()`, published_at: sql`now()` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).execute());
    }
    rejectPublication(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.sharedWorks).set({ moderation_status: sql`'rejected'` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])} AND ${tables.sharedWorks.visibility}='private' AND ${tables.sharedWorks.moderation_status}='pending'`).execute()); }
    deleteReviewReference(values: [
        account: string,
        id: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='publication' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`).execute()); }
    decideReview(values: [
        id: string,
        status: unknown,
        reason: unknown,
        actor: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productReviews).set({ status: sql`${sql.param(values[1])}`, reason: sql`${sql.param(values[2])}`, reviewed_by: values[3], decided_at: sql`now()` }).where(sql`${tables.productReviews.id}=${sql.param(values[0])}`).returning())); }
}
