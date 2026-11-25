import type { AccountSummaryChange } from '../../shared/ingest.js';
export type SummaryOutcome = 'accepted' | 'duplicate' | 'stale';
export interface UserSummaryRow {
    account_id: string; tenant_id: string | null; upstream_user_id: string | null; display_name: string | null;
    status: string | null; registration_source: string | null; created_at: Date | null; last_login_at: Date | null;
    first_seen_at: Date; updated_at: Date; revision: string | null;
    synced_at: Date | null; sync_state: SyncState; sync_error: string | null;
    /** Exact first-seen instant for keyset paging; a JS Date would drop microseconds. */
    page_at: string;
}
/** never: no sync was ever requested; pending: waiting or retrying; failed: last attempt failed; synced: local data is current. */
export type SyncState = 'never' | 'pending' | 'failed' | 'synced';
export type UserData = Record<string, unknown>;
export interface UserSummaryDetail extends Omit<UserSummaryRow, 'page_at'> { detail: UserData | null }
export interface UserSummarySearch {
    tenant: string | null; text: string; status: string; limit: number; after?: { at: string; id: string };
}
export interface UserSummaryStore {
    apply(change: AccountSummaryChange): Promise<SummaryOutcome>;
    search(query: UserSummarySearch): Promise<UserSummaryRow[]>;
    get(accountId: string): Promise<UserSummaryDetail | undefined>;
    /** Marks the account for a fresh read; creates the row when only a command has named the account so far. */
    requestSync(accountId: string): Promise<void>;
    /** Takes up to `limit` due accounts and leases them for a minute; `claimedAt` is when the read started. */
    claimSync(limit: number): Promise<{ account_id: string; claimed_at: string }[]>;
    saveData(accountId: string, claimedAt: string, data: UserData, derived: UserSummaryDerived): Promise<void>;
    failSync(accountId: string, message: string, retry: boolean): Promise<void>;
    /** Re-queues accounts last read before `hours` ago so activity fields do not age without a summary post. */
    requeueStale(hours: number, limit: number): Promise<number>;
}
/** Summary columns taken from the full data; a value the data does not carry leaves the stored one. */
export interface UserSummaryDerived {
    tenant_id: string | null; upstream_user_id: string | null; display_name: string | null; status: string | null;
    registration_source: string | null; created_at: string | null;
}
