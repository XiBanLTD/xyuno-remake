import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { BillingService } from './billing.js';
import type { PayAccount, PaymentAccess, PaymentLedger } from '../business/ports/payments.js';
type Connection = Database | PoolClient;
const POINT = 1_000_000;
/** The ledger and access checks of one payment transaction, on that transaction's own connection, so delivery and its record commit together. */
export function paymentLedger(billing: BillingService, connection: Connection): PaymentLedger {
    const account = (a: PayAccount) => ({ id: a.id, tenant_id: a.tenant_id, upstream_user_id: a.upstream_user_id });
    return {
        credit: async (a, o) => { await billing.credit(account(a), { operationId: o.operationId, amount: o.amount, reason: o.reason, metadata: o.metadata, client: connection }); },
        async opening(sku) {
            const tier = (await billing.wallets.benefitPolicies({ client: connection })).benefits.tiers.find(t => t.id === sku);
            return tier && tier.opening > 0 ? { points: tier.opening, source: `${sku}:opening` } : undefined;
        },
        async benefits() {
            const { benefits } = await billing.wallets.benefitPolicies({ client: connection });
            return { daily_plan: benefits.daily_plan, opening: benefits.opening, daily: benefits.daily, free_rounds: benefits.free_rounds, tiers: benefits.tiers, sources: benefits.rewards.sources };
        },
        async reward(a, o) {
            const plan = await billing.wallets.grantReward(account(a), o, { client: connection });
            if (plan.bucket === 'general') await billing.credit(account(a), { operationId: o.operationId, amount: o.points * POINT, reason: o.reason, metadata: o.metadata, client: connection });
            return { points: o.points };
        },
    };
}
export const paymentScope = (billing: BillingService, enforce?: (account: PayAccount, connection: Connection) => Promise<unknown>) => (connection: Connection): { ledger: PaymentLedger; access: PaymentAccess } => ({
    ledger: paymentLedger(billing, connection),
    access: { enforce: async account => { await enforce?.(account, connection); } },
});
