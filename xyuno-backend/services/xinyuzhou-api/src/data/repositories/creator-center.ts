import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { billingSchema } from './billing.js';
import { localDay, ruleAt, sources } from './creator-revenue.js';
import type { AnalysisStats, AnalysisWork, CenterEntry, CenterSummary, CreatorCenterRepository } from '../../business/ports/creator-center.js';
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
const startOf = (parameter: string) => `(${parameter}::date::timestamp AT TIME ZONE 'Asia/Shanghai')`;
/**
 * What a creator reads about their own works. The ledger schema is only needed for the center's live estimate for today, so the work
 * analysis runs without one. Every query is limited to the account that asks and returns counts and amounts.
 */
export class PgCreatorCenterRepository implements CreatorCenterRepository {
    private readonly schema: string | null;
    constructor(private readonly connection: Connection, schema: string | null) { this.schema = schema === null ? null : billingSchema(schema); }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) {
        return (await run<T>(this.connection, statement(this.schema ? source.replace(/\bbilling(?=\.)/g, this.schema) : source, values))).rows as unknown as T[];
    }
    async approved(account: string) { return (await this.rows<{ approved: boolean }>("SELECT EXISTS(SELECT 1 FROM product_creators WHERE account_id=$1 AND status='approved') AS approved", [account]))[0].approved; }
    async range(range: 'today' | '30d' | 'year') {
        return (await this.rows<{ today: string; start: string }>(`SELECT ${localDay}::text AS today,(CASE WHEN $1='year' THEN date_trunc('year',now() AT TIME ZONE 'Asia/Shanghai')::date
      WHEN $1='30d' THEN ${localDay}-29 ELSE ${localDay} END)::text AS start`, [range]))[0];
    }
    async summary(account: string, today: string, start: string) {
        // Today's share is read from the ledger as it stands: it is an estimate until the day is settled. Earlier days are the settled totals.
        return (await this.rows<CenterSummary & Record<string, unknown>>(`WITH rule AS (${ruleAt('$1::date')}), live AS (
      SELECT p.id publication_id,p.name title,sum(f.micros) micros FROM (${sources}) f
        JOIN shared_works p ON p.id=f.publication_id AND p.account_id=$2
        WHERE f.author_id=$2 AND f.reader<>$2 AND (SELECT enabled FROM rule)
        GROUP BY p.id,p.name
    ), all_works AS (
      SELECT publication_id,title,micros,$1::date AS day FROM live
      UNION ALL SELECT publication_id,title,micros-reversed,day FROM creator_revenue_daily WHERE author_id=$2 AND day>=$3::date AND day<$1::date
    ), ranks AS (
      SELECT publication_id,(array_agg(title ORDER BY day DESC))[1] AS title,round(sum(micros)*r.rate*r.factor/100000000,2)::text AS packs
      FROM all_works CROSS JOIN rule r GROUP BY publication_id,r.rate,r.factor ORDER BY round(sum(micros)*r.rate*r.factor/100000000,2) DESC,publication_id LIMIT 20
    ), rooms AS (
      SELECT account_id,conversation_id,min(created_at) AS first,count(*) FILTER(WHERE created_at>=${startOf('$3')}) AS turns
      FROM creator_turn_sources WHERE author_id=$2 AND kind='turn' AND completed_at IS NOT NULL GROUP BY account_id,conversation_id
    )
    SELECT (SELECT packs::text FROM creator_battery_wallets WHERE author_id=$2) AS packs,
      (SELECT json_agg(ranks) FROM ranks) AS works,
      (SELECT sum(turns)::text FROM rooms) AS turns,
      (SELECT count(*)::int FROM rooms WHERE first>=${startOf('$3')}) AS rooms,
      (SELECT count(*)::int FROM product_relations WHERE target_id=$2 AND kind='follow' AND status='active' AND created_at>=${startOf('$3')}) AS fans,
      (SELECT count(DISTINCT (x.account_id,p.id))::int FROM product_collections x
        LEFT JOIN personal_works w ON w.id=x.work_id AND w.account_id=x.account_id
        JOIN shared_works p ON p.id=coalesce(x.publication_id,w.source_publication_id)
        WHERE p.account_id=$2 AND x.account_id<>$2 AND x.created_at>=${startOf('$3')}) AS collections,
      (SELECT sum(delta)::text FROM creator_battery_entries WHERE author_id=$2 AND day=$1::date-1) AS yesterday,
      EXISTS(SELECT 1 FROM creator_revenue_batches WHERE day=$1::date-1) AS settled,
      (SELECT sum(delta)::text FROM creator_battery_entries WHERE author_id=$2 AND day>=$3::date) AS earned,
      (SELECT div(coalesce(sum(micros),0)*r.rate*r.factor,100000000)::text FROM live) AS estimate,
      r.rate::text AS rate,r.factor::text AS factor,r.enabled,to_char(r.settle_time,'HH24:MI') AS settle_time
    FROM rule r`, [today, account, start]))[0];
    }
    entries(account: string, limit: number, offset: number) {
        return this.rows<CenterEntry & Record<string, unknown>>('SELECT id::text AS id,day::text AS day,kind,delta::text AS delta,created_at::text AS created_at FROM creator_battery_entries WHERE author_id=$1 ORDER BY id DESC LIMIT $2::integer OFFSET $3::integer', [account, limit, offset]);
    }
    async work(publication: string, account: string) {
        return (await this.rows<AnalysisWork & Record<string, unknown>>(`SELECT name,read_count::text AS read_count,${localDay}::text AS today FROM shared_works
      WHERE id=$1 AND account_id=$2 AND moderation_status='approved' AND visibility IN ('public','unlisted')`, [publication, account]))[0];
    }
    async stats(publication: string, account: string, start: string, end: string) {
        // Visits come from the views the player reports, messages and conversations from the turns whose author was frozen when they began.
        // A conversation belongs to the day its first finished turn began; people are counted once over the range.
        return (await this.rows<AnalysisStats & Record<string, unknown>>(`WITH bounds AS (
      SELECT $3::date::timestamp AT TIME ZONE 'Asia/Shanghai' lo,($4::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai' hi
    ), views AS (
      SELECT (created_at AT TIME ZONE 'Asia/Shanghai')::date d,account_id FROM product_usage_events,bounds
      WHERE publication_id=$1 AND feature='work_view' AND result='success' AND created_at>=lo AND created_at<hi
    ), sent AS (
      SELECT account_id,conversation_id room,(created_at AT TIME ZONE 'Asia/Shanghai')::date d FROM creator_turn_sources,bounds
      WHERE publication_id=$1 AND author_id=$2 AND kind='turn' AND completed_at IS NOT NULL AND created_at<hi
    ), rooms AS (
      SELECT account_id,room,min(d) d FROM sent GROUP BY account_id,room
    ), daily AS (
      SELECT $3::date+i d,coalesce(v.total,0)::int visits,coalesce(m.total,0)::int turns,coalesce(r.total,0)::int rooms
      FROM generate_series(0,$4::date-$3::date) i
      LEFT JOIN (SELECT d,count(*) total FROM views GROUP BY d) v ON v.d=$3::date+i
      LEFT JOIN (SELECT d,count(*) total FROM sent WHERE d>=$3::date GROUP BY d) m ON m.d=$3::date+i
      LEFT JOIN (SELECT d,count(*) total FROM rooms GROUP BY d) r ON r.d=$3::date+i
    )
    SELECT (SELECT CASE WHEN count(account_id)=count(*) THEN count(DISTINCT account_id) END::int FROM views) AS visitors,
      (SELECT count(DISTINCT account_id)::int FROM sent WHERE d>=$3::date) AS senders,
      (SELECT count(*)::int FROM sent WHERE d>=$3::date) AS traced,
      (SELECT count(DISTINCT account_id)::int FROM rooms WHERE d>=$3::date) AS starters,
      json_agg(daily ORDER BY d) AS daily FROM daily`, [publication, account, start, end]))[0];
    }
}
