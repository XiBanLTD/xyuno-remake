import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { BillingService } from './billing.js';
import type { ProductContext } from '../api/product/service.js';
import { BusinessError, fields, requireValue } from '../business/rules.js';
import { legacyAsync } from '../api/failures.js';
import { pagination } from '../business/product/query.js';
import { productQuery } from '../api/product/query.js';
import { PgPlayerFacts } from '../data/repositories/wallet.js';
import type { PaymentRuntime } from './payments.js';
import { windowQuery } from './product-payments.js';
type Connection = Database | PoolClient;
interface WalletHost { billing?: BillingService | null; payments?: PaymentRuntime | null }
const categories = ['all', 'consumption', 'recharge', 'reward', 'refund', 'expiry', 'other'];
const wallets = (host: WalletHost) => { requireValue(host.billing, 'billing_unavailable', '账本服务未配置。', 'unavailable'); return host.billing.wallets; };
const page = (query: URLSearchParams) => { const { limit, cursor } = pagination(productQuery(query)); return { limit, cursor: cursor || null }; };
const offset = (query: URLSearchParams) => {
    const { limit } = pagination(productQuery(query)), start = Number(query.get('cursor') || 0);
    requireValue(Number.isSafeInteger(start) && start >= 0, 'invalid_pagination', '无效分页。');
    return { limit, offset: start };
};
const run = <T>(work: () => Promise<T>) => legacyAsync(work);
/** Product routes of the wallet (D3). Each runs on the request's connection, as the commerce routes do. */
export const walletMethods = {
    walletSources(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        return run(async () => {
            const view = query.get('view');
            if (view === 'turn_cards') return wallets(this).cards(account, offset(query), { client });
            if (view === 'turn_card_history') return wallets(this).cardHistory(account, { id: String(query.get('card_id') ?? ''), ...offset(query) }, { client });
            if (view === 'balances') return wallets(this).balances(account, { client });
            if (view === 'reward_progress') {
                const state = await wallets(this).checkinState(account, 7, { client });
                return { business_day: state.business_day, checkin_state: state, claimed: String(state.items.find(row => row.day === state.business_day)?.points ?? 0), target: String(state.base_points) };
            }
            requireValue(view === null, 'invalid_field', '不支持的钱包视图。');
            return wallets(this).sources(account, { client });
        });
    },
    walletEntries(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        return run(async () => {
            const category = query.get('category') ?? 'all', view = query.get('view');
            requireValue(categories.includes(category) && (view === null || view === 'timeline'), 'invalid_field', '不支持的流水类别。');
            const direction = query.get('direction') ?? '';
            requireValue(['', 'income', 'expense'].includes(direction), 'invalid_field', '不支持的流水方向。');
            return wallets(this).ledger(account, { ...page(query), category, direction, from: query.get('from') ?? undefined, before: query.get('before') ?? undefined }, { client });
        });
    },
    walletProfile(this: WalletHost, client: Connection, { account }: ProductContext) {
        return run(async () => {
            const sources = await wallets(this).checkinState(account, 1, { client });
            const invited = await new PgPlayerFacts(client).invited(account.id);
            return { level: 1, uid: account.id, invited, invite_pending: '0', membership_tier: sources.membership_tier ?? '' };
        });
    },
    timedRewards(this: WalletHost, client: Connection, { account }: ProductContext) { return run(() => wallets(this).timedStatus(account, { client })); },
    dailyTasks(this: WalletHost, client: Connection, { account }: ProductContext) { return run(() => wallets(this).dailyTasks(account, { client })); },
    membershipDailyClaims(this: WalletHost, client: Connection, { account, method, body }: ProductContext) {
        return run(async () => {
            const state = await wallets(this).checkinState(account, 1, { client });
            // A member's daily reward is the check-in itself, so there is nothing else to claim.
            if (method === 'GET') return { status: 'ineligible' };
            fields(body, ['business_day']);
            requireValue(body.business_day === state.business_day, 'membership_daily_day_changed', '日期已变化，请重新签到。', 'conflict');
            throw new BusinessError('conflict', 'membership_required', '会员每日权益已并入每日签到，请直接签到。');
        });
    },
    checkinCards(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        return run(async () => ({ items: (await wallets(this).cards(account, offset(query), { client })).items.filter((card: Record<string, unknown>) => card.activity) }));
    },
    // With the payment runtime the history is the player's real orders, by window; a host without it keeps the sandbox list.
    orderHistory(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        const p = this.payments;
        return run((): Promise<unknown> => p ? p.service.window(p.unit.scopeFor(client), account.id, windowQuery(query)) : wallets(this).paidOrders(account, page(query), { client }));
    },
    firstRecharge(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        const p = this.payments;
        return run(async () => ({ ...await wallets(this).firstRecharge(account, { client }), ...(p ? await p.service.firstRecord(p.unit.scopeFor(client), account.id, query.get('sku')) : {}) }));
    },
    growthCheckin(this: WalletHost, client: Connection, { account, method, query, body }: ProductContext) {
        return run(async () => {
            if (method === 'GET') return wallets(this).checkinState(account, Math.min(Number(query.get('limit') || 7), 31), { client });
            fields(body, []);
            const result = await wallets(this).checkin(account, client);
            return { ...result, daily_free: (await wallets(this).checkinState(account, 1, { client })).daily_free };
        });
    },
    chatQuotes(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        return run(async () => {
            const models = query.getAll('model');
            requireValue(models.length <= 50 && models.every(model => /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(model)), 'invalid_field', '模型标识无效。');
            return wallets(this).quotes(account, models, { client });
        });
    },
    chatTurn(this: WalletHost, client: Connection, { account, params }: ProductContext) { return run(() => wallets(this).status(account, decodeURIComponent(params[0]), { client })); },
    chatTurnCards(this: WalletHost, client: Connection, { account, query }: ProductContext) {
        return run(async () => { const result = await wallets(this).cards(account, offset(query), { client }); return { items: result.items, next_cursor: result.next_cursor }; });
    },
    chatTurnCardUses(this: WalletHost, client: Connection, { account, params, query }: ProductContext) {
        return run(() => wallets(this).cardHistory(account, { id: decodeURIComponent(params[0]), ...offset(query) }, { client }));
    },
};
