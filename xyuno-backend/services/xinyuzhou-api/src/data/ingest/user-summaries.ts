import type { Database } from '../database.js';
import { accountSummaryFields, type AccountStatsChange, type AccountSummaryChange, type AccountSummaryField } from '../../shared/ingest.js';
import type { AccountDetail, AccountFilters, AccountListQuery, AccountOnline, AccountRow, AccountSortField, SummaryOutcome, UserData,
    UserSummaryDerived, UserSummaryStore } from '../../business/ports/user-summaries.js';
import type { AccountDiscoveryStore, DiscoveredAccount } from '../../business/ports/account-discovery.js';
const ns = 'business_archive.';
// sync_state is derived from the request and read times, never stored.
const syncState = `CASE WHEN sync_error IS NOT NULL THEN 'failed'
    WHEN sync_requested_at IS NOT NULL AND (synced_at IS NULL OR synced_at < sync_requested_at) THEN 'pending'
    WHEN synced_at IS NOT NULL THEN 'synced' ELSE 'never' END`;
const columns = `account_id,tenant_id,upstream_user_id,display_name,status,registration_source,created_at,last_login_at,
    xiaohongshu_id,is_beta,suspension_reason,account_revision,email,phone,online_ms::text AS online_ms,last_active_at,
    used_data_bytes::text AS used_data_bytes,stats_at,first_seen_at,updated_at,revision::text AS revision,
    synced_at,${syncState} AS sync_state,sync_error`;
// Sort keys and their SQL types come from this fixed table, never from the request.
const keys: Record<AccountSortField, { sql: string; type: string }> = {
    created_at: { sql: 'created_at', type: 'timestamptz' },
    name: { sql: "coalesce(nullif(display_name,''),account_id)", type: 'text' },
    // Qualified so ORDER BY uses the bigint column, not the same-named text output column.
    online_ms: { sql: 'client_accounts.online_ms', type: 'bigint' },
    last_active_at: { sql: 'last_active_at', type: 'timestamptz' },
    used_data_bytes: { sql: 'client_accounts.used_data_bytes', type: 'bigint' },
    is_beta: { sql: 'coalesce(is_beta,false)', type: 'boolean' },
    product_status: { sql: 'status', type: 'text' },
    registration_source: { sql: 'registration_source', type: 'text' },
};
const statsColumns = ['online_ms', 'last_active_at', 'used_data_bytes'] as const;
/** WHERE clause over the non-deleted accounts of the filters; values are appended to `params`. */
function where(f: AccountFilters, params: unknown[]) {
    const add = (value: unknown) => { params.push(value); return '$' + params.length; };
    const parts = ['NOT deleted'];
    if (f.tenant !== null) parts.push(`tenant_id=${add(f.tenant)}`);
    if (f.statuses.length) parts.push(`status=ANY(${add(f.statuses)}::text[])`);
    if (f.sources.length) parts.push(`coalesce(nullif(registration_source,''),'unknown')=ANY(${add(f.sources)}::text[])`);
    if (f.beta !== null) parts.push(`coalesce(is_beta,false)=${add(f.beta)}`);
    if (f.missing) parts.push(`coalesce(xiaohongshu_id,'')=''`);
    // A literal, case-insensitive "contains" over the identifying fields, as the Client list does.
    if (f.text) parts.push(`strpos(lower(concat_ws(' ',xiaohongshu_id,display_name,account_id,upstream_user_id)),lower(${add(f.text)}))>0`);
    return parts.join(' AND ');
}
export class PgUserSummaryStore implements UserSummaryStore, AccountDiscoveryStore {
    constructor(private readonly db: Database) {}
    async discoveryCursor(source: string) {
        const { rows: [row] } = await this.db.query<{ cursor: string }>(`SELECT cursor FROM ${ns}account_discovery WHERE source=$1`, [source]);
        return row?.cursor || '';
    }
    async saveDiscoveryCursor(source: string, cursor: string) {
        await this.db.query(`INSERT INTO ${ns}account_discovery(source,cursor) VALUES($1,$2) ON CONFLICT(source) DO UPDATE SET cursor=excluded.cursor,updated_at=clock_timestamp()`, [source,cursor]);
    }
    async observeAccount(account: DiscoveredAccount) {
        await this.db.transaction(async client => {
            await client.query(`INSERT INTO ${ns}client_accounts(account_id) VALUES($1) ON CONFLICT(account_id) DO NOTHING`, [account.id]);
            // Do not repeatedly postpone an existing pending read. Explicit ingest tombstones stay authoritative.
            await client.query(`UPDATE ${ns}client_accounts SET sync_requested_at=clock_timestamp(),sync_next_at=clock_timestamp(),sync_attempts=0,sync_error=NULL
                WHERE account_id=$1 AND NOT deleted AND (sync_requested_at IS NULL OR sync_requested_at<=synced_at)
                AND (synced_at IS NULL OR synced_at<clock_timestamp()-interval '24 hours'
                    OR account_revision IS DISTINCT FROM $2::integer OR status IS DISTINCT FROM $3::text
                    OR display_name IS DISTINCT FROM $4::text)
                `, [account.id,account.revision,account.product_status,account.display && typeof account.display === 'object' ? (account.display as Record<string, unknown>).name ?? null : null]);
        });
    }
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
            const fields = Object.keys(values) as AccountSummaryField[];
            const params: unknown[] = [change.account_id, change.revision === null ? null : change.revision.toString(), change.deleted];
            const sets = fields.map(field => { params.push(values[field]); return `${field}=$${params.length}`; });
            if (change.deleted) sets.push('online_ms=NULL', 'last_active_at=NULL', 'used_data_bytes=NULL', 'stats_revision=NULL', 'stats_at=NULL');
            if (!current) {
                await client.query(`INSERT INTO ${ns}client_accounts(account_id,revision,deleted${fields.map(f => ',' + f).join('')})
                    VALUES($1,$2::bigint,$3${fields.map((_, i) => `,$${i + 4}`).join('')})`, params);
            } else {
                await client.query(`UPDATE ${ns}client_accounts SET revision=coalesce($2::bigint,revision),deleted=$3,updated_at=clock_timestamp()
                    ${sets.length ? ',' + sets.join(',') : ''} WHERE account_id=$1`, params);
            }
            await client.query(`UPDATE ${ns}client_accounts SET detail=NULL,synced_at=NULL,sync_requested_at=NULL,sync_error=NULL WHERE account_id=$1 AND deleted`, [change.account_id]);
            await client.query(this.requestSql, [change.account_id]);
            return 'accepted';
        });
    }
    /** Statistics may arrive before the summary; they then create a row that only carries the ID. */
    applyStats(change: AccountStatsChange): Promise<SummaryOutcome> {
        return this.db.transaction(async client => {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ['client-account:' + change.account_id]);
            await client.query(`INSERT INTO ${ns}client_accounts(account_id) VALUES($1) ON CONFLICT DO NOTHING`, [change.account_id]);
            const { rows: [current] } = await client.query<{ stats_revision: string | null; deleted: boolean }>(
                `SELECT stats_revision::text,deleted FROM ${ns}client_accounts WHERE account_id=$1 FOR UPDATE`, [change.account_id]);
            if (current.deleted) return 'stale';
            if (current.stats_revision !== null) {
                const stored = BigInt(current.stats_revision);
                if (change.revision === stored) return 'duplicate';
                if (change.revision < stored) return 'stale';
            }
            const params: unknown[] = [change.account_id, change.revision.toString()];
            const sets = statsColumns.filter(field => Object.hasOwn(change.values, field)).map(field => { params.push(change.values[field]); return `${field}=$${params.length}`; });
            await client.query(`UPDATE ${ns}client_accounts SET stats_revision=$2::bigint,stats_at=clock_timestamp()
                ${sets.length ? ',' + sets.join(',') : ''} WHERE account_id=$1`, params);
            return 'accepted';
        });
    }
    private readonly requestSql = `UPDATE ${ns}client_accounts SET sync_requested_at=clock_timestamp(),sync_attempts=0,sync_error=NULL,
        sync_next_at=greatest(clock_timestamp(),coalesce(synced_at,'-infinity')+interval '30 seconds') WHERE account_id=$1 AND NOT deleted`;
    private readonly urgentSql = `UPDATE ${ns}client_accounts SET sync_requested_at=clock_timestamp(),sync_attempts=0,sync_error=NULL,
        sync_next_at=clock_timestamp() WHERE account_id=$1 AND NOT deleted`;
    async requestSync(accountId: string, urgent = false) {
        await this.db.transaction(async client => {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ['client-account:' + accountId]);
            await client.query(`INSERT INTO ${ns}client_accounts(account_id) VALUES($1) ON CONFLICT DO NOTHING`, [accountId]);
            await client.query(urgent ? this.urgentSql : this.requestSql, [accountId]);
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
    async claimSyncOne(accountId: string) {
        const { rows: [row] } = await this.db.query<{ account_id: string; claimed_at: string }>(`WITH due AS (
                SELECT account_id FROM ${ns}client_accounts WHERE account_id=$1 AND NOT deleted AND sync_requested_at IS NOT NULL
                    AND (synced_at IS NULL OR synced_at < sync_requested_at) FOR UPDATE SKIP LOCKED)
            UPDATE ${ns}client_accounts c SET sync_next_at=clock_timestamp()+interval '60 seconds'
            FROM due WHERE c.account_id=due.account_id RETURNING c.account_id,statement_timestamp()::text AS claimed_at`, [accountId]);
        return row;
    }
    async saveData(accountId: string, claimedAt: string, data: UserData, d: UserSummaryDerived) {
        await this.db.query(`UPDATE ${ns}client_accounts SET detail=$3::jsonb,synced_at=$2::timestamptz,sync_attempts=0,sync_error=NULL,
                sync_next_at=clock_timestamp(),updated_at=clock_timestamp(),
                tenant_id=coalesce($4,tenant_id),upstream_user_id=coalesce($5,upstream_user_id),display_name=$6,
                status=coalesce($7,status),registration_source=$8,created_at=coalesce($9::timestamptz,created_at),
                xiaohongshu_id=$10,is_beta=coalesce($11,is_beta),suspension_reason=$12,
                account_revision=coalesce($13,account_revision),email=$14,phone=$15
            WHERE account_id=$1 AND NOT deleted AND (synced_at IS NULL OR synced_at<=$2::timestamptz)
                AND (sync_requested_at IS NULL OR sync_requested_at<=$2::timestamptz)
                AND ($13::integer IS NULL OR account_revision IS NULL OR account_revision<=$13::integer)`,
            [accountId, claimedAt, JSON.stringify(data), d.tenant_id, d.upstream_user_id, d.display_name, d.status, d.registration_source,
                d.created_at, d.xiaohongshu_id, d.is_beta, d.suspension_reason, d.account_revision, d.email, d.phone]);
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
        const { rows: [row] } = await this.db.query<AccountDetail>(`SELECT ${columns},detail FROM ${ns}client_accounts
            WHERE account_id=$1 AND NOT deleted`, [accountId]);
        return row;
    }
    async list(query: AccountListQuery) {
        const params: unknown[] = [], filter = where(query.filters, params);
        const key = keys[query.order.field], dir = query.order.direction === 'asc' ? 'ASC' : 'DESC', cmp = query.order.direction === 'asc' ? '>' : '<';
        let seek = 'true';
        if (query.after) {
            params.push(query.after.id);
            const id = '$' + params.length;
            if (query.after.value === null) seek = `(${key.sql}) IS NULL AND account_id ${cmp} ${id}`;
            else { params.push(query.after.value); seek = `(${key.sql}) IS NULL OR ((${key.sql}),account_id) ${cmp} ($${params.length}::${key.type},${id})`; }
        }
        params.push(query.limit, query.offset);
        const { rows } = await this.db.query<AccountRow & { order_value: string | null }>(`SELECT ${columns},CASE WHEN detail#>'{display,local_seed,synthetic}'='true'::jsonb THEN jsonb_build_object('synthetic',true,'batch',detail#>>'{display,local_seed,batch}') ELSE NULL END AS local_seed,(${key.sql})::text AS order_value
            FROM ${ns}client_accounts WHERE ${filter} AND (${seek})
            ORDER BY (${key.sql}) ${dir} NULLS LAST,account_id ${dir} LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
        return rows;
    }
    async count(filters: AccountFilters) {
        const params: unknown[] = [];
        const { rows: [row] } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${ns}client_accounts WHERE ${where(filters, params)}`, params);
        return row.total;
    }
    async online(tenant: string | null): Promise<AccountOnline> {
        // Counted from the pushed activity time, so it is as fresh as the last statistics push.
        const { rows: [row] } = await this.db.query<{ online: number; with_stats: number; stats_at: Date | null }>(`SELECT
                count(*) FILTER (WHERE status='active' AND last_active_at > clock_timestamp()-interval '5 minutes')::int AS online,
                count(stats_at)::int AS with_stats,max(stats_at) AS stats_at
            FROM ${ns}client_accounts WHERE NOT deleted AND ($1::text IS NULL OR tenant_id=$1)`, [tenant]);
        return { online: row.with_stats ? row.online : null, stats_at: row.stats_at };
    }
    async export(filters: AccountFilters, limit: number) {
        const params: unknown[] = [], filter = where(filters, params);
        params.push(limit);
        const { rows } = await this.db.query<AccountRow>(`SELECT ${columns} FROM ${ns}client_accounts WHERE ${filter}
            ORDER BY created_at DESC NULLS LAST,account_id DESC LIMIT $${params.length}`, params);
        return rows;
    }
}
