import type { ProductQuery } from './product-query.js';
export type Empty = Record<string, unknown>;
export interface CommerceAccount extends Record<string, unknown> {
    id: string;
    tenant_id?: string;
    upstream_user_id?: string | null;
}
export interface CommerceContext {
    account: CommerceAccount;
    operation?: 'read' | 'write';
    body?: unknown;
    query?: ProductQuery;
    params: string[];
}
export interface CommerceAdminContext {
    tenant: string | null;
    body: unknown;
    resource?: string | null;
}
export interface Catalog extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    name: string;
    kind: string;
    price: string;
    config: Record<string, unknown>;
    enabled: boolean;
    beneficiary_id: string | null;
    share_bps: number;
}
export interface Order extends Record<string, unknown> {
    id: string;
    account_id: string;
    status: string;
    snapshot: Catalog;
}
export interface Earning extends Record<string, unknown> {
    id: string;
    status: string;
    amount: string;
}
export interface Entitlement extends Record<string, unknown> {
    id: string;
    config: Record<string, unknown>;
    starts_at: Date;
    expires_at: Date | null;
}
export interface Checkin extends Record<string, unknown> {
    day: Date;
    amount: string;
}
export interface Cdk extends Record<string, unknown> {
    id: string;
    enabled: boolean;
    uses: number;
    max_uses: number;
    amount: string;
    expires_at: Date | null;
}
export interface Withdrawal extends Record<string, unknown> {
    id: string;
    amount: string;
    status: string;
}
export interface InvitePolicy extends Record<string, unknown> {
    tenant_id: string | undefined;
    revision: number;
    bind_reward: string | number;
    conversation_reward: string | number;
    enabled: boolean;
}
export interface Invitation extends Record<string, unknown> {
    id?: string;
    account_id: string;
    inviter_id: string | null;
    bound_at: Date | null;
    conversation_claimed_at: Date | null;
    reward_snapshot: {
        conversation_reward?: number | string;
        bind_reward?: number | string;
    };
}
export interface InviteOutstanding extends Record<string, unknown> { id: string; stage: 'registration' | 'bind' | 'conversation'; remaining: string; bound_at: Date }
export interface Activity extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    title: string;
    description: string;
    primary_reward: string;
    secondary_reward: string;
    starts_at: Date;
    ends_at: Date | null;
    enabled: boolean;
}
export interface Participation extends Record<string, unknown> {
    id: string;
    primary_claimed: boolean;
    secondary_claimed: boolean;
    review_status: string;
    created_at: Date;
}
export interface CommerceBilling {
    wallet(account: CommerceAccount, options: object): Promise<{
        available: string | number;
        [key: string]: unknown;
    }>;
    entries(account: CommerceAccount, options: {
        limit: number;
        cursor?: string;
    }): Promise<unknown>;
    credit(account: CommerceAccount, options: {
        operationId: string;
        amount: number;
        reason: string;
        metadata?: Record<string, unknown>;
    }): Promise<unknown>;
    /** Whether the daily plan is in force; invitations bound while it is deliver their rewards by claim, as timed general credit. */
    dailyPlan(): Promise<boolean>;
    /** A timed general batch at most up to the holding limit; `granted` may be less than asked, or the call refuses when there is no room. */
    grantTimedGeneral(account: CommerceAccount, options: {
        operationId: string;
        amount: number;
        reason: string;
        metadata?: Record<string, unknown>;
    }): Promise<{ granted: number; expires_at: string }>;
    debit(account: CommerceAccount, options: {
        operationId: string;
        amount: unknown;
        reason: string;
        metadata?: Record<string, unknown>;
    }): Promise<unknown>;
}
export interface CommerceCore {
    allowContact(accountId: string, targetId: string): Promise<unknown>;
    event(accountId: string, kind: string, resourceId: string, payload: unknown): Promise<unknown>;
    enforce(account: CommerceAccount, options: {
        kind: string;
    }): Promise<unknown>;
}
export interface CommerceScope {
    commerce: CommerceRepository;
    billing: CommerceBilling | null;
    core: CommerceCore;
}
export interface CommerceRepository {
    catalog(values: [
        p1: string | undefined,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Catalog[];
    }>;
    orders(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Order[];
    }>;
    availableProduct(values: [
        p1: unknown,
        p2: string | undefined
    ]): Promise<Catalog | undefined>;
    insertOrder(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string
    ]): Promise<{
        rows: Order[];
    }>;
    paymentOrder(values: [
        p1: string,
        p2: string
    ]): Promise<Order | undefined>;
    activeBeneficiary(values: [
        p1: string
    ]): Promise<{
        id: string;
    } | undefined>;
    ownedDecoration(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    extendMembership(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: string,
        p6: number
    ]): Promise<{
        rows: Empty[];
    }>;
    grantDecoration(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: string
    ]): Promise<{
        rows: Empty[];
    }>;
    insertEarning(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number
    ]): Promise<{
        rows: Empty[];
    }>;
    markPaid(values: [
        p1: string
    ]): Promise<{
        rows: Order[];
    }>;
    refundOrder(values: [
        p1: string,
        p2: string
    ]): Promise<Order | undefined>;
    orderEarning(values: [
        p1: string
    ]): Promise<{
        rows: Earning[];
    }>;
    revokeEntitlements(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    cancelEarnings(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    markRefunded(values: [
        p1: string
    ]): Promise<{
        rows: Order[];
    }>;
    memberships(values: [
        p1: string
    ]): Promise<{
        rows: Entitlement[];
    }>;
    checkins(values: [
        p1: string,
        p2: number
    ]): Promise<{
        rows: Checkin[];
    }>;
    currentDay(values: [
    ]): Promise<{
        rows: {
            day: string;
        }[];
    }>;
    findCheckin(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Checkin[];
    }>;
    insertCheckin(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Checkin[];
    }>;
    lockCdk(values: [
        p1: string,
        p2: string | undefined
    ]): Promise<Cdk | undefined>;
    cdkClaim(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    insertCdkClaim(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    incrementCdk(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    inventory(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Entitlement[];
    }>;
    lockDecoration(values: [
        p1: string,
        p2: string
    ]): Promise<Entitlement | undefined>;
    unequipSlot(values: [
        p1: string,
        p2: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    equip(values: [
        p1: string,
        p2: unknown
    ]): Promise<{
        rows: Entitlement[];
    }>;
    withdrawals(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Withdrawal[];
    }>;
    insertWithdrawal(values: [
        p1: string,
        p2: string,
        p3: unknown
    ]): Promise<{
        rows: Withdrawal[];
    }>;
    earningTotals(values: [
        p1: string
    ]): Promise<{
        rows: {
            pending: string;
            settled: string;
            withdrawn: string;
        }[];
    }>;
    earnings(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{
        rows: Earning[];
    }>;
    invitePolicy(values: [
        p1: string | undefined
    ]): Promise<{
        rows: InvitePolicy[];
    }>;
    inviter(values: [
        p1: string
    ]): Promise<{ rows: Pick<Invitation,'inviter_id'|'bound_at'>[] }>;
    inviteCount(values: [
        p1: string
    ]): Promise<{
        rows: {
            n: number;
        }[];
    }>;
    invitees(values: [
        p1: string,
        p2: string,
        p3: number
    ]): Promise<{ rows: (Invitation & { id: string })[] }>;
    findInviter(values: [
        p1: string
    ]): Promise<CommerceAccount | undefined>;
    lockInviteGraph(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    lockInvitation(values: [
        p1: string
    ]): Promise<{
        rows: Invitation[];
    }>;
    inviteCycle(values: [
        p1: string,
        p2: string
    ]): Promise<{
        rows: Empty[];
    }>;
    bindInvitation(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string
    ]): Promise<{
        rows: Empty[];
    }>;
    lockInviteReward(values: [
        p1: string,
        p2: string
    ]): Promise<Invitation | undefined>;
    completedInviteTurn(values: [
        p1: string,
        p2: Date | null
    ]): Promise<{
        rows: Empty[];
    }>;
    markInviteReward(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    /** What the account has not been paid yet, per invited account and stage, for invitations that deliver by claim. */
    inviteOutstanding(values: [
        accountId: string,
        tenantId: string
    ]): Promise<{
        rows: InviteOutstanding[];
    }>;
    insertInvitePayouts(values: [
        beneficiary: string,
        operationId: string,
        parts: string
    ]): Promise<{
        rows: Empty[];
    }>;
    markInvitesClaimed(values: [
        inviterId: string,
        invited: string[]
    ]): Promise<{
        rows: Empty[];
    }>;
    activities(values: [
        p1: string,
        p2: string | undefined,
        p3: string,
        p4: number
    ]): Promise<{
        rows: Activity[];
    }>;
    availableActivity(values: [
        p1: string,
        p2: string | undefined
    ]): Promise<Activity | undefined>;
    joinActivity(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: unknown
    ]): Promise<{
        rows: Participation[];
    }>;
    lockParticipation(values: [
        p1: string,
        p2: string
    ]): Promise<Participation | undefined>;
    completedActivityTurn(values: [
        p1: string,
        p2: Date
    ]): Promise<{
        rows: Empty[];
    }>;
    markActivityReward(values: [
        p1: string
    ], column: 'primary_claimed' | 'secondary_claimed'): Promise<{
        rows: Participation[];
    }>;
    adminProduct(values: [
        p1: string,
        p2: string | null
    ]): Promise<Catalog | undefined>;
    approvedCreator(values: [
        p1: unknown,
        p2: string | null
    ]): Promise<{
        id: string;
    } | undefined>;
    updateProduct(values: [
        p1: string,
        p2: string,
        p3: number,
        p4: string,
        p5: boolean,
        p6: unknown,
        p7: number
    ]): Promise<{
        rows: Catalog[];
    }>;
    insertProduct(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: number,
        p6: string,
        p7: boolean,
        p8: unknown,
        p9: number
    ]): Promise<{
        rows: Catalog[];
    }>;
    adminActivity(values: [
        p1: string,
        p2: string | null
    ]): Promise<Activity | undefined>;
    participants(values: [
        p1: string
    ]): Promise<{
        rows: Empty[];
    }>;
    updateActivity(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: number,
        p5: number,
        p6: boolean,
        p7: Date,
        p8: Date | null
    ]): Promise<{
        rows: Activity[];
    }>;
    insertActivity(values: [
        p1: string,
        p2: string,
        p3: string,
        p4: string,
        p5: number,
        p6: number,
        p7: boolean,
        p8: Date,
        p9: Date | null
    ]): Promise<{
        rows: Activity[];
    }>;
}
