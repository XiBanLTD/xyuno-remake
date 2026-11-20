import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgCommerceRepository } from '../data/repositories/product-commerce.js';
import { CommerceService } from '../business/product/commerce.js';
import type { CommerceRepository, CommerceScope, CommerceBilling, CommerceAccount, CommerceAdminContext } from '../business/ports/product-commerce.js';
import { commerceInput, type CommerceRequest } from '../api/product/commerce-controller.js';
import { commerceRule } from '../api/product/commerce-errors.js';
import { legacyAsync } from '../api/failures.js';
import type { LegacyProductCore } from './product-core.js';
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
    billing?: LegacyBilling | null;
}
function repository(connection: Connection): CommerceRepository {
    const source = new PgCommerceRepository(connection);
    return {
        catalog: (...args) => commerceRule(() => source.catalog(...args)),
        orders: (...args) => commerceRule(() => source.orders(...args)),
        availableProduct: (...args) => commerceRule(() => source.availableProduct(...args)),
        insertOrder: (...args) => commerceRule(() => source.insertOrder(...args)),
        paymentOrder: (...args) => commerceRule(() => source.paymentOrder(...args)),
        activeBeneficiary: (...args) => commerceRule(() => source.activeBeneficiary(...args)),
        ownedDecoration: (...args) => commerceRule(() => source.ownedDecoration(...args)),
        extendMembership: (...args) => commerceRule(() => source.extendMembership(...args)),
        grantDecoration: (...args) => commerceRule(() => source.grantDecoration(...args)),
        insertEarning: (...args) => commerceRule(() => source.insertEarning(...args)),
        markPaid: (...args) => commerceRule(() => source.markPaid(...args)),
        refundOrder: (...args) => commerceRule(() => source.refundOrder(...args)),
        orderEarning: (...args) => commerceRule(() => source.orderEarning(...args)),
        revokeEntitlements: (...args) => commerceRule(() => source.revokeEntitlements(...args)),
        cancelEarnings: (...args) => commerceRule(() => source.cancelEarnings(...args)),
        markRefunded: (...args) => commerceRule(() => source.markRefunded(...args)),
        memberships: (...args) => commerceRule(() => source.memberships(...args)),
        checkins: (...args) => commerceRule(() => source.checkins(...args)),
        currentDay: (...args) => commerceRule(() => source.currentDay(...args)),
        findCheckin: (...args) => commerceRule(() => source.findCheckin(...args)),
        insertCheckin: (...args) => commerceRule(() => source.insertCheckin(...args)),
        lockCdk: (...args) => commerceRule(() => source.lockCdk(...args)),
        cdkClaim: (...args) => commerceRule(() => source.cdkClaim(...args)),
        insertCdkClaim: (...args) => commerceRule(() => source.insertCdkClaim(...args)),
        incrementCdk: (...args) => commerceRule(() => source.incrementCdk(...args)),
        inventory: (...args) => commerceRule(() => source.inventory(...args)),
        lockDecoration: (...args) => commerceRule(() => source.lockDecoration(...args)),
        unequipSlot: (...args) => commerceRule(() => source.unequipSlot(...args)),
        equip: (...args) => commerceRule(() => source.equip(...args)),
        withdrawals: (...args) => commerceRule(() => source.withdrawals(...args)),
        insertWithdrawal: (...args) => commerceRule(() => source.insertWithdrawal(...args)),
        earningTotals: (...args) => commerceRule(() => source.earningTotals(...args)),
        earnings: (...args) => commerceRule(() => source.earnings(...args)),
        invitePolicy: (...args) => commerceRule(() => source.invitePolicy(...args)),
        inviter: (...args) => commerceRule(() => source.inviter(...args)),
        inviteCount: (...args) => commerceRule(() => source.inviteCount(...args)),
        invitees: (...args) => commerceRule(() => source.invitees(...args)),
        findInviter: (...args) => commerceRule(() => source.findInviter(...args)),
        lockInviteGraph: (...args) => commerceRule(() => source.lockInviteGraph(...args)),
        lockInvitation: (...args) => commerceRule(() => source.lockInvitation(...args)),
        inviteCycle: (...args) => commerceRule(() => source.inviteCycle(...args)),
        bindInvitation: (...args) => commerceRule(() => source.bindInvitation(...args)),
        lockInviteReward: (...args) => commerceRule(() => source.lockInviteReward(...args)),
        completedInviteTurn: (...args) => commerceRule(() => source.completedInviteTurn(...args)),
        markInviteReward: (...args) => commerceRule(() => source.markInviteReward(...args)),
        activities: (...args) => commerceRule(() => source.activities(...args)),
        availableActivity: (...args) => commerceRule(() => source.availableActivity(...args)),
        joinActivity: (...args) => commerceRule(() => source.joinActivity(...args)),
        lockParticipation: (...args) => commerceRule(() => source.lockParticipation(...args)),
        completedActivityTurn: (...args) => commerceRule(() => source.completedActivityTurn(...args)),
        markActivityReward: (...args) => commerceRule(() => source.markActivityReward(...args)),
        adminProduct: (...args) => commerceRule(() => source.adminProduct(...args)),
        approvedCreator: (...args) => commerceRule(() => source.approvedCreator(...args)),
        updateProduct: (...args) => commerceRule(() => source.updateProduct(...args)),
        insertProduct: (...args) => commerceRule(() => source.insertProduct(...args)),
        adminActivity: (...args) => commerceRule(() => source.adminActivity(...args)),
        participants: (...args) => commerceRule(() => source.participants(...args)),
        updateActivity: (...args) => commerceRule(() => source.updateActivity(...args)),
        insertActivity: (...args) => commerceRule(() => source.insertActivity(...args)),
    };
}
function scope(host: CommerceHost, connection: Connection): CommerceScope {
    const billing = host.billing;
    return { commerce: repository(connection), billing: billing ? {
            wallet: (account, options) => commerceRule(() => billing.wallet(account, { ...options, client: connection })),
            entries: (account, options) => commerceRule(() => billing.entries(account, { ...options, client: connection })),
            credit: (account, options) => commerceRule(() => billing.credit(account, { ...options, client: connection })),
            debit: (account, options) => commerceRule(() => billing.debit(account, { ...options, client: connection })),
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
