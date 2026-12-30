import type { PayAccount, PayOrder, PaymentScope } from './payments.js';
export type AppleEnvironment = 'Sandbox' | 'Production';
export interface AppleOrderRow {
    order_id: string; token: string; bundle_id: string; environment: AppleEnvironment; product_id: string; source_digest: Buffer; expires_at: Date;
    transaction_id: string | null; original_transaction_id: string | null; storefront: string | null; currency: string | null; price: string | null;
    purchased_at: Date | null; received_at: Date | null; delivered_at: Date | null; revoked_at: Date | null; revocation_reason: number | null;
    tx_environment: AppleEnvironment | null; review: string | null; checked_at: Date | null; failures: number;
    /** The database's clock at the time the row was read, and what it implies. */
    expired: boolean;
}
/** Account, order and Apple row locked in that order, with the digest the order has now. */
export interface AppleLocked { account: PayAccount; order: PayOrder; apple: AppleOrderRow; digest: Buffer }
export interface AppleOffer { tenant_id: string; sku: string; revision: number; apple_product_id: string; enabled: boolean; updated_by: string; created_at: string }
export interface RecordedTransaction {
    transactionId: string; originalTransactionId: string | null; storefront: string | null; currency: string | null; price: number | null; purchasedAtMs: number | null; environment: AppleEnvironment;
}
export interface AppleOrderView { order: PayOrder; apple: AppleOrderRow }
export interface AppleRepository {
    ownerOf(orderId: string): Promise<string | undefined>;
    /** Locks account, order and Apple row (in that order) of an Apple order; undefined for any other order. */
    lock(orderId: string): Promise<AppleLocked | undefined>;
    /** The current Apple mapping of every offer of this tenant (its own, else the global one). */
    offers(tenant: string): Promise<AppleOffer[]>;
    offer(tenant: string, sku: string): Promise<AppleOffer | undefined>;
    allOffers(tenant: string | null): Promise<AppleOffer[]>;
    /** Serializes publication of one mapping and returns the tenant's own latest revision of it. */
    lockOffer(tenant: string, sku: string): Promise<AppleOffer | undefined>;
    saveOffer(offer: Omit<AppleOffer, 'created_at'>): Promise<void>;
    /** An order of this product that may still be paid with its original purchase: no transaction, not delivered or held, not expired. */
    reusable(accountId: string, sku: string): Promise<{ id: string; revision: number } | undefined>;
    insertOrder(input: { id: string; accountId: string; sku: string; snapshot: unknown; token: string; bundleId: string; environment: AppleEnvironment; productId: string; ttlSeconds: number }): Promise<boolean>;
    transactionOwner(transactionId: string): Promise<string | undefined>;
    /** A transaction-scoped lock on one Apple transaction id, so two first claims queue instead of racing. */
    lockTransaction(transactionId: string): Promise<void>;
    record(orderId: string, tx: RecordedTransaction): Promise<void>;
    /** Keeps an earlier reason; returns the one now stored. */
    hold(orderId: string, reason: string): Promise<string>;
    /** Holds every order named, in order-ID order. */
    holdAll(orderIds: string[], reason: string): Promise<void>;
    markDelivered(orderId: string): Promise<void>;
    markRevoked(orderId: string, at: Date | null, reason: number | null): Promise<void>;
    notification(id: string): Promise<{ outcome: string; transaction_id: string | null; order_id: string | null } | undefined>;
    insertNotification(input: { id: string; type: string; subtype: string | null; transactionId: string | null; orderId: string | null; signedAt: Date; outcome: string }): Promise<boolean>;
    view(accountId: string, orderId: string): Promise<AppleOrderView | undefined>;
    /** Orders with a recorded transaction that no one has delivered, held or revoked yet. */
    unfinished(limit: number): Promise<string[]>;
    touch(orderId: string, failed: boolean): Promise<void>;
    watermark(environment: AppleEnvironment): Promise<Date | undefined>;
    setWatermark(environment: AppleEnvironment, until: Date): Promise<void>;
    unsettled(accountId: string): Promise<boolean>;
}
export interface AppleScope extends PaymentScope { apple: AppleRepository }
export interface AppleUnit {
    transaction<T>(run: (scope: AppleScope) => Promise<T>, options?: { signal?: AbortSignal }): Promise<T>;
}
