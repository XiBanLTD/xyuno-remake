import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ProductContext } from '../api/product/service.js';
import { legacyAsync } from '../api/failures.js';
import { requireValue } from '../business/rules.js';
import { pagination } from '../business/product/query.js';
import { productQuery } from '../api/product/query.js';
import type { PayAccount } from '../business/ports/payments.js';
import type { PaymentRuntime } from './payments.js';
import type { AppleRuntime } from './apple.js';
type Connection = Database | PoolClient;
interface PaymentHost { payments?: PaymentRuntime | null; apple?: AppleRuntime | null }
const runtime = (host: PaymentHost) => { requireValue(host.payments, 'payment_unavailable', '支付服务未配置。', 'unavailable'); return host.payments; };
const payer = (account: ProductContext['account']) => account as unknown as PayAccount;
function listing(query: URLSearchParams) {
    const { limit } = pagination(productQuery(query)), offset = Number(query.get('cursor') || 0);
    const status = query.get('status');
    requireValue(Number.isSafeInteger(offset) && offset >= 0 && (status === null || status === 'paid'), 'invalid_pagination', '无效分页。');
    return { limit, offset, paid: status === 'paid' };
}
/** The iOS app asks for the App Store catalog by name; every other caller sees the merchant catalog as before. */
const iosOf = (host: PaymentHost, query: URLSearchParams) => !!host.apple && query.get('client') === 'ios' && query.getAll('client').length === 1;
/** The browser asks for the Alipay desktop page by name; any other caller is not offered Alipay at all. */
const desktopOf = (query: URLSearchParams) => query.get('client') === 'h5' && query.get('alipay_page') === '1' && query.getAll('client').length === 1 && query.getAll('alipay_page').length === 1;
/** Product routes of real payments. They run on the request's own connection, inside the product dispatch's transaction. */
export const paymentMethods = {
    paymentPacks(this: PaymentHost, client: Connection, { account, query }: ProductContext) {
        if (iosOf(this, query)) return legacyAsync(() => this.apple!.service.catalog(this.apple!.unit.scopeFor(client), payer(account), false));
        const p = runtime(this);
        return legacyAsync(() => p.service.catalog(p.unit.scopeFor(client), payer(account), false, { desktop: desktopOf(query), web: query.get('client') === 'h5' }));
    },
    paymentMemberships(this: PaymentHost, client: Connection, { account, query }: ProductContext) {
        if (iosOf(this, query)) return legacyAsync(() => this.apple!.service.catalog(this.apple!.unit.scopeFor(client), payer(account), true));
        const p = runtime(this);
        return legacyAsync(() => p.service.catalog(p.unit.scopeFor(client), payer(account), true, { desktop: desktopOf(query), web: query.get('client') === 'h5' }));
    },
    paymentOrders(this: PaymentHost, client: Connection, ctx: ProductContext) { return orders(this, client, ctx, false); },
    paymentMembershipOrders(this: PaymentHost, client: Connection, ctx: ProductContext) { return orders(this, client, ctx, true); },
    paymentOrder(this: PaymentHost, client: Connection, { account, params }: ProductContext) {
        const p = runtime(this), apple = this.apple;
        return legacyAsync(async () => {
            // An App Store order is read by the Apple module, which also tells StoreKit what to buy while the order is open.
            if (apple && await apple.unit.scopeFor(client).apple.ownerOf(params[0])) return apple.service.prepare(apple.unit.scopeFor(client), payer(account), params[0]);
            return p.service.read(p.unit.scopeFor(client), account.id, params[0]);
        });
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
        const apple = host.apple, wants = method === 'POST' && !!body && typeof body === 'object' && (body as { payment?: { channel?: unknown } }).payment?.channel === 'apple';
        if (wants) { requireValue(apple, 'payment_unavailable', '支付服务未配置。', 'unavailable'); return apple.service.createOrder(apple.unit.scopeFor(client), payer(account), body, membership); }
        if (method === 'POST') return p.service.createOrder(scope, payer(account), body, membership, { desktop: desktopOf(query) });
        const { limit, offset, paid } = listing(query);
        const { total, items } = await p.service.list(scope, account.id, { kind: membership ? 'membership' : 'credits', paid, limit, offset });
        return { total, items: items.slice(0, limit), next_cursor: items.length > limit ? String(offset + limit) : null };
    });
}
