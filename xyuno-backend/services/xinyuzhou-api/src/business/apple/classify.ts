import type { AppleConfig, AppleTransaction } from './types.js';
import { orderToken } from './token.js';
/** Apple transaction type expected for each product kind in the order snapshot. */
const transactionTypes: Record<string, string> = { credits: 'Consumable', membership: 'Non-Renewing Subscription' };
export const SANDBOX_UNLISTED = 'apple_sandbox_unlisted';
export interface ClassifiedOrder { id: string; account_id: string; snapshot: { kind?: string; config?: { apple_product_id?: string } } }
export type Verdict =
    | { ok: true }
    | { reject: { http: 404 | 409; code: string } }
    | { review: string };
type EnvironmentDecision = { ok: true } | { review: string } | { reject: { http: 409; code: string } };
/**
 * Transaction environment against the server's. A Production server also takes Sandbox transactions (App Review,
 * TestFlight) but delivers them only for orders owned by a listed review account; any other is held for a person.
 */
export function environmentDecision(config: AppleConfig, tx: AppleTransaction, order: Pick<ClassifiedOrder, 'account_id'>): EnvironmentDecision {
    if (tx.environment === config.environment) return { ok: true };
    if (config.environment === 'Production' && tx.environment === 'Sandbox')
        return config.reviewAccounts.includes(order.account_id) ? { ok: true } : { review: SANDBOX_UNLISTED };
    return { reject: { http: 409, code: 'apple_environment_mismatch' } };
}
/**
 * A pure check of a verified transaction against its order. `accountId` is undefined for server notifications and recovery,
 * which carry no player identity. The first mismatch in this order decides the result.
 */
export function classify(tx: AppleTransaction, order: ClassifiedOrder, config: AppleConfig, accountId?: string): Verdict {
    if (accountId !== undefined && order.account_id !== accountId) return { reject: { http: 404, code: 'not_found' } };
    if (tx.bundleId !== config.bundleId) return { reject: { http: 409, code: 'apple_bundle_mismatch' } };
    const environment = environmentDecision(config, tx, order);
    if ('reject' in environment) return environment;
    const token = orderToken(order.id);
    if (!token || typeof tx.appAccountToken !== 'string' || tx.appAccountToken.toLowerCase() !== token) return { reject: { http: 404, code: 'not_found' } };
    // An unlisted Sandbox transaction is held only once it is known to name this order.
    if ('review' in environment) return environment;
    const expectedType = transactionTypes[order.snapshot?.kind ?? ''];
    if (!expectedType || tx.type !== expectedType) return { review: 'apple_type_mismatch' };
    const productId = order.snapshot?.config?.apple_product_id;
    if (typeof productId !== 'string' || tx.productId !== productId) return { review: 'apple_product_mismatch' };
    return { ok: true };
}
