import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgCommerceRepository } from '../data/repositories/product-commerce.js';
import { CommerceService } from '../business/product/commerce.js';
import type { CommerceRepository, CommerceScope, CommerceBilling, CommerceAccount, CommerceAdminContext } from '../business/ports/product-commerce.js';
import { commerceInput, type CommerceRequest } from '../api/product/commerce-controller.js';
import { commerceRule } from '../api/product/commerce-errors.js';
import { legacyAsync } from '../api/failures.js';
import type { LegacyProductCore } from './product-core.js';
import { mapRepository } from './map-repository.js';
import type { WalletBilling } from './wallet-billing.js';
type Connection = Database | PoolClient;
type LegacyBilling = {
    [K in keyof CommerceBilling]: (account: CommerceAccount, options: Parameters<CommerceBilling[K]>[1] & {
        client: Connection;
    }) => ReturnType<CommerceBilling[K]>;
};
interface CommerceHost {
    db: Database;
    core: LegacyProductCore;
    sandboxPayments: boolean;
    billing?: (LegacyBilling & { wallets: WalletBilling }) | null;
}
const commerceKeys: Record<keyof CommerceRepository, true> = {
    catalog: true,
    orders: true,
    availableProduct: true,
    insertOrder: true,
    paymentOrder: true,
    activeBeneficiary: true,
    ownedDecoration: true,
    extendMembership: true,
    grantDecoration: true,
    insertEarning: true,
    markPaid: true,
    refundOrder: true,
    orderEarning: true,
    revokeEntitlements: true,
    cancelEarnings: true,
    markRefunded: true,
    memberships: true,
    checkins: true,
    currentDay: true,
    findCheckin: true,
    insertCheckin: true,
    lockCdk: true,
    cdkClaim: true,
    insertCdkClaim: true,
    incrementCdk: true,
    inventory: true,
    lockDecoration: true,
    unequipSlot: true,
    equip: true,
    withdrawals: true,
    insertWithdrawal: true,
    earningTotals: true,
    earnings: true,
    invitePolicy: true,
    inviter: true,
    inviteCount: true,
    invitees: true,
    findInviter: true,
    lockInviteGraph: true,
    lockInvitation: true,
    inviteCycle: true,
    bindInvitation: true,
    lockInviteReward: true,
    completedInviteTurn: true,
    markInviteReward: true,
    inviteOutstanding: true,
    insertInvitePayouts: true,
    markInvitesClaimed: true,
    activities: true,
    availableActivity: true,
    joinActivity: true,
    lockParticipation: true,
    completedActivityTurn: true,
    markActivityReward: true,
    adminProduct: true,
    approvedCreator: true,
    updateProduct: true,
    insertProduct: true,
    adminActivity: true,
    participants: true,
    updateActivity: true,
    insertActivity: true,
};
function repository(connection: Connection): CommerceRepository {
    return mapRepository<CommerceRepository>(new PgCommerceRepository(connection), commerceKeys, commerceRule);
}
function scope(host: CommerceHost, connection: Connection): CommerceScope {
    const billing = host.billing;
    return { commerce: repository(connection), billing: billing ? {
            wallet: (account, options) => commerceRule(() => billing.wallet(account, { ...options, client: connection })),
            entries: (account, options) => commerceRule(() => billing.entries(account, { ...options, client: connection })),
            credit: (account, options) => commerceRule(() => billing.credit(account, { ...options, client: connection })),
            debit: (account, options) => commerceRule(() => billing.debit(account, { ...options, client: connection })),
            dailyPlan: () => commerceRule(async () => (await billing.wallets.benefitPolicies({ client: connection })).benefits.daily_plan),
            grantTimedGeneral: (account, options) => commerceRule(() => billing.wallets.grantTimedGeneral(account, options, { client: connection })),
        } : null, core: {
            allowContact: (first, second) => commerceRule(() => host.core.allowContact(connection, first, second)),
            event: (accountId, kind, resourceId, payload) => commerceRule(() => host.core.event(connection, accountId, kind, resourceId, payload)),
            enforce: (account, options) => commerceRule(() => host.core.enforce(account, { ...options, client: connection })),
        } };
}
export const commerceMethods = {
    commerceCatalog(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).commerceCatalog(scope(this, connection), commerceInput(request))); },
    wallet(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).wallet(scope(this, connection), commerceInput(request))); },
    ledger(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).ledger(scope(this, connection), commerceInput(request))); },
    orders(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).orders(scope(this, connection), commerceInput(request))); },
    orderPay(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).orderPay(scope(this, connection), commerceInput(request))); },
    orderRefund(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).orderRefund(scope(this, connection), commerceInput(request))); },
    memberships(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).memberships(scope(this, connection), commerceInput(request))); },
    checkins(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).checkins(scope(this, connection), commerceInput(request))); },
    cdkRedeem(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).cdkRedeem(scope(this, connection), commerceInput(request))); },
    inventory(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).inventory(scope(this, connection), commerceInput(request))); },
    equip(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).equip(scope(this, connection), commerceInput(request))); },
    withdrawals(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).withdrawals(scope(this, connection), commerceInput(request))); },
    earnings(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).earnings(scope(this, connection), commerceInput(request))); },
    invite(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).invite(scope(this, connection), commerceInput(request))); },
    inviteBind(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).inviteBind(scope(this, connection), commerceInput(request))); },
    inviteClaim(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).inviteClaim(scope(this, connection), commerceInput(request))); },
    activities(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).activities(scope(this, connection), commerceInput(request))); },
    activityJoin(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).activityJoin(scope(this, connection), commerceInput(request))); },
    activityClaim(this: CommerceHost, connection: Connection, request: CommerceRequest) { return legacyAsync(() => new CommerceService(this.sandboxPayments).activityClaim(scope(this, connection), commerceInput(request))); },
    adminCatalog(this: CommerceHost, connection: Connection, request: CommerceAdminContext) { return legacyAsync(() => new CommerceService(this.sandboxPayments).adminCatalog(scope(this, connection), request)); },
    adminActivity(this: CommerceHost, connection: Connection, request: CommerceAdminContext) { return legacyAsync(() => new CommerceService(this.sandboxPayments).adminActivity(scope(this, connection), request)); },
    invitePolicy(this: CommerceHost, connection: Connection, tenant: string | undefined) { return legacyAsync(() => new CommerceService(this.sandboxPayments).invitePolicy(scope(this, connection), tenant)); },
    availableActivity(this: CommerceHost, connection: Connection, account: CommerceAccount, id: string) { return legacyAsync(() => new CommerceService(this.sandboxPayments).availableActivity(scope(this, connection), account, id)); },
};
