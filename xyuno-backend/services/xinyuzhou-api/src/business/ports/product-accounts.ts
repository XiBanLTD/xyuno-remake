export type AccountOrder = { field: 'created_at' | 'name' | 'used_data_bytes' | 'online_ms' | 'last_active_at' | 'is_beta' | 'product_status' | 'registration_source'; direction: 'asc' | 'desc' };
export type AccountPosition = { value: string | null; id: string };
export type AccountFilters = [
    tenant: unknown,
    status: string,
    missing: boolean,
    search: string,
    beta: boolean | null,
    sources?: string
];
export interface AccountStatus extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    product_status: string;
    xiaohongshu_id?: string | null;
    is_beta?: boolean;
}
export interface AccountListRow extends AccountStatus {
    display: {
        name?: string;
    };
    suspension_reason: string;
    registration_source: string;
    is_beta: boolean;
    created_at: Date;
    sort_time: string;
    online_ms: number;
    last_active_at: Date | null;
}
export interface OperationRow extends Record<string, unknown> {
    actor_id: string;
    action: string;
    details: unknown;
    created_at: Date;
}
export interface ActivityRow extends Record<string, unknown> {
    account_id: string;
    total_ms: string | number;
    accounted_until: Date | null;
    last_active_at: Date | null;
}
export interface VisitRow extends Record<string, unknown> {
    account_id: string;
    visit_id: string;
    sequence: number | string;
    last_seen_at: Date;
}
export type AccountRiskSource = { risk_review_id: string; audit_record_id: string; tenant_id: string };
export interface AccountRead {
    actor?: { role?: string };
    operation: 'detail' | 'summary' | 'export' | 'list';
    accountId?: string;
    tenant: unknown;
    query: {
        status: string | null;
        q: string | null;
        missing: string | null;
        sources?: string | null;
        beta?: string | null;
        before: string | null;
        limit: string | null;
        page?: string | null;
        cursor: string | null;
        sort?: string | null;
    };
}
export interface AccountWrite {
    operation: 'batch-suspend' | 'patch' | 'delete';
    accountId?: string;
    tenant: unknown;
    actor: {
        id: string;
        role?: string;
        riskSourceVerified?: boolean;
    };
    body: unknown;
}
export interface ProductAccountsRepository {
    contactDetails(accountId: string): Promise<{ phone: string | null; email: string | null; upstream_user_id: string | null }>;
    findAccount(values: [
        id: string,
        tenant: unknown
    ]): Promise<{
        rows: AccountListRow[];
    }>;
    activityDays(values: [
        id: string,
        before: string
    ]): Promise<{
        rows: {
            day: string;
            active_ms: number;
        }[];
    }>;
    recentOperations(values: [
        id: string
    ]): Promise<{
        rows: OperationRow[];
    }>;
    exportAccounts(values: AccountFilters): Promise<{
        rows: AccountListRow[];
    }>;
    listAccounts(filters: AccountFilters, order: AccountOrder, after: AccountPosition | null, limit: number, offset?: number): Promise<{
        rows: (AccountListRow & { used_data_bytes: string | null; order_value: string | null })[];
    }>;
    countAccounts(values: AccountFilters): Promise<{
        rows: {
            total: number;
        }[];
    }>;
    countOnline(values: [
        tenant: unknown
    ]): Promise<{
        rows: {
            online: number;
        }[];
    }>;
    recordOperation(values: [
        id: string,
        actorId: string,
        tenant: string,
        action: string,
        resourceId: string,
        details: string | undefined
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    updateProfile(id: string, display: Record<string, string>, xiaohongshuId?: string | null): Promise<number>;
    setContactPhone(id: string, phone: string | null): Promise<void>;
    lockEmailAddress(key: string): Promise<void>;
    emailInUse(email: string): Promise<boolean>;
    renameEmail(id: string, oldEmail: string, email: string): Promise<void>;
    setBeta(id: string, beta: boolean): Promise<void>;
    setStatus(values: [
        id: string,
        status: string,
        reason: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    markDeleted(id: string): Promise<void>;
    revokeSessions(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    removeVisits(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    startAccountSavepoint(values: [
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockAccount(values: [
        id: string,
        tenant: unknown
    ]): Promise<{
        rows: AccountStatus[];
    }>;
    releaseAccountSavepoint(values: [
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    rollbackAccountSavepoint(values: [
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockAccountForBackfill(values: [
        id: string,
        tenant: unknown
    ]): Promise<{
        rows: (AccountStatus & { revision: number })[];
    }>;
    shareAccountStatus(values: [
        id: string
    ]): Promise<{
        rows: {
            product_status: string;
        }[];
    }>;
    ensureActivity(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockActivity(values: [
        id: string
    ]): Promise<{
        rows: ActivityRow[];
    }>;
    removeExpiredVisits(values: [
        id: string,
        before: Date
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    findVisit(values: [
        id: string,
        visit: string
    ]): Promise<{
        rows: VisitRow[];
    }>;
    countVisits(values: [
        id: string
    ]): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    dayActivity(values: [
        id: string,
        day: string
    ]): Promise<{
        rows: {
            active_ms: number | string;
        }[];
    }>;
    addDayActivity(values: [
        id: string,
        day: string,
        amount: number
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    updateActivity(values: [
        id: string,
        added: number,
        credited: boolean,
        now: Date,
        active: boolean
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    upsertVisit(values: [
        id: string,
        visit: string,
        sequence: number,
        now: Date
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockXiaohongshu(value: string): Promise<void>;
    findXiaohongshu(value: string): Promise<{
        id: string;
        product_status: string;
    } | undefined>;
}
