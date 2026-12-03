import type { AccountStatsChange, AccountSummaryChange } from '../../shared/ingest.js';
export type SummaryOutcome = 'accepted' | 'duplicate' | 'stale';
/** never: no sync was ever requested; pending: waiting or retrying; failed: last attempt failed; synced: local data is current. */
export type SyncState = 'never' | 'pending' | 'failed' | 'synced';
export type UserData = Record<string, unknown>;
/** One account as Business knows it: pushed summary, pushed statistics, and the sync state of the full copy. */
export interface AccountRow {
    account_id: string; tenant_id: string | null; upstream_user_id: string | null; display_name: string | null;
    status: string | null; registration_source: string | null; created_at: Date | null; last_login_at: Date | null;
    xiaohongshu_id: string | null; is_beta: boolean | null; suspension_reason: string | null; account_revision: number | null;
    email: string | null; phone: string | null;
    local_seed?: {synthetic:true;batch:string|null}|null;
    /** bigint columns are strings so large values keep their precision. */
    online_ms: string | null; last_active_at: Date | null; used_data_bytes: string | null; stats_at: Date | null;
    first_seen_at: Date; updated_at: Date; revision: string | null;
    synced_at: Date | null; sync_state: SyncState; sync_error: string | null;
}
export interface AccountDetail extends AccountRow { detail: UserData | null }
export type AccountSortField = 'created_at' | 'name' | 'online_ms' | 'last_active_at' | 'used_data_bytes' | 'is_beta' | 'product_status' | 'registration_source';
export interface AccountFilters {
    tenant: string | null; statuses: string[]; text: string; beta: boolean | null; sources: string[]; missing: boolean;
}
export interface AccountOrder { field: AccountSortField; direction: 'asc' | 'desc' }
export interface AccountListQuery {
    filters: AccountFilters; order: AccountOrder; limit: number; offset: number;
    /** Keyset position: the sort value as text (null for an unknown value) and the account ID. */
    after?: { value: string | null; id: string };
}
export interface AccountOnline { online: number | null; stats_at: Date | null }
export interface UserSummaryStore {
    apply(change: AccountSummaryChange): Promise<SummaryOutcome>;
    applyStats(change: AccountStatsChange): Promise<SummaryOutcome>;
    list(query: AccountListQuery): Promise<(AccountRow & { order_value: string | null })[]>;
    count(filters: AccountFilters): Promise<number>;
    online(tenant: string | null): Promise<AccountOnline>;
    export(filters: AccountFilters, limit: number): Promise<AccountRow[]>;
    get(accountId: string): Promise<AccountDetail | undefined>;
    /** Marks the account for a fresh read; creates the row when only a command has named the account so far. */
    requestSync(accountId: string, urgent?: boolean): Promise<void>;
    /** Takes up to `limit` due accounts and leases them for a minute; `claimedAt` is when the read started. */
    claimSync(limit: number): Promise<{ account_id: string; claimed_at: string }[]>;
    /** Takes one pending account now, ignoring its schedule. */
    claimSyncOne(accountId: string): Promise<{ account_id: string; claimed_at: string } | undefined>;
    saveData(accountId: string, claimedAt: string, data: UserData, derived: UserSummaryDerived): Promise<void>;
    failSync(accountId: string, message: string, retry: boolean): Promise<void>;
    /** Re-queues accounts last read before `hours` ago so activity fields do not age without a summary post. */
    requeueStale(hours: number, limit: number): Promise<number>;
}
/** Summary columns taken from the full data; a value the data does not carry leaves the stored one. */
export interface UserSummaryDerived {
    tenant_id: string | null; upstream_user_id: string | null; display_name: string | null; status: string | null;
    registration_source: string | null; created_at: string | null; xiaohongshu_id: string | null; is_beta: boolean | null;
    suspension_reason: string | null; account_revision: number | null; email: string | null; phone: string | null;
}
