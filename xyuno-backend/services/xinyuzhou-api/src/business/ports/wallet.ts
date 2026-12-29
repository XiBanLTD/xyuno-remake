import type { BillingOwner } from './billing.js';
export interface PurposeRule { purpose: string; model: string; price: number; free_price: number; allow_free: boolean }
export interface PurposePolicy {
    revision: number;
    rules: PurposeRule[];
    settings: { short_memory: { charge_below: number; default_interval: number } };
    updated_by?: string;
    effective_at?: string;
}
export interface Tier { id: string; name: string; opening: number; daily: number; unlimited: boolean }
export type Overflow = 'partial' | 'reject';
export interface BenefitPolicy {
    revision: number;
    daily_plan: boolean;
    opening: number;
    daily: number;
    free_rounds: number;
    tiers: Tier[];
    rewards: { sources: Record<string, { bucket: string }>; limits: { timed: { limit: number; overflow: Overflow }; timed_general: { limit: number; overflow: Overflow } } };
    updated_by?: string;
    created_at?: string;
}
export interface TurnReserve {
    owner: BillingOwner; account: string; action: string; intent: string; operation: string; model: string;
    modelRevision: number; purposeRevision: number; price: number; freePrice: number; generalLimit: number;
    quotaDay: string | null; quotaLimit: number | null; ttlSeconds: number; requestId: string;
}
export interface LedgerQuery { limit: number; cursor: string | null; category: string; direction: string; from: string; before: string }
export interface LedgerRow {
    id: string; kind: string; category: string; reason: string; amount: number; free_amount: number; timed_amount: number; timed_general_amount: number;
    held_change: number; created_at: string; business_day: string;
    turn: { action_id: string; model: string; operation: string; price: number; free_price: number; state: string } | null;
}
export interface DueTurn { action_id: string; account_id: string; request_id: string; created_at: string }
export interface TimedView { as_of: string; available: number; held: number; next_expiry: { expires_at: string; available: number } | null }
export interface Balances {
    balance: number; held: number; available: number; free_balance: number; free_held: number; free_available: number;
    timed_free: TimedView; timed_general: TimedView;
}
/** A turn order as the ledger function returns it: money in micro-credits, times as ISO text. */
export interface OrderRow {
    action_id: string; account_id: string; operation: string; model: string; model_revision: number; purpose_revision: number;
    price: number; free_price: number; general_share: number; free_share: number; timed_share: number; timed_general_share: number;
    state: string; reason: string; created_at: string; deadline: string; decided_at?: string | null;
}
export interface GrantRow { metadata: { business_day?: string } & Record<string, unknown>; granted: number; expires_at: string; issued_at: string }
export interface CardRow extends Record<string, unknown> { card_id?: string; uses?: Record<string, unknown>[]; used_turns?: number; held_turns?: number; activity?: unknown }
export interface PaidOrderRow extends Record<string, unknown> { order_id: string; paid_at: string }
export interface WalletOutcome { ok: boolean; http?: number; code?: string; replay?: boolean; order?: OrderRow; required_general?: number; free_share?: number; granted?: number; expires_at?: string; [key: string]: unknown }
export interface WalletRepository {
    owner(accountId: string): Promise<BillingOwner | undefined>;
    latestPurposePrices(): Promise<PurposePolicy | undefined>;
    savePurposePrices(revision: number, rules: PurposeRule[], settings: PurposePolicy['settings'], actor: string): Promise<void>;
    latestBenefits(): Promise<BenefitPolicy | undefined>;
    saveBenefits(revision: number, policy: Omit<BenefitPolicy, 'revision'>, actor: string): Promise<void>;
    lock(key: string): Promise<void>;
    rewardDay(): Promise<{ day: string; resets_at: string }>;
    /** The per-model price of the gateway ledger, if the operator set one. */
    modelPrice(model: string): Promise<{ mode: string; enabled: boolean } | undefined>;
    balances(owner: BillingOwner): Promise<Balances>;
    reserve(input: TurnReserve): Promise<WalletOutcome>;
    end(action: string, outcome: 'settle' | 'release', why: string): Promise<WalletOutcome>;
    defer(action: string, seconds: number): Promise<WalletOutcome>;
    turn(action: string): Promise<OrderRow | undefined>;
    dueTurns(limit: number): Promise<DueTurn[]>;
    reconcile(batch: number): Promise<WalletOutcome>;
    sweepTimed(batch: number): Promise<WalletOutcome>;
    issueTimed(input: { owner: BillingOwner; operation: string; amount: number; reason: string; metadata: Record<string, unknown>; bucket: 'free' | 'general'; limit: number; partial: boolean; quantum: number; revision: number }): Promise<WalletOutcome>;
    adjustFree(owner: BillingOwner, operation: string, amount: number, reason: string, metadata: Record<string, unknown>): Promise<WalletOutcome>;
    freeUsed(account: string, day: string): Promise<number>;
    ledger(owner: BillingOwner, query: LedgerQuery): Promise<LedgerRow[]>;
    ledgerDays(owner: BillingOwner, query: Omit<LedgerQuery, 'cursor' | 'limit'>): Promise<{ day: string; count: number; amount: number; free_amount: number; timed_amount: number; timed_general_amount: number }[]>;
    heldOrders(account: string): Promise<OrderRow[]>;
    timedGrants(owner: BillingOwner, reason: string, limit: number): Promise<GrantRow[]>;
    turns(account: string, limit: number, cursor: string | null): Promise<OrderRow[]>;
}
/** Facts that live in the product schema; read on the caller's connection so a reward and its record commit together. */
export interface PlayerFacts {
    activeMemberships(accountId: string): Promise<string[]>;
    checkedIn(accountId: string, day: string): Promise<boolean>;
    recordCheckin(accountId: string, day: string, amount: number): Promise<void>;
    paidOrders(accountId: string, limit: number, cursor: string | null, oldest?: boolean): Promise<PaidOrderRow[]>;
    heldCards(accountId: string, limit: number, offset: number): Promise<{ rows: { card: CardRow }[]; total: number }>;
    jobStatus(accountId: string, requestId: string): Promise<string | undefined>;
    invited(accountId: string): Promise<number>;
}
export interface WalletScope { wallet: WalletRepository; facts: PlayerFacts }
export interface WalletAccount { id: string; tenant_id?: string; upstream_user_id?: string | null }
export interface WalletUnit {
    read: WalletScope;
    transaction<T>(run: (scope: WalletScope) => Promise<T>): Promise<T>;
}
