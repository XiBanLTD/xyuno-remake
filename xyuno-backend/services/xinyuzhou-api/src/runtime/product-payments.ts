import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ProductContext } from '../api/product/service.js';
import { legacyAsync } from '../api/failures.js';
import { requireValue } from '../business/rules.js';
import { pagination } from '../business/product/query.js';
import { productQuery } from '../api/product/query.js';
import type { PayAccount } from '../business/ports/payments.js';
import type { PaymentRuntime } from './payments.js';
type Connection = Database | PoolClient;
interface PaymentHost { payments?: PaymentRuntime | null }
const runtime = (host: PaymentHost) => { requireValue(host.payments, 'payment_unavailable', '支付服务未配置。', 'unavailable'); return host.payments; };
const payer = (account: ProductContext['account']) => account as unknown as PayAccount;
function listing(query: URLSearchParams) {
    const { limit } = pagination(productQuery(query)), offset = Number(query.get('cursor') || 0);
    const status = query.get('status');
    requireValue(Number.isSafeInteger(offset) && offset >= 0 && (status === null || status === 'paid'), 'invalid_pagination', '无效分页。');
    return { limit, offset, paid: status === 'paid' };
}
/** Product routes of real payments. They run on the request's own connection, inside the product dispatch's transaction. */
export const paymentMethods = {
    paymentPacks(this: PaymentHost, client: Connection, { account }: ProductContext) {
        const p = runtime(this);
        return legacyAsync(() => p.service.catalog(p.unit.scopeFor(client), payer(account), false));
    },
    paymentMemberships(this: PaymentHost, client: Connection, { account }: ProductContext) {
        const p = runtime(this);
        return legacyAsync(() => p.service.catalog(p.unit.scopeFor(client), payer(account), true));
    },
    paymentOrders(this: PaymentHost, client: Connection, ctx: ProductContext) { return orders(this, client, ctx, false); },
    paymentMembershipOrders(this: PaymentHost, client: Connection, ctx: ProductContext) { return orders(this, client, ctx, true); },
    paymentOrder(this: PaymentHost, client: Connection, { account, params }: ProductContext) {
        const p = runtime(this);
        return legacyAsync(() => p.service.read(p.unit.scopeFor(client), account.id, params[0]));
    },
};
function orders(host: PaymentHost, client: Connection, { account, method, body, query }: ProductContext, membership: boolean) {
    const p = runtime(host), scope = p.unit.scopeFor(client);
    return legacyAsync(async () => {
        if (method === 'POST') return p.service.createOrder(scope, payer(account), body, membership);
        const { limit, offset, paid } = listing(query);
        const { total, items } = await p.service.list(scope, account.id, { kind: membership ? 'membership' : 'credits', paid, limit, offset });
        return { total, items: items.slice(0, limit), next_cursor: items.length > limit ? String(offset + limit) : null };
    });
}
