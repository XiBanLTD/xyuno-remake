import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { MediaJobRow, MediaJobView, MediaJobsRepository, MediaPhase, MovePatch } from '../../business/ports/media-jobs.js';
const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql`${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql``);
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
const columns = `j.id,j.account_id,j.conversation_id,j.request_key,j.fingerprint,j.operation,j.prompt,j.reference_ids,j.model,j.configuration_id,j.phase,j.credential,
  j.result_url,j.asset_id,j.review_id,j.error_code,j.error_message,j.created_at,j.updated_at`;
export class PgMediaJobsRepository implements MediaJobsRepository {
    constructor(private readonly connection: Connection) { }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return (await run<T>(this.connection, statement(source, values))).rows as unknown as T[]; }
    lockConversation(account: string, conversation: string) {
        return this.rows<{ id: string; configuration_id: string }>('SELECT id,configuration_id FROM conversations WHERE id=$1 AND account_id=$2 FOR SHARE', [conversation, account]).then(rows => rows[0]);
    }
    findByKey(account: string, key: string) {
        return this.rows<MediaJobRow>(`SELECT ${columns} FROM conversation_media_jobs j WHERE j.account_id=$1 AND j.request_key=$2`, [account, key]).then(rows => rows[0]);
    }
    async countActive(account: string) {
        return Number((await this.rows<{ n: string }>("SELECT count(*) n FROM conversation_media_jobs WHERE account_id=$1 AND phase IN ('queued','generating','saving','submitting')", [account]))[0].n);
    }
    async insert(row: Parameters<MediaJobsRepository['insert']>[0]) {
        return (await this.rows<MediaJobRow>(`INSERT INTO conversation_media_jobs AS j(id,account_id,conversation_id,request_key,fingerprint,operation,prompt,reference_ids,model,configuration_id,credential)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8::text[],$9,$10,$11) ON CONFLICT(account_id,request_key) DO NOTHING RETURNING ${columns}`,
            [row.id, row.account_id, row.conversation_id, row.request_key, row.fingerprint, row.operation, row.prompt, row.reference_ids, row.model, row.configuration_id, row.credential]))[0];
    }
    private viewSql = `SELECT ${columns},r.status AS review_status,
        CASE WHEN r.status='approved' THEN (SELECT s.object_key FROM assets s WHERE s.id=j.asset_id AND s.status='ready') END AS approved_key
        FROM conversation_media_jobs j LEFT JOIN generation_reviews r ON r.id=j.review_id`;
    view(account: string, conversation: string, id: string) {
        return this.rows<MediaJobView>(`${this.viewSql} WHERE j.id=$1 AND j.account_id=$2 AND j.conversation_id=$3`, [id, account, conversation]).then(rows => rows[0]);
    }
    list(account: string, conversation: string, limit: number) {
        return this.rows<MediaJobView>(`${this.viewSql} WHERE j.account_id=$1 AND j.conversation_id=$2 ORDER BY j.created_at DESC,j.id DESC LIMIT $3`, [account, conversation, limit]);
    }
    claim(owner: string, limit: number, leaseSeconds: number) {
        return this.rows<MediaJobRow>(`WITH due AS (
            SELECT id,phase FROM conversation_media_jobs WHERE phase IN ('queued','generating','saving','submitting') AND not_before<=now()
              AND (claim IS NULL OR lease_until<now()) ORDER BY not_before,id LIMIT $1 FOR UPDATE SKIP LOCKED)
          UPDATE conversation_media_jobs j SET claim=$2,lease_until=now()+$3*interval '1 second',updated_at=now()
          FROM due WHERE j.id=due.id RETURNING ${columns}`, [limit, owner, leaseSeconds]);
    }
    async begin(id: string, owner: string) {
        return (await this.rows<{ id: string }>("UPDATE conversation_media_jobs SET phase='generating',updated_at=now() WHERE id=$1 AND claim=$2 AND phase='queued' RETURNING id", [id, owner])).length === 1;
    }
    async move(id: string, owner: string, phase: MediaPhase, patch: MovePatch = {}) {
        const finished = ['in_review', 'failed', 'unknown'].includes(phase);
        const keep = patch.keep === true;
        const rows = await this.rows<{ id: string }>(`UPDATE conversation_media_jobs SET phase=$3,
            result_url=COALESCE($4,result_url),asset_id=COALESCE($5,asset_id),review_id=COALESCE($6,review_id),
            error_code=COALESCE($7,error_code),error_message=COALESCE($8,error_message),
            not_before=now()+$9*interval '1 second',
            claim=CASE WHEN $11::boolean THEN claim ELSE NULL END,
            lease_until=CASE WHEN $11::boolean THEN now()+$12*interval '1 second' ELSE NULL END,
            updated_at=now(),credential=CASE WHEN $10::boolean THEN NULL ELSE credential END
            WHERE id=$1 AND claim=$2 RETURNING id`,
            [id, owner, phase, patch.result_url ?? null, patch.asset_id ?? null, patch.review_id ?? null, patch.error_code ?? null, patch.error_message ?? null, patch.delaySeconds ?? 0, finished, keep, patch.leaseSeconds ?? 120]);
        return rows.length === 1;
    }
}
