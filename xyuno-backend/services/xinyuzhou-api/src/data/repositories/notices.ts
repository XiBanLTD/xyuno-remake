import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { NoticeBatch, NoticeClaim, NoticeHistoryRow, NoticePayload, NoticeRepository, RecipientNotice } from '../../business/ports/notices.js';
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
const batchColumns = 'id,tenant_id,account_id,title,text,reward,evidence,status,conclusion,reason,reviewed_by,sent_count,created_at::text AS created_at,decided_at::text AS decided_at';
/** `channel` wakes the recipients' open notification pages; it is the channel of the product event listener. */
export class PgNoticeRepository implements NoticeRepository {
    constructor(private readonly connection: Connection, private readonly channel = '') { }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return (await run<T>(this.connection, statement(source, values))).rows as unknown as T[]; }
    async audience(tenant: string, all: boolean, ids: string[]) {
        return (await this.rows<{ id: string }>("SELECT id FROM accounts WHERE product_status='active' AND tenant_id=$1 AND ($2::boolean OR id=ANY($3::text[])) ORDER BY id", [tenant, all, `{${ids.map(id => '"' + id.replace(/(["\\])/g, '\\$1') + '"').join(',')}}`])).map(row => row.id);
    }
    tenants() { return this.rows<{ id: string; total: number }>("SELECT tenant_id AS id,count(*)::int AS total FROM accounts WHERE product_status='active' GROUP BY tenant_id ORDER BY tenant_id"); }
    async activeCount(tenant: string) { return (await this.rows<{ n: number }>("SELECT count(*)::int AS n FROM accounts WHERE product_status='active' AND tenant_id=$1", [tenant]))[0].n; }
    search(tenant: string, q: string) {
        return this.rows<{ id: string; name: string | null }>(`SELECT id,display->>'name' AS name FROM accounts WHERE product_status='active' AND tenant_id=$1
      AND (id=$2 OR strpos(lower(display->>'name'),lower($2))>0) ORDER BY (id=$2) DESC,id LIMIT 30`, [tenant, q]);
    }
    history(tenant: string) {
        return this.rows<NoticeHistoryRow>(`SELECT b.id,b.created_at::text AS created_at,b.title,b.reward,b.status,
        coalesce(CASE b.reward WHEN 'general' THEN '永久通用电量 × '||(b.evidence->>'points') WHEN 'timed_general' THEN '限时通用电量 × '||(b.evidence->>'points')
          WHEN 'membership' THEN (b.evidence#>>'{plan,name}')||' · '||(b.evidence#>>'{plan,days}')||' 天' END,'') AS label,
        CASE WHEN b.status IN ('sent','approved') THEN b.sent_count ELSE (b.evidence->>'expected')::int END AS total,
        (SELECT count(*)::int FROM notice_claims c JOIN product_events e ON e.seq=c.event_seq WHERE e.kind='system_notice' AND e.resource_id=b.id) AS claimed
      FROM notice_batches b WHERE b.tenant_id=$1 ORDER BY b.created_at DESC,b.id LIMIT 30`, [tenant]);
    }
    async insertBatch(b: Pick<NoticeBatch, 'id' | 'tenant_id' | 'account_id' | 'title' | 'text' | 'reward' | 'evidence' | 'status' | 'sent_count'>) {
        await this.rows('INSERT INTO notice_batches(id,tenant_id,account_id,title,text,reward,evidence,status,sent_count) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)',
            [b.id, b.tenant_id, b.account_id, b.title, b.text, b.reward, JSON.stringify(b.evidence), b.status, b.sent_count]);
    }
    async lockBatch(id: string) { return (await this.rows<NoticeBatch>(`SELECT ${batchColumns} FROM notice_batches WHERE id=$1 FOR UPDATE`, [id]))[0]; }
    async decide(id: string, status: 'approved' | 'rejected', reason: string, reviewer: string, sent: number) {
        await this.rows('UPDATE notice_batches SET status=$2,conclusion=$2,reason=$3,reviewed_by=$4,sent_count=$5,decided_at=clock_timestamp() WHERE id=$1', [id, status, reason, reviewer, sent]);
    }
    async writeEvents(batch: string, tenant: string, all: boolean, ids: string[], payload: NoticePayload) {
        // The same ordering lock every event append takes, so sequence numbers and commit order agree.
        await this.rows("SELECT pg_advisory_xact_lock(hashtextextended('product:event-order',0))");
        return (await this.rows<{ account_id: string }>(`WITH sent AS (
      INSERT INTO product_events(account_id,kind,resource_id,payload)
      SELECT id,'system_notice',$1,$2::jsonb FROM accounts WHERE product_status='active' AND tenant_id=$3 AND ($4::boolean OR id=ANY($5::text[])) ORDER BY id
      RETURNING account_id) SELECT account_id,pg_notify($6,account_id) FROM sent`,
            [batch, JSON.stringify(payload), tenant, all, `{${ids.map(id => '"' + id.replace(/(["\\])/g, '\\$1') + '"').join(',')}}`, this.channel])).length;
    }
    async lockAccount(account: string) { return (await this.rows<{ product_status: string }>('SELECT product_status FROM accounts WHERE id=$1 FOR UPDATE', [account]))[0]?.product_status; }
    async lockNotice(account: string, batch: string) {
        return (await this.rows<RecipientNotice>(`SELECT e.seq::text AS seq,e.payload,b.status FROM product_events e JOIN notice_batches b ON b.id=e.resource_id
      WHERE e.kind='system_notice' AND e.resource_id=$1 AND e.account_id=$2 AND b.status IN ('sent','approved') FOR UPDATE OF e`, [batch, account]))[0];
    }
    async claimOf(seq: string) { return (await this.rows<NoticeClaim & Record<string, unknown>>('SELECT operation_id,claimed_at::text AS claimed_at FROM notice_claims WHERE event_seq=$1', [seq]))[0]; }
    async recordClaim(seq: string, account: string, operation: string, reward: string) {
        return (await this.rows<NoticeClaim & Record<string, unknown>>('INSERT INTO notice_claims(event_seq,account_id,operation_id,reward) VALUES($1,$2,$3,$4) RETURNING operation_id,claimed_at::text AS claimed_at', [seq, account, operation, reward]))[0];
    }
    async giftMembership(i: { id: string; account: string; key: string; tier: string; days: number; config: Record<string, unknown> }) {
        // A term continues the same tier from where it ends; another tier's term does not stretch it. The unique order key makes a gift single.
        await this.rows(`INSERT INTO product_entitlements(id,account_id,order_id,kind,product_id,config,starts_at,expires_at)
      SELECT $1,$2,$3,'membership',$4,$5::jsonb,GREATEST(now(),COALESCE(max(expires_at),now())),GREATEST(now(),COALESCE(max(expires_at),now()))+($6::integer*interval '1 day')
      FROM product_entitlements WHERE account_id=$2 AND kind='membership' AND revoked=false AND product_id=$4`, [i.id, i.account, i.key, i.tier, JSON.stringify(i.config), i.days]);
    }
}
