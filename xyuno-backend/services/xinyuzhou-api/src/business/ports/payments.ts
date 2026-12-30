import type { ChannelName, TradeType } from '../payments/channel.js';
export type { ChannelName, TradeType };
export type OrderStatus = 'pending' | 'paid' | 'refunded' | 'cancelled';
export type AttemptState = 'ready' | 'issued' | 'open' | 'closing' | 'closed' | 'received' | 'delivered';
export type ReviewKind = 'discrepancy' | 'refund_signal' | 'trade_contested' | 'apple_sandbox_unlisted';
export type Conclusion = 'verified_paid' | 'verified_unpaid' | 'refund_handled' | 'no_action';

export interface PayAccount { id: string; tenant_id: string; upstream_user_id: string | null; product_status: string }
export interface Offer {
    tenant_id: string; sku: string; revision: number; kind: 'credits' | 'membership'; name: string; amount_minor: number;
    base_points: number; first_bonus_points: number; regular_bonus_points: number; days: number | null;
    channels: ChannelName[]; enabled: boolean; updated_by: string; created_at: string;
}
/** What an order freezes about its product. Never rewritten after creation. */
export interface OfferSnapshot {
    id: string; tenant_id: string; name: string; kind: 'credits' | 'membership'; price: 0;
    config: {
        v: 'merchant'; revision: number; amount_minor: number; currency: 'CNY'; channels: ChannelName[];
        base_points?: number; first_bonus_points?: number; regular_bonus_points?: number; bonus_points?: number; points?: number; first_recharge?: boolean;
        days?: number; opening_points?: number; opening_source?: string;
        /** Apple orders only: the App Store product frozen with the order. `channels` is empty for them. */
        apple_product_id?: string;
    };
}
export interface PayOrder {
    id: string; account_id: string; product_id: string; status: OrderStatus; payment_mode: 'sandbox' | 'wechat' | 'alipay' | 'apple';
    snapshot: OfferSnapshot; created_at: string; paid_at: string | null; refunded_at: string | null;
}
export interface Attempt {
    order_id: string; channel: ChannelName; merchant: string; app_id: string; out_trade_no: string; total: number; currency: string; trade_type: TradeType;
    expires_at: Date; state: AttemptState; review: string | null; code_url: string | null; token: string | null; due_at: Date | null;
    failures: number; last_result: string | null; checked_at: Date | null; issued_at: Date | null; closed_at: Date | null; payer_hash: string | null;
    /** The database's clock when this row was read under lock, and what it implies. */
    now: Date; expired: boolean; due: boolean; recent: boolean; snapshot_matches: boolean;
}
export interface Receipt {
    order_id: string; channel: ChannelName; merchant: string; transaction_id: string; total: number; payer_total: number | null; currency: string; received_at: Date; delivered_at: Date | null;
}
export interface Locked { account: PayAccount; order: PayOrder; attempt: Attempt; receipt: Receipt | undefined }
export interface ReviewRow {
    id: string; account_id: string; order_id: string; peer_order_id: string | null; kind: ReviewKind; channel: ChannelName | 'apple';
    evidence: Record<string, unknown>; status: 'pending' | 'concluded'; conclusion: Conclusion | null; reason: string; reviewed_by: string | null; created_at: string; decided_at: string | null;
}
export type Evidence = Record<string, string | number | boolean | null>;
export interface ReceiptInput { orderId: string; channel: ChannelName; merchant: string; transactionId: string; total: number; payerTotal: number | null }
export interface OrderRowView extends PayOrder {
    attempt: Pick<Attempt, 'channel' | 'state' | 'review' | 'expires_at'> | null; receipt: Pick<Receipt, 'delivered_at' | 'payer_total' | 'total'> | undefined;
    /** Points the ledger recorded for this order, once delivered. */
    delivered_total: number | null; membership: { starts_at: string; expires_at: string } | null;
}
export interface HistoryOrder { id: string; status: OrderStatus; review: string | null; ordinary_pending: boolean; snapshot: OfferSnapshot; payment_mode: string }

export interface PaymentRepository {
    /** The database clock. Every deadline is judged by it, never by the process's. */
    now(): Promise<Date>;
    offers(tenant: string): Promise<Offer[]>;
    offer(tenant: string, sku: string): Promise<Offer | undefined>;
    /** Current revision of every offer, for the operator. */
    allOffers(tenant: string | null): Promise<Offer[]>;
    saveOffer(offer: Omit<Offer, 'created_at'>): Promise<void>;
    /** Serializes publication of one offer and returns its exact current revision for that tenant (no fallback to the global one). */
    lockOffer(tenant: string, sku: string): Promise<Offer | undefined>;
    lockActiveAccount(accountId: string): Promise<PayAccount | undefined>;
    /** Locks account, order, attempt and receipt in that order; undefined when the order is not a real payment. */
    lock(orderId: string): Promise<Locked | undefined>;
    ownerOf(orderId: string): Promise<string | undefined>;
    accountTenant(accountId: string): Promise<string | undefined>;
    attemptByNumber(channel: ChannelName, merchant: string, outTradeNo: string): Promise<string | undefined>;
    /** Every order of one product, with what is needed to decide first-recharge and protection. */
    history(accountId: string, sku: string, ignore?: string): Promise<HistoryOrder[]>;
    insertOrder(input: { id: string; accountId: string; sku: string; snapshot: OfferSnapshot; channel: ChannelName }): Promise<void>;
    insertAttempt(input: { orderId: string; channel: ChannelName; merchant: string; appId: string; outTradeNo: string; total: number; tradeType: TradeType }): Promise<void>;
    /** Holds a lease and marks that a request may have left. `create` also moves the attempt to issued. */
    claim(orderId: string, token: string, create: boolean): Promise<void>;
    markIssued(orderId: string): Promise<void>;
    schedule(orderId: string, patch: { state?: AttemptState; codeUrl?: string | null; lastResult: string; soonSeconds: number }): Promise<void>;
    release(orderId: string, token: string, dueNow: boolean): Promise<void>;
    retry(orderId: string, result: string): Promise<void>;
    setClosing(orderId: string): Promise<void>;
    closeAttempt(orderId: string, result: string): Promise<void>;
    cancelOrder(orderId: string): Promise<boolean>;
    hold(orderId: string, reason: string, result: string): Promise<void>;
    openReview(input: { id: string; accountId: string; orderId: string; peerOrderId: string | null; kind: ReviewKind; channel: ChannelName | 'apple'; evidence: Evidence }): Promise<boolean>;
    receipt(orderId: string): Promise<Receipt | undefined>;
    receiptOwner(channel: ChannelName, merchant: string, transactionId: string): Promise<string | undefined>;
    insertReceipt(input: ReceiptInput): Promise<boolean>;
    setPayerTotal(orderId: string, payerTotal: number): Promise<void>;
    markReceived(orderId: string, dueNow: boolean): Promise<void>;
    notification(channel: ChannelName, merchant: string, id: string): Promise<{ order_id: string; transaction_id: string } | undefined>;
    insertNotification(input: { channel: ChannelName; merchant: string; id: string; orderId: string; transactionId: string; status: string }): Promise<void>;
    markDelivered(orderId: string): Promise<void>;
    markPaid(orderId: string): Promise<void>;
    paidBefore(accountId: string, sku: string, orderId: string): Promise<boolean>;
    extendMembership(input: { id: string; accountId: string; orderId: string; sku: string; days: number; config: Record<string, unknown> }): Promise<void>;
    due(channel: ChannelName, merchant: string, limit: number): Promise<string[]>;
    order(accountId: string, orderId: string): Promise<OrderRowView | undefined>;
    orders(accountId: string, query: { kind: string | null; paid: boolean; limit: number; offset: number }): Promise<{ total: number; items: OrderRowView[] }>;
    /** One six-month window of the player's own history, by Beijing calendar date, newest first. */
    orderWindow(accountId: string, query: { window: number; paid: boolean; limit: number; offset: number }): Promise<{ from: string; through: string; total: number; earlier: boolean; items: OrderRowView[] }>;
    /** The order that used the account's first-recharge gift: held ones first, then the oldest whose credit really carried it. */
    firstRechargeOrder(accountId: string, sku: string | null): Promise<OrderRowView | undefined>;
    /** Membership terms that have not ended, latest end first. */
    activeMemberships(accountId: string): Promise<Array<{ sku: string; starts_at: string; expires_at: string }>>;
    reviews(accountId: string): Promise<ReviewRow[]>;
    review(id: string): Promise<ReviewRow | undefined>;
    concludeReview(id: string, input: { conclusion: Conclusion; reason: string; reviewedBy: string }): Promise<boolean>;
    unsettled(accountId: string): Promise<boolean>;
}
/** What delivery needs from the ledger, on the same connection as the order. */
export interface PaymentLedger {
    credit(account: PayAccount, input: { operationId: string; amount: number; reason: string; metadata: Record<string, unknown> }): Promise<void>;
    /** The opening gift the benefit policy currently gives a membership, frozen into the order when it is created. */
    opening(sku: string): Promise<{ points: number; source: string } | undefined>;
    /** A reward by its configured source. Returns the points actually granted; the grant is keyed and replays. */
    reward(account: PayAccount, input: { source: string; operationId: string; points: number; reason: string; metadata: Record<string, unknown> }): Promise<{ points: number }>;
    /** The published benefit plan, as far as the membership catalog shows it. */
    benefits(): Promise<{ daily_plan: boolean; opening: number; daily: number; free_rounds: number; tiers: Array<{ id: string; name: string; opening: number; daily: number; unlimited: boolean }>; sources: Record<string, { bucket: string }> }>;
}
export interface PaymentAccess { enforce(account: PayAccount): Promise<void> }
export interface PaymentScope { payments: PaymentRepository; ledger: PaymentLedger; access: PaymentAccess }
export interface PaymentUnit {
    /** One short transaction: lock_timeout 1200 ms, statement_timeout 2500 ms. `creation` uses the tighter limits of order creation. */
    transaction<T>(run: (scope: PaymentScope) => Promise<T>, options?: { signal?: AbortSignal }): Promise<T>;
}
