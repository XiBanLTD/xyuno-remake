import type { Database } from '../database.js';
import { accountSummaryFields, type AccountSummaryChange, type AccountSummaryField } from '../../shared/ingest.js';
import type { SummaryOutcome, UserData, UserSummaryDerived, UserSummaryDetail, UserSummaryRow, UserSummarySearch, UserSummaryStore } from '../../business/ports/user-summaries.js';
const ns = 'business_archive.';
// Column names come from this fixed list, never from the request.
const columns: Record<AccountSummaryField, string> = {
    tenant_id: 'tenant_id', upstream_user_id: 'upstream_user_id', display_name: 'display_name', status: 'status',
    registration_source: 'registration_source', created_at: 'created_at', last_login_at: 'last_login_at',
};
// sync_state is derived from the request and read times, never stored.
const syncState = `CASE WHEN sync_error IS NOT NULL THEN 'failed'
    WHEN sync_requested_at IS NOT NULL AND (synced_at IS NULL OR synced_at < sync_requested_at) THEN 'pending'
    WHEN synced_at IS NOT NULL THEN 'synced' ELSE 'never' END`;
const summaryColumns = `account_id,tenant_id,upstream_user_id,display_name,status,registration_source,created_at,last_login_at,
    first_seen_at,updated_at,revision::text AS revision,synced_at,${syncState} AS sync_state,sync_error`;
const like = (text: string) => '%' + text.replace(/[\\%_]/g, '\\$&') + '%';
export class PgUserSummaryStore implements UserSummaryStore {
    constructor(private readonly db: Database) {}
    apply(change: AccountSummaryChange): Promise<SummaryOutcome> {
        return this.db.transaction(async client => {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ['client-account:' + change.account_id]);
            const { rows: [current] } = await client.query<{ revision: string | null; deleted: boolean }>(
                `SELECT revision::text,deleted FROM ${ns}client_accounts WHERE account_id=$1 FOR UPDATE`, [change.account_id]);
            if (current) {
                const stored = current.revision === null ? null : BigInt(current.revision);
                if (change.revision !== null && stored !== null) {
                    if (change.revision === stored) return 'duplicate';
                    if (change.revision < stored) return 'stale';
                }
                // A removed account is only brought back by a post that is provably newer.
                if (current.deleted && !change.deleted && (change.revision === null || stored === null || change.revision <= stored)) return 'stale';
            }
            // A removed account keeps only its ID and revision, so nothing personal outlives the deletion.
            const values: AccountSummaryChange['values'] = change.deleted ? Object.fromEntries(accountSummaryFields.map(field => [field, null])) : change.values;
            const keys = Object.keys(values) as AccountSummaryField[];
            const params: unknown[] = [change.account_id, change.revision === null ? null : change.revision.toString(), change.deleted];
            const sets = keys.map(key => { params.push(values[key]); return `${columns[key]}=$${params.length}`; });
            if (!current) {
                await client.query(`INSERT INTO ${ns}client_accounts(account_id,revision,deleted${keys.map(k => ',' + columns[k]).join('')})
                    VALUES($1,$2::bigint,$3${keys.map((_, i) => `,$${i + 4}`).join('')})`, params);
                await this.afterApply(client, change.account_id);
                return 'accepted';
            }
            await client.query(`UPDATE ${ns}client_accounts SET revision=coalesce($2::bigint,revision),deleted=$3,updated_at=clock_timestamp()
                ${sets.length ? ',' + sets.join(',') : ''} WHERE account_id=$1`, params);
            await this.afterApply(client, change.account_id);
            return 'accepted';
        });
    }
    /** A changed summary asks for a fresh full read; a removed account drops its copied data. */
    private async afterApply(client: { query: (sql: string, values: unknown[]) => Promise<unknown> }, accountId: string) {
        await client.query(`UPDATE ${ns}client_accounts SET detail=NULL,synced_at=NULL,sync_requested_at=NULL,sync_error=NULL WHERE account_id=$1 AND deleted`, [accountId]);
        await client.query(this.requestSql, [accountId]);
    }
    private readonly requestSql = `UPDATE ${ns}client_accounts SET sync_requested_at=clock_timestamp(),sync_attempts=0,sync_error=NULL,
        sync_next_at=greatest(clock_timestamp(),coalesce(synced_at,'-infinity')+interval '30 seconds') WHERE account_id=$1 AND NOT deleted`;
    async requestSync(accountId: string) {
        await this.db.transaction(async client => {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ['client-account:' + accountId]);
            await client.query(`INSERT INTO ${ns}client_accounts(account_id) VALUES($1) ON CONFLICT DO NOTHING`, [accountId]);
            await client.query(this.requestSql, [accountId]);
        });
    }
    async claimSync(limit: number) {
        const { rows } = await this.db.query<{ account_id: string; claimed_at: string }>(`WITH due AS (
                SELECT account_id FROM ${ns}client_accounts WHERE NOT deleted AND sync_requested_at IS NOT NULL
                    AND (synced_at IS NULL OR synced_at < sync_requested_at) AND sync_next_at <= clock_timestamp()
                ORDER BY sync_next_at LIMIT $1 FOR UPDATE SKIP LOCKED)
            UPDATE ${ns}client_accounts c SET sync_next_at=clock_timestamp()+interval '60 seconds'
            FROM due WHERE c.account_id=due.account_id RETURNING c.account_id,statement_timestamp()::text AS claimed_at`, [limit]);
        return rows;
    }
    async saveData(accountId: string, claimedAt: string, data: UserData, d: UserSummaryDerived) {
        await this.db.query(`UPDATE ${ns}client_accounts SET detail=$3::jsonb,synced_at=$2::timestamptz,sync_attempts=0,sync_error=NULL,
                sync_next_at=clock_timestamp(),updated_at=clock_timestamp(),
                tenant_id=coalesce($4,tenant_id),upstream_user_id=coalesce($5,upstream_user_id),display_name=coalesce($6,display_name),
                status=coalesce($7,status),registration_source=coalesce($8,registration_source),created_at=coalesce($9::timestamptz,created_at)
            WHERE account_id=$1 AND NOT deleted`,
            [accountId, claimedAt, JSON.stringify(data), d.tenant_id, d.upstream_user_id, d.display_name, d.status, d.registration_source, d.created_at]);
    }
    async failSync(accountId: string, message: string, retry: boolean) {
        await this.db.query(`UPDATE ${ns}client_accounts SET sync_attempts=sync_attempts+1,sync_error=$2,
                sync_requested_at=CASE WHEN $3 THEN sync_requested_at ELSE NULL END,
                sync_next_at=clock_timestamp()+least(interval '1 hour',interval '30 seconds'*power(2,least(sync_attempts,7)))
            WHERE account_id=$1 AND NOT deleted`, [accountId, message, retry]);
    }
    async requeueStale(hours: number, limit: number) {
        const { rowCount } = await this.db.query(`UPDATE ${ns}client_accounts SET sync_requested_at=clock_timestamp(),sync_next_at=clock_timestamp()
            WHERE account_id IN (SELECT account_id FROM ${ns}client_accounts WHERE NOT deleted AND synced_at IS NOT NULL
                AND synced_at < clock_timestamp()-make_interval(hours=>$1) AND (sync_requested_at IS NULL OR sync_requested_at<=synced_at)
                ORDER BY synced_at LIMIT $2 FOR UPDATE SKIP LOCKED)`, [hours, limit]);
        return rowCount ?? 0;
    }
    async get(accountId: string) {
        const { rows: [row] } = await this.db.query<UserSummaryDetail>(`SELECT ${summaryColumns},detail FROM ${ns}client_accounts
            WHERE account_id=$1 AND NOT deleted`, [accountId]);
        return row;
    }
    async search(query: UserSummarySearch) {
        const { rows } = await this.db.query<UserSummaryRow>(`SELECT ${summaryColumns},first_seen_at::text AS page_at
            FROM ${ns}client_accounts
            WHERE NOT deleted AND ($1::text IS NULL OR tenant_id=$1) AND ($2::text='' OR status=$2)
                AND ($3::text='' OR account_id ILIKE $3 OR display_name ILIKE $3 OR upstream_user_id ILIKE $3)
                AND ($4::text IS NULL OR (first_seen_at,account_id)<($4::timestamptz,$5::text))
            ORDER BY first_seen_at DESC,account_id DESC LIMIT $6`,
            [query.tenant, query.status, query.text ? like(query.text) : '', query.after?.at ?? null, query.after?.id ?? null, query.limit]);
        return rows;
    }
}
