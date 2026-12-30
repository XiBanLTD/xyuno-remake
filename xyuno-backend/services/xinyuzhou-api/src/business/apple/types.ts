/** What the Apple channel needs from its configuration. The infrastructure reads it from the environment and the files it names. */
import type { AppleEnvironment } from '../ports/apple.js';
export type { AppleEnvironment };
export interface AppleConfig {
    readonly bundleId: string;
    readonly environment: AppleEnvironment;
    readonly issuerId: string;
    readonly keyId: string;
    readonly privateKeyFile: string;
    /** SHA-256 of the pinned Apple root certificate (hex). */
    readonly rootFingerprint: string;
    readonly rootPem: string;
    readonly orderTtlSeconds: number;
    readonly newOrders: boolean;
    /** Accounts whose Sandbox purchases a Production server delivers (App Review, TestFlight). */
    readonly reviewAccounts: readonly string[];
}
/** A verified StoreKit transaction (`JWSTransactionDecodedPayload`), reduced to what the order checks use. */
export interface AppleTransaction {
    transactionId?: unknown; originalTransactionId?: unknown; bundleId?: unknown; productId?: unknown; type?: unknown;
    environment?: unknown; appAccountToken?: unknown; storefront?: unknown; currency?: unknown; price?: unknown;
    purchaseDate?: unknown; revocationDate?: unknown; revocationReason?: unknown;
}
