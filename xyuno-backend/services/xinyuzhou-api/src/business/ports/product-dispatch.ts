import type { ProductAccount, ProductSafety } from './product-core.js';
import type { IdempotencyRepository } from './idempotency.js';
export interface ProductDispatchScope {
    idempotency: IdempotencyRepository;
    enforce(kind: string): Promise<ProductSafety>;
    migrateLibrary(): Promise<unknown>;
    invoke(safety: ProductSafety): Promise<unknown>;
    activity(): Promise<unknown>;
    presence(): Promise<unknown>;
    /** The account's newest event sequence, for the heartbeat that asked for it. */
    eventCursor(): Promise<string>;
}
export interface ProductDispatchUnit {
    read<T>(operation: (scope: ProductDispatchScope) => Promise<T>): Promise<T>;
    transaction<T>(operation: (scope: ProductDispatchScope) => Promise<T>, snapshot?: boolean): Promise<T>;
}
export interface ProductDispatchRequest {
    account: ProductAccount;
    heartbeat: boolean;
    /** The heartbeat asked for the newest event sequence (an active page that polls for notifications). */
    eventHint?: boolean;
    read: boolean;
    directRead: boolean;
    snapshot: boolean;
    library: boolean;
    accessKind: string;
    requestId: unknown;
    fingerprint: unknown;
}
