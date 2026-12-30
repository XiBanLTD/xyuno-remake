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
/** The browser asks for the Alipay desktop page by name; any other caller is not offered Alipay at all. */
const desktopOf = (query: URLSearchParams) => query.get('client') === 'h5' && query.get('alipay_page') === '1' && query.getAll('client').length === 1 && query.getAll('alipay_page').length === 1;
/** Product routes of real payments. They run on the request's own connection, inside the product dispatch's transaction. */
export const paymentMethods = {
    paymentPacks(this: PaymentHost, client: Connection, { account, query }: ProductContext) {
        const p = runtime(this);
        return legacyAsync(() => p.service.catalog(p.unit.scopeFor(client), payer(account), false, { desktop: desktopOf(query), web: query.get('client') === 'h5' }));
    },
    paymentMemberships(this: PaymentHost, client: Connection, { account, query }: ProductContext) {
        const p = runtime(this);
        return legacyAsync(() => p.service.catalog(p.unit.scopeFor(client), payer(account), true, { desktop: desktopOf(query), web: query.get('client') === 'h5' }));
    },
    paymentOrders(this: PaymentHost, client: Connection, ctx: ProductContext) { return orders(this, client, ctx, false); },
    paymentMembershipOrders(this: PaymentHost, client: Connection, ctx: ProductContext) { return orders(this, client, ctx, true); },
    paymentOrder(this: PaymentHost, client: Connection, { account, params }: ProductContext) {
        const p = runtime(this);
        return legacyAsync(() => p.service.read(p.unit.scopeFor(client), account.id, params[0]));
    },
};
/** The player's history window and the first-recharge record, for the account's real payment orders. */
export function windowQuery(query: URLSearchParams) {
    const { limit } = pagination(productQuery(query)), offset = Number(query.get('cursor') || 0), window = Number(query.get('window') || 0), status = query.get('status');
    requireValue(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(window) && window >= 0 && window < 200 && (status === null || status === 'paid'), 'invalid_pagination', '无效日期或分页。');
    return { limit, offset, window, paid: status === 'paid' };
}
function orders(host: PaymentHost, client: Connection, { account, method, body, query }: ProductContext, membership: boolean) {
    const p = runtime(host), scope = p.unit.scopeFor(client);
    return legacyAsync(async () => {
        if (method === 'POST') return p.service.createOrder(scope, payer(account), body, membership, { desktop: desktopOf(query) });
        const { limit, offset, paid } = listing(query);
        const { total, items } = await p.service.list(scope, account.id, { kind: membership ? 'membership' : 'credits', paid, limit, offset });
        return { total, items: items.slice(0, limit), next_cursor: items.length > limit ? String(offset + limit) : null };
    });
}
