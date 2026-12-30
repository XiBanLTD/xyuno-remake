/** Batch 4 (G3): system notices. A notice without a reward is sent at once; one with a reward waits for a work order's approval. */
export type NoticeReward = 'none' | 'general' | 'timed_general' | 'membership';
export type NoticeStatus = 'sent' | 'pending' | 'approved' | 'rejected';
export interface NoticePlan { id: string; name: string; days: number }
/** What the batch froze when it was submitted; the approval executes exactly this. */
export interface NoticeEvidence {
    audience: 'all' | 'ids';
    ids: string[];
    expected: number;
    points?: number;
    plan?: NoticePlan;
    deadline?: string;
}
export interface NoticeBatch extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    account_id: string;
    title: string;
    text: string;
    reward: NoticeReward;
    evidence: NoticeEvidence;
    status: NoticeStatus;
    conclusion: 'approved' | 'rejected' | null;
    reason: string;
    reviewed_by: string | null;
    sent_count: number;
    created_at: string;
    decided_at: string | null;
}
export interface NoticeHistoryRow extends Record<string, unknown> {
    id: string;
    created_at: string;
    title: string;
    reward: NoticeReward;
    status: NoticeStatus;
    label: string;
    total: number;
    claimed: number;
}
/** The payload every recipient's event carries. It is the player's whole view of the notice. */
export interface NoticePayload {
    title: string;
    text: string;
    reward: NoticeReward;
    label: string;
    points?: number;
    plan?: NoticePlan;
    deadline?: string;
}
export interface RecipientNotice extends Record<string, unknown> {
    seq: string;
    payload: NoticePayload;
    status: NoticeStatus;
}
export interface NoticeClaim { operation_id: string; claimed_at: string }
export interface NoticeRepository {
    /** Active accounts of the tenant: all of them, or the listed ones among them. */
    audience(tenant: string, all: boolean, ids: string[]): Promise<string[]>;
    /** Tenants that have active accounts, with their counts. */
    tenants(): Promise<{ id: string; total: number }[]>;
    activeCount(tenant: string): Promise<number>;
    search(tenant: string, q: string): Promise<{ id: string; name: string | null }[]>;
    history(tenant: string): Promise<NoticeHistoryRow[]>;
    insertBatch(batch: Pick<NoticeBatch, 'id' | 'tenant_id' | 'account_id' | 'title' | 'text' | 'reward' | 'evidence' | 'status' | 'sent_count'>): Promise<void>;
    lockBatch(id: string): Promise<NoticeBatch | undefined>;
    decide(id: string, status: 'approved' | 'rejected', reason: string, reviewer: string, sent: number): Promise<void>;
    /** One event per recipient, ordered with all other events, and each recipient woken. Returns how many were written. */
    writeEvents(batch: string, tenant: string, all: boolean, ids: string[], payload: NoticePayload): Promise<number>;
    /** Locks the account row; the account's status, or undefined when it does not exist. */
    lockAccount(account: string): Promise<string | undefined>;
    lockNotice(account: string, batch: string): Promise<RecipientNotice | undefined>;
    claimOf(seq: string): Promise<NoticeClaim | undefined>;
    recordClaim(seq: string, account: string, operation: string, reward: NoticeReward): Promise<NoticeClaim>;
    /** A gift membership: the tier runs for `days` from the end of the account's current term in the same tier. The order key makes it single. */
    giftMembership(input: { id: string; account: string; key: string; tier: string; days: number; config: Record<string, unknown> }): Promise<void>;
}
export interface NoticeTier { id: string; name: string }
/** The ledger side of a claim, on the claim's own transaction. */
export interface NoticeRewards {
    benefits(): Promise<{ tiers: NoticeTier[]; timedLimit: number }>;
    credit(account: NoticeAccount, operation: string, points: number): Promise<void>;
    /** Timed general credit that is granted whole or refused when it would pass the holding limit. */
    grantTimed(account: NoticeAccount, operation: string, points: number): Promise<void>;
}
export interface NoticeAccount { id: string; tenant_id: string; upstream_user_id?: string | null }
