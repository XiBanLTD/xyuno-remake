import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { billingSchema } from './billing.js';
import type { AdjustmentKind, AdjustmentRow, BatchRow, CreatorAdminRepository, DayWork, CreatorRevenueUnit, DayView, NewRule, Reversal, RevenueRule } from '../../business/ports/creator-revenue.js';
const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql`${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
type Connection = Database | PoolClient;
async function run<T extends Record<string, unknown>>(connection: Connection, query: SQL) {
    if (connection instanceof Database) {
        const client = await connection.connect();
        try { return pgResult(await drizzle({ client }).execute<T>(query)); }
        catch (error) { throw databaseError(error, 'query'); }
        finally { client.release(); }
    }
    return pgResult(await drizzle({ client: connection }).execute<T>(query));
}
/** Beijing calendar date today, as SQL. */
export const localDay = "(now() AT TIME ZONE 'Asia/Shanghai')::date";
/** The rule in force on a day: the latest one that has taken effect by then. `day` is an SQL date expression. */
export const ruleAt = (day: string) => `SELECT * FROM creator_revenue_rules WHERE effective_day<=${day} ORDER BY effective_day DESC,version DESC LIMIT 1`;
export const ruleColumns = "version,enabled,rate::text AS rate,cost::text AS cost,factor::text AS factor,exchange,minimum,to_char(settle_time,'HH24:MI') AS settle_time,effective_day::text AS effective_day";
/**
 * What a day's readers paid for other people's works: the permanent general credit that charged chat turns took, taken from the
 * ledger by the day (Beijing time) it was settled, with the author frozen when the turn's task was created. `$1` is the day.
 * Timed and free credit are separate ledger columns and are not counted. The `billing` prefix is the ledger schema.
 */
export const sources = `SELECT e.id, -e.amount AS micros, t.account_id AS reader, s.author_id AS author_id, s.publication_id AS publication_id
    FROM billing.entries e JOIN billing.chat_turns t ON t.action_id=e.metadata->>'action_id' AND t.tenant_id=e.tenant_id AND t.user_id=e.user_id
    JOIN creator_turn_sources s ON s.account_id=t.account_id AND s.request_id=t.request_id
    WHERE e.kind='settle' AND e.reason='chat_turn' AND e.amount<0 AND t.state='charged'
      AND e.operation_id='chat:end:'||t.action_id
      AND e.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND e.created_at < (($1::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND e.created_at >= (SELECT min(created_at) FROM creator_revenue_rules)`;
const adjustmentColumns = 'id,tenant_id,account_id,kind,day::text AS day,author_id,publication_id,evidence,status,conclusion,reason,reviewed_by,result,created_at::text AS created_at,decided_at::text AS decided_at';
export class PgCreatorRevenueRepository implements CreatorAdminRepository {
    readonly schema: string;
    constructor(protected readonly connection: Connection, schema: string) { this.schema = billingSchema(schema); }
    protected async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) {
        return (await run<T>(this.connection, statement(source.replace(/\bbilling(?=\.)/g, this.schema), values))).rows as unknown as T[];
    }
    async lock() { await this.rows("SELECT pg_advisory_xact_lock(hashtextextended('creator-revenue',0))"); }
    async today() { return (await this.rows<{ day: string }>(`SELECT ${localDay}::text AS day`))[0].day; }
    async dueRule(day: string) {
        return (await this.rows<RevenueRule>(`SELECT ${ruleColumns} FROM (${ruleAt('$1::date')}) r WHERE ($1::date+1)+settle_time <= (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')`, [day]))[0];
    }
    async nextDay() {
        return (await this.rows<{ day: string }>(`WITH next AS (
      SELECT min(first_day+offset_day) AS d FROM (SELECT min(effective_day) first_day FROM creator_revenue_rules) origin
      CROSS JOIN LATERAL generate_series(0,${localDay}-first_day-1) offset_day
      WHERE NOT EXISTS (SELECT 1 FROM creator_revenue_batches b WHERE b.day=first_day+offset_day)
    ) SELECT d::text AS day FROM next CROSS JOIN LATERAL (${ruleAt('d')}) r WHERE (d+1)+r.settle_time <= (now() AT TIME ZONE 'Asia/Shanghai')`))[0]?.day;
    }
    async postFacts(day: string, version: number) {
        // A later run only raises a work's total: a charge that settled late is added, nothing already counted (or reversed) is taken away.
        return (await this.rows<{ missing: number }>(`WITH facts AS (${sources}), eligible AS (
      SELECT f.*,p.name FROM facts f JOIN shared_works p ON p.id=f.publication_id AND p.account_id=f.author_id WHERE f.reader<>f.author_id
    ), written AS (
      INSERT INTO creator_revenue_daily(day,author_id,publication_id,title,version,micros)
      SELECT $1::date,author_id,publication_id,name,$2::integer,sum(micros) FROM eligible GROUP BY author_id,publication_id,name
      ON CONFLICT(day,author_id,publication_id) DO UPDATE SET micros=excluded.micros WHERE creator_revenue_daily.micros<excluded.micros
    ) SELECT count(*)::int AS missing FROM facts f WHERE f.author_id IS DISTINCT FROM f.reader AND NOT EXISTS (SELECT 1 FROM eligible e WHERE e.id=f.id)`, [day, version]))[0].missing;
    }
    async reverse(day: string, c: Reversal) {
        return (await this.rows<{ diff: string }>(`UPDATE creator_revenue_daily SET reversed=$4::numeric WHERE day=$1::date AND author_id=$2 AND publication_id=$3
      AND $4::numeric BETWEEN 0 AND micros AND reversed=$5::numeric AND reversed<>$4::numeric RETURNING (reversed-$5::numeric)::text AS diff`,
        [day, c.author, c.publication, c.target, c.previous]))[0]?.diff;
    }
    async postPacks(day: string, rule: RevenueRule, actor: string, change: Reversal | null, reversal: string) {
        // One whole number of packs per author and day. The day is always recomputed in full and compared with what it has posted, so a
        // retry, a late charge or a reversal posts exactly the difference.
        return (await this.rows<{ author_id: string }>(`WITH due AS (
        SELECT author_id,div(sum(micros-reversed)*$2::numeric*$3::numeric,100000000) AS packs FROM creator_revenue_daily WHERE day=$1::date GROUP BY author_id
      ), prior AS (
        SELECT author_id,sum(delta) AS paid FROM creator_battery_entries WHERE day=$1::date GROUP BY author_id
      ), diff AS (
        SELECT author_id,packs-coalesce(paid,0) AS delta,paid FROM due LEFT JOIN prior USING(author_id)
      ), entries AS (
        INSERT INTO creator_battery_entries(author_id,day,version,delta,kind,actor_id,reason,publication_id,reversal_delta)
        SELECT author_id,$1::date,$4::integer,delta,CASE WHEN delta<0 OR (author_id=$6::text AND $9::numeric>0) THEN 'reverse' WHEN paid IS NULL THEN 'settle' ELSE 'supplement' END,$5::text,
          CASE WHEN author_id=$6::text THEN $7::text ELSE '' END,CASE WHEN author_id=$6::text THEN $8::text END,CASE WHEN author_id=$6::text THEN $9::numeric ELSE 0 END
        FROM diff WHERE delta<>0 OR author_id=$6::text RETURNING author_id,delta
      ), moved AS (
        INSERT INTO creator_battery_wallets(author_id,packs)
        SELECT e.author_id,e.delta+coalesce(w.packs,0) FROM entries e LEFT JOIN creator_battery_wallets w USING(author_id)
        ON CONFLICT(author_id) DO UPDATE SET packs=excluded.packs RETURNING author_id
      ) SELECT author_id FROM entries`, [day, rule.rate, rule.factor, rule.version, actor, change?.author ?? null, change?.reason ?? null, change?.publication ?? null, reversal])).length;
    }
    tenants() { return this.rows<{ id: string; total: number }>("SELECT tenant_id AS id,count(*)::int AS total FROM accounts WHERE product_status='active' GROUP BY tenant_id ORDER BY tenant_id"); }
    async latestRuleVersion() { return (await this.rows<{ version: number }>('SELECT max(version)::int AS version FROM creator_revenue_rules'))[0].version; }
    async insertRule(r: NewRule, actor: string) {
        return (await this.rows<{ id: string; effective_day: string }>(`INSERT INTO creator_revenue_rules(effective_day,enabled,rate,cost,factor,exchange,minimum,settle_time,actor_id)
      VALUES(${localDay}+1,$1::boolean,$2::numeric,$3::numeric,$4::numeric,$5::integer,$6::integer,$7::time,$8) RETURNING version::text AS id,effective_day::text AS effective_day`,
        [r.enabled, r.rate, r.cost, r.factor, r.exchange, r.minimum, r.settle_time, actor]))[0];
    }
    async rules(limit: number) {
        return this.rows<RevenueRule & { active: boolean }>(`SELECT ${ruleColumns},effective_day<=${localDay} AS active FROM creator_revenue_rules ORDER BY version DESC LIMIT $1::integer`, [limit]);
    }
    async dayView(day: string, tenant: string | null, filter: string, offset: number) {
        // A day that is not settled yet is shown from the ledger as it stands; a settled day from its own totals.
        return (await this.rows<DayView & Record<string, unknown>>(`WITH rule AS (${ruleAt('$1::date')}), facts AS (
        SELECT author_id,publication_id,sum(micros) micros FROM (${sources}) f
        WHERE reader<>author_id AND publication_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM creator_revenue_batches WHERE day=$1::date) AND (SELECT enabled FROM rule)
        GROUP BY author_id,publication_id
      ), combined AS (
        SELECT d.author_id,d.publication_id,d.title,d.micros,d.reversed FROM creator_revenue_daily d WHERE d.day=$1::date
        UNION ALL SELECT f.author_id,p.id,p.name,f.micros,0 FROM facts f JOIN shared_works p ON p.id=f.publication_id AND p.account_id=f.author_id
      ), scoped AS (
        SELECT d.*,a.display->>'name' AS author,a.tenant_id FROM combined d JOIN accounts a ON a.id=d.author_id WHERE ($2::text IS NULL OR a.tenant_id=$2::text)
      ), authors AS (
        SELECT author_id,sum(micros-reversed) net FROM scoped GROUP BY author_id
      ), matches AS (
        SELECT * FROM scoped WHERE $3::text='' OR strpos(lower(concat_ws(' ',author_id,author,publication_id,title)),lower($3::text))>0
      )
      SELECT (SELECT count(*)::int FROM matches) AS total,
        coalesce((SELECT json_agg(items) FROM (SELECT author_id,author,tenant_id,publication_id,title,micros::text AS micros,reversed::text AS reversed FROM matches ORDER BY author_id,publication_id LIMIT 30 OFFSET $4::integer) items),'[]'::json) AS items,
        (SELECT sum(net)::text FROM authors) AS net,
        (SELECT sum(div(net*rate*factor,100000000))::text FROM authors CROSS JOIN rule) AS estimated,
        (SELECT round(sum(net*rate*cost/100000000),2)::text FROM authors CROSS JOIN rule) AS valuation,
        (SELECT sum(delta)::text FROM creator_battery_entries e JOIN accounts a ON a.id=e.author_id WHERE day=$1::date AND ($2::text IS NULL OR a.tenant_id=$2::text)) AS issued,
        (SELECT settled_at::text FROM creator_revenue_batches WHERE day=$1::date) AS settled_at,
        (SELECT version FROM rule) AS day_version`, [day, tenant, filter, offset]))[0];
    }
    async batches(tenant: string | null, limit: number) {
        return this.rows<BatchRow>(`SELECT b.day::text AS day,b.version,b.settled_at::text AS settled_at,CASE WHEN $1::text IS NULL THEN b.unassigned END AS unassigned,coalesce(sum(e.delta),0)::text AS issued
      FROM (SELECT * FROM creator_revenue_batches ORDER BY day DESC LIMIT $2::integer) b
      LEFT JOIN creator_battery_entries e ON e.day=b.day AND ($1::text IS NULL OR EXISTS(SELECT 1 FROM accounts a WHERE a.id=e.author_id AND a.tenant_id=$1::text))
      GROUP BY b.day,b.version,b.settled_at,b.unassigned ORDER BY b.day DESC`, [tenant, limit]);
    }
    async dayWork(day: string, author: string, publication: string) {
        return (await this.rows<DayWork>(`SELECT d.title,d.micros::text AS micros,d.reversed::text AS reversed,a.display->>'name' AS author_name,a.tenant_id
      FROM creator_revenue_daily d JOIN accounts a ON a.id=d.author_id WHERE d.day=$1::date AND d.author_id=$2 AND d.publication_id=$3 FOR SHARE OF d`, [day, author, publication]))[0];
    }
    async tenantExists(tenant: string) { return (await this.rows('SELECT 1 FROM accounts WHERE tenant_id=$1 LIMIT 1', [tenant])).length > 0; }
    async hasOpenAdjustment(kind: AdjustmentKind, day: string, author: string | null, publication: string | null) {
        return (await this.rows(`SELECT 1 FROM creator_adjustments WHERE status='pending' AND kind=$1 AND day=$2::date AND coalesce(author_id,'')=coalesce($3::text,'') AND coalesce(publication_id,'')=coalesce($4::text,'')`,
            [kind, day, author, publication])).length > 0;
    }
    async insertAdjustment(r: Parameters<CreatorAdminRepository['insertAdjustment']>[0]) {
        await this.rows(`INSERT INTO creator_adjustments(id,tenant_id,account_id,kind,day,author_id,publication_id,evidence,status) VALUES($1,$2,$3,$4,$5::date,$6,$7,$8::jsonb,'pending')`,
            [r.id, r.tenant_id, r.account_id, r.kind, r.day, r.author_id, r.publication_id, JSON.stringify(r.evidence)]);
    }
    async lockAdjustment(id: string) { return (await this.rows<AdjustmentRow>(`SELECT ${adjustmentColumns} FROM creator_adjustments WHERE id=$1 FOR UPDATE`, [id]))[0]; }
    async decideAdjustment(id: string, status: 'approved' | 'rejected', reason: string, reviewer: string, result: Record<string, unknown> | null) {
        await this.rows(`UPDATE creator_adjustments SET status=$2,conclusion=$2,reason=$3,reviewed_by=$4,result=$5::jsonb,decided_at=clock_timestamp() WHERE id=$1`, [id, status, reason, reviewer, result === null ? null : JSON.stringify(result)]);
    }
    adjustments(tenant: string | null, limit: number) {
        return this.rows<AdjustmentRow>(`SELECT ${adjustmentColumns} FROM creator_adjustments WHERE ($1::text IS NULL OR tenant_id=$1::text) ORDER BY created_at DESC,id LIMIT $2::integer`, [tenant, limit]);
    }
    async recordBatch(day: string, version: number, unassigned: number, actor: string) {
        await this.rows(`INSERT INTO creator_revenue_batches(day,version,unassigned,actor_id) VALUES($1::date,$2::integer,$3::integer,$4)
      ON CONFLICT(day) DO UPDATE SET unassigned=$3::integer,actor_id=$4,settled_at=clock_timestamp()`, [day, version, unassigned, actor]);
    }
}
export class PgCreatorRevenueUnit implements CreatorRevenueUnit {
    readonly read: PgCreatorRevenueRepository;
    constructor(private readonly db: Database, private readonly schema: string) { this.read = new PgCreatorRevenueRepository(db, schema); }
    transaction<T>(run: (scope: PgCreatorRevenueRepository) => Promise<T>) { return this.db.transaction(client => run(new PgCreatorRevenueRepository(client, this.schema))); }
}
