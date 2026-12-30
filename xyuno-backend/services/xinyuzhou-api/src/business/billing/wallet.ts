import { createHash } from 'node:crypto';
import { BusinessError, fields, requireValue } from '../rules.js';
import type { BillingOwner } from '../ports/billing.js';
import type { Balances, BenefitPolicy, OrderRow, PurposePolicy, Tier, TimedView, WalletAccount, WalletOutcome, WalletScope, WalletUnit } from '../ports/wallet.js';
import { CORE_PURPOSES, FREE_MODEL, POINT, chargeMode, defaultBenefitPolicy, defaultPurposePolicy, effectiveFreePrice, unchangedBenefits, unchangedPurposePrices, validateBenefits, validatePurposePrices } from './wallet-rules.js';
const digest = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const points = (micros: unknown) => String(Number(micros ?? 0) / POINT);
const MESSAGES: Record<string, string> = {
    free_daily_limit: '今日 FREE 次数已用完，下次将在北京时间 04:00 自动刷新。',
    free_balance_insufficient: '免费电量不足，使用通用电量前需要确认。',
    insufficient_balance: '可用电量不足，请补充电量。',
    idempotency_conflict: '同一请求 ID 已用于不同内容。',
    timed_balance_limit: '限时电量已达持有上限，请使用后再领取。',
};
const KINDS: Record<number, 'payment_required' | 'conflict' | 'invalid' | 'missing'> = { 402: 'payment_required', 409: 'conflict', 400: 'invalid', 404: 'missing' };
export interface Quote {
    model: string; revision: number; purpose_revision: number; rule_version: 2; available: boolean;
    prices: Record<string, number>; free_prices: Record<string, number>; charge_modes: Record<string, string>;
    max_charge: number; wallet_available: number; wallet_free_available: number;
    daily_free?: DailyFree; short_memory: PurposePolicy['settings']['short_memory'];
}
export interface DailyFree { day: string; resets_at: string; limit: number; used: number; remaining: number | null; unlimited: boolean; signed_in: boolean }
export interface TurnRequest { kind: 'turn' | 'candidate'; key: string; model: string; instruction?: string; quote?: unknown }
const ttlSeconds = 1200, deferSeconds = 600, dayMs = 86_400_000;
export class WalletUseCase {
    constructor(private readonly unit: WalletUnit) { }
    private scope(scope?: WalletScope) { return scope ?? this.unit.read; }
    async owner(account: WalletAccount, scope: WalletScope): Promise<BillingOwner> {
        if (account.tenant_id && account.upstream_user_id) return [account.tenant_id, account.upstream_user_id];
        const owner = await scope.wallet.owner(account.id);
        requireValue(owner, 'billing_identity_required', '计费账号不存在。', 'missing');
        return owner;
    }
    async policies(scope?: WalletScope) {
        const s = this.scope(scope);
        return { prices: await s.wallet.latestPurposePrices() ?? defaultPurposePolicy(), benefits: await s.wallet.latestBenefits() ?? defaultBenefitPolicy() };
    }
    /** Billing is live only once the operator has published a price version or the daily plan. Before that nothing is ordered. */
    private active = (prices: PurposePolicy, benefits: BenefitPolicy) => prices.revision > 0 || benefits.daily_plan;
    private async unlimited(account: WalletAccount, scope: WalletScope, benefits: BenefitPolicy) {
        const held = new Set(await scope.facts.activeMemberships(account.id));
        return benefits.tiers.filter(tier => held.has(tier.id));
    }
    async daily(account: WalletAccount, benefits: BenefitPolicy, scope: WalletScope): Promise<DailyFree | null> {
        if (!benefits.daily_plan) return null;
        const { day, resets_at } = await scope.wallet.rewardDay();
        const unlimited = (await this.unlimited(account, scope, benefits)).some(tier => tier.unlimited);
        const used = await scope.wallet.freeUsed(account.id, day);
        return { day, resets_at, limit: benefits.free_rounds, used, remaining: unlimited ? null : Math.max(0, benefits.free_rounds - used), unlimited, signed_in: await scope.facts.checkedIn(account.id, day) };
    }
    private rate(prices: PurposePolicy, model: string, purpose: string) {
        if (model === FREE_MODEL) return { price: 0, free: 0 };
        const row = prices.rules.find(rule => rule.purpose === purpose && rule.model === model);
        return row ? { price: row.price, free: effectiveFreePrice(row) } : undefined;
    }
    private build(model: string, prices: PurposePolicy, benefits: BenefitPolicy, daily: DailyFree | null, wallet: Balances): Quote {
        const rates: Quote['prices'] = {}, free: Quote['free_prices'] = {}, modes: Quote['charge_modes'] = {};
        for (const purpose of CORE_PURPOSES) {
            const rate = this.rate(prices, model, purpose);
            if (!rate) continue;
            const zero = !!daily && model === FREE_MODEL;
            rates[purpose] = zero ? 0 : rate.price; free[purpose] = zero ? 0 : rate.free; modes[purpose] = zero ? 'free' : chargeMode(rate.price, rate.free);
        }
        const general = Number(wallet.available ?? 0) + Number(wallet.timed_general?.available ?? 0);
        const freeAvailable = Number(wallet.free_available ?? 0) + Number(wallet.timed_free?.available ?? 0);
        return { model, revision: prices.revision, purpose_revision: prices.revision, rule_version: 2, available: this.active(prices, benefits) && rates.turn !== undefined,
            prices: rates, free_prices: free, charge_modes: modes, max_charge: rates.turn ?? 0, wallet_available: general, wallet_free_available: freeAvailable,
            ...(daily && model === FREE_MODEL ? { daily_free: daily } : {}), short_memory: prices.settings.short_memory };
    }
    /** Quotes for the given models, the free model always included. Whether a model is offered is the model catalog's call, not the price table's. Empty while billing is not published. */
    async quotes(account: WalletAccount, models: readonly string[], scope?: WalletScope) {
        const s = this.scope(scope), { prices, benefits } = await this.policies(s);
        if (!this.active(prices, benefits)) return { items: [] as Quote[], purpose_revision: 0 };
        const owner = await this.owner(account, s), wallet = await s.wallet.balances(owner), daily = await this.daily(account, benefits, s);
        const names = [...new Set([FREE_MODEL, ...models])];
        return { items: names.map(model => this.build(model, prices, benefits, daily, wallet)), purpose_revision: prices.revision };
    }
    /**
     * Creates the order of one turn before its task is queued. Returns null while billing is not published.
     * The action id derives from the account and the Idempotency-Key, so a retry finds the same order.
     */
    async admit(account: WalletAccount, request: TurnRequest, scope?: WalletScope) {
        const s = this.scope(scope), { prices, benefits } = await this.policies(s);
        if (!this.active(prices, benefits)) return null;
        const operation = request.kind === 'candidate' ? (request.instruction ? 'rewrite' : 'candidate') : 'turn';
        const rate = this.rate(prices, request.model, operation);
        const quote = this.readQuote(request.quote);
        const daily = await this.daily(account, benefits, s);
        const dailyFree = !!daily && request.model === FREE_MODEL;
        const price = dailyFree ? 0 : rate?.price, freePrice = dailyFree ? 0 : rate?.free;
        requireValue(price !== undefined && freePrice !== undefined, 'chat_price_unavailable', '当前模型暂不可用，请刷新或切换模型。', 'conflict');
        if (request.model !== FREE_MODEL || quote) {
            requireValue(quote && quote.model === request.model && quote.purpose_revision === prices.revision && quote.max_charge === (this.rate(prices, request.model, 'turn')?.price ?? 0),
                'chat_price_changed', '用途价格已更新，请刷新并确认最新单价。', 'conflict');
        }
        // A model that also has a charged per-model price would be billed by the gateway ledger and again by the order.
        const gateway = await s.wallet.modelPrice(request.model);
        requireValue(!gateway || !gateway.enabled || gateway.mode === 'free', 'price_conflict', '该模型同时配置了模型售价与用途价格，请联系运营处理。', 'conflict');
        const owner = await this.owner(account, s);
        const outcome = await s.wallet.reserve({ owner, account: account.id, action: actionId(account.id, request.key), requestId: request.key, operation, model: request.model,
            modelRevision: prices.revision, purposeRevision: prices.revision, price: price!, freePrice: freePrice!, generalLimit: quote?.general_limit ?? 0,
            intent: digest({ kind: request.kind, model: request.model, operation, instruction: request.instruction ?? '', quote: quote ?? null }),
            quotaDay: dailyFree && !daily!.unlimited ? daily!.day : null, quotaLimit: dailyFree && !daily!.unlimited ? benefits.free_rounds : null, ttlSeconds });
        if (!outcome.ok) throw failure(outcome, quote);
        return { ...summary(outcome.order!), replay: !!outcome.replay };
    }
    /**
     * The order of one block of memory (batch 6, C4), made when its task runs; its key is the task's, so a retry finds the same order.
     * Null when nothing is charged: billing is not published, the use has no price for the model, or a short block comes from an interval
     * at or above the charge line. The general balance is never used to cover a free-priced block, as nobody confirmed it. A refusal throws.
     */
    async admitMemory(account: WalletAccount, request: { key: string; model: string; operation: 'short' | 'long' | 'regenerate'; interval: number }, scope?: WalletScope) {
        const s = this.scope(scope), { prices, benefits } = await this.policies(s);
        if (!this.active(prices, benefits)) return null;
        if (request.operation === 'short' && request.interval >= prices.settings.short_memory.charge_below) return null;
        const rate = this.rate(prices, request.model, request.operation);
        if (!rate || rate.price === 0) return null;
        const gateway = await s.wallet.modelPrice(request.model);
        requireValue(!gateway || !gateway.enabled || gateway.mode === 'free', 'price_conflict', '该模型同时配置了模型售价与用途价格，请联系运营处理。', 'conflict');
        const outcome = await s.wallet.reserve({ owner: await this.owner(account, s), account: account.id, action: actionId(account.id, request.key), requestId: request.key,
            operation: request.operation, model: request.model, modelRevision: prices.revision, purposeRevision: prices.revision, price: rate.price, freePrice: rate.free,
            generalLimit: 0, intent: digest({ kind: 'memory', model: request.model, operation: request.operation }), quotaDay: null, quotaLimit: null, ttlSeconds });
        if (!outcome.ok) throw failure(outcome);
        return { ...summary(outcome.order!), replay: !!outcome.replay };
    }
    async memorySettings(scope?: WalletScope) { return (await this.policies(scope)).prices.settings.short_memory; }
    private readQuote(value: unknown) {
        if (value === undefined || value === null) return undefined;
        fields(value, ['model', 'revision', 'purpose_revision', 'max_charge', 'rule_version', 'general_limit']);
        const v = value as Record<string, unknown>;
        requireValue(typeof v.model === 'string' && [v.revision, v.purpose_revision, v.max_charge].every(n => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 9e15)
            && v.rule_version === 2 && (v.general_limit === undefined || (Number.isSafeInteger(v.general_limit) && (v.general_limit as number) >= 0 && (v.general_limit as number) <= 9e15)),
            'invalid_quote', '回合报价无效，请刷新后重试。');
        return { model: v.model as string, purpose_revision: v.purpose_revision as number, max_charge: v.max_charge as number, general_limit: (v.general_limit as number | undefined) };
    }
    /** After the task reached a final state. A missing order means the turn was never billed. */
    async finish(account: { id: string }, key: string, outcome: 'completed' | 'failed' | 'cancelled', scope?: WalletScope) {
        const result = await this.scope(scope).wallet.end(actionId(account.id, key), outcome === 'completed' ? 'settle' : 'release', outcome === 'completed' ? 'accepted' : outcome);
        return result.ok ? summary(result.order!) : null;
    }
    async release(account: { id: string }, key: string, why: string, scope?: WalletScope) {
        return this.scope(scope).wallet.end(actionId(account.id, key), 'release', why);
    }
    async status(account: WalletAccount, key: string, scope?: WalletScope) {
        const order = await this.scope(scope).wallet.turn(actionId(account.id, key));
        requireValue(order && order.account_id === account.id, 'not_found', '原单不存在。', 'missing');
        return summary(order);
    }
    /** For the one scheduler: decide due orders by what became of their task, then expire timed batches. */
    async sweep(scope?: WalletScope) {
        const s = this.scope(scope), counts = { settled: 0, released: 0, deferred: 0 };
        for (const due of await s.wallet.dueTurns(64)) {
            const status = due.request_id ? await s.facts.jobStatus(due.account_id, due.request_id) : undefined;
            const old = Date.now() - Date.parse(due.created_at) >= dayMs - 60_000;
            if (status === 'completed') { await s.wallet.end(due.action_id, 'settle', 'accepted'); counts.settled++; }
            else if ((status === 'pending' || status === 'running') && !old) { await s.wallet.defer(due.action_id, deferSeconds); counts.deferred++; }
            else { await s.wallet.end(due.action_id, 'release', 'unconfirmed'); counts.released++; }
        }
        await s.wallet.sweepTimed(100);
        return counts;
    }
    async reconcile(scope?: WalletScope) { return this.scope(scope).wallet.reconcile(100); }
    // Player views.
    async sources(account: WalletAccount, scope?: WalletScope) {
        const s = this.scope(scope), owner = await this.owner(account, s), wallet = await s.wallet.balances(owner);
        const { benefits } = await this.policies(s), timed = wallet.timed_free, general = wallet.timed_general;
        const view = (t: TimedView) => ({ as_of: t.as_of, available: points(t.available), reserved: points(t.held), next_expiry: t.next_expiry ? { available: points(t.next_expiry.available), expires_at: t.next_expiry.expires_at } : null });
        return { available: points(wallet.available), reserved: points(wallet.held), free_available: points(wallet.free_available), free_reserved: points(wallet.free_held),
            timed: view(timed), timed_general: view(general), timed_available: points(timed.available), timed_held: points(timed.held),
            timed_general_available: points(general.available), timed_general_held: points(general.held),
            total_available: points(Number(wallet.available) + Number(general.available)), total_free_available: points(Number(wallet.free_available) + Number(timed.available)),
            daily_free: await this.daily(account, benefits, s), daily_plan: benefits.daily_plan,
            billing_active: this.active(await s.wallet.latestPurposePrices() ?? defaultPurposePolicy(), benefits),
            // No refund debt is tracked, as in the balances view: the recharge page reads it before it orders.
            recharge_shortfall: '0' };
    }
    /** The balances in micro-credits, the shape of the wallet card and the ledger header. Provenance of the permanent general balance is not tracked, so all of it is "history". */
    async balances(account: WalletAccount, scope?: WalletScope) {
        const s = this.scope(scope), owner = await this.owner(account, s), wallet = await s.wallet.balances(owner);
        const text = (n: unknown) => String(Number(n ?? 0)), timed = (t: TimedView) => ({ as_of: t.as_of, available: text(t.available), next_expiry: t.next_expiry ? { available: text(t.next_expiry.available), expires_at: t.next_expiry.expires_at } : null });
        return { available: text(wallet.available), reserved: text(wallet.held), free_available: text(wallet.free_available), free_reserved: text(wallet.free_held),
            recharge_available: '0', reward_available: '0', legacy_available: text(wallet.available), recharge_shortfall: '0', refund_review_required: false,
            // The wallet card reads a `timed` object as "there is a batch with an expiry"; without one only the totals are given.
            ...(wallet.timed_free.next_expiry ? { timed: timed(wallet.timed_free) } : {}), ...(wallet.timed_general.next_expiry ? { timed_general: timed(wallet.timed_general) } : {}), timed_available: text(wallet.timed_free.available), timed_held: text(wallet.timed_free.held),
            timed_general_available: text(wallet.timed_general.available), timed_general_held: text(wallet.timed_general.held) };
    }
    async timedStatus(account: WalletAccount, scope?: WalletScope) {
        const s = this.scope(scope), owner = await this.owner(account, s), wallet = await s.wallet.balances(owner), { benefits } = await this.policies(s);
        const status = (t: TimedView, limit: { limit: number; overflow: string } | undefined) => ({ as_of: t.as_of, available: points(t.available), reserved: points(t.held),
            next_expiry: t.next_expiry?.expires_at ?? null, policy: limit ? { ...limit, reset_time: '04:00', timezone: 'Asia/Shanghai', revision: benefits.revision } : null });
        const limits = benefits.rewards.limits;
        return { ...status(wallet.timed_free, benefits.daily_plan ? undefined : limits.timed), general: status(wallet.timed_general, limits.timed_general),
            rewards: { sources: benefits.rewards.sources, limits: benefits.daily_plan ? { timed_general: limits.timed_general } : limits } };
    }
    /**
     * The timeline of confirmed movements in a window of reward days [from, before), newest first. A hold is not a movement:
     * reserved turns are listed apart as `holds`. The window defaults to the last 30 reward days.
     */
    async ledger(account: WalletAccount, query: { limit: number; cursor: string | null; category: string; direction: string; from?: string; before?: string }, scope?: WalletScope) {
        const s = this.scope(scope), owner = await this.owner(account, s), { day } = await s.wallet.rewardDay();
        const shift = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * dayMs).toISOString().slice(0, 10);
        const before = query.before ?? shift(day, 1), from = query.from ?? shift(before, -30);
        requireValue(/^\d{4}-\d{2}-\d{2}$/.test(before) && /^\d{4}-\d{2}-\d{2}$/.test(from) && from < before, 'invalid_field', '明细日期范围无效。');
        const window = { category: query.category, direction: query.direction, from, before };
        const rows = await s.wallet.ledger(owner, { ...window, cursor: query.cursor, limit: query.limit + 1 });
        const days = await s.wallet.ledgerDays(owner, window);
        const items = rows.slice(0, query.limit).map(row => {
            const { amount, free_amount, timed_amount, timed_general_amount, held_change, turn, ...rest } = row;
            const perRound = turn && turn.price > 0 && turn.price % POINT === 0 ? String(turn.price / POINT) : undefined;
            return { ...rest, source_type: 'points', unit: 'points', state: 'confirmed', quantity: String(amount + free_amount + timed_amount + timed_general_amount),
                kind: turn ? 'chat' : rest.reason, confirmed_delta: points(amount), free_confirmed_delta: points(free_amount), timed_confirmed_delta: points(timed_amount),
                timed_general_confirmed_delta: points(timed_general_amount), reserved_delta: points(held_change),
                ...(turn ? { chat_summary: { quoted_model_label: turn.model, ...(perRound ? { quoted_points_per_round: perRound } : {}) }, turn } : {}) };
        });
        const totals = (field: 'amount' | 'free_amount' | 'timed_amount' | 'timed_general_amount') => Object.fromEntries(days.map(d => [d.day, points(d[field])]));
        const holds = query.cursor ? undefined : (await s.wallet.heldOrders(account.id)).map(o => ({ id: o.action_id, state: 'held', model: o.model, created_at: o.created_at, held: points(o.general_share + o.free_share) }));
        return { items, total: days.reduce((n, d) => n + d.count, 0), range: { from, before, cutoff: from }, next_cursor: rows.length > query.limit ? items.at(-1)!.id : null,
            ...(holds ? { holds } : {}), daily_totals: totals('amount'), free_daily_totals: totals('free_amount'), timed_daily_totals: totals('timed_amount'), timed_general_daily_totals: totals('timed_general_amount') };
    }
    async turnOrders(account: WalletAccount, query: { limit: number; cursor: string | null }, scope?: WalletScope) {
        const rows = await this.scope(scope).wallet.turns(account.id, query.limit + 1, query.cursor);
        const items = rows.slice(0, query.limit).map(summary);
        return { items, next_cursor: rows.length > query.limit ? String(items.at(-1)!.created_at) : null };
    }
    async checkinState(account: WalletAccount, limit: number, scope?: WalletScope) {
        const s = this.scope(scope), owner = await this.owner(account, s), { benefits } = await this.policies(s);
        const { day, resets_at } = await s.wallet.rewardDay();
        const tier = await this.bestTier(account, s, benefits);
        const rows = await s.wallet.timedGrants(owner, 'daily_checkin', limit);
        // A member's daily reward replaces the ordinary one, so the policy carries the amount the player will receive; there is no streak or make-up.
        const base = tier ? tier.daily : benefits.daily;
        return { business_day: day, resets_at, timezone: 'Asia/Shanghai', daily_plan: benefits.daily_plan, membership_tier: null, tier_name: tier?.name ?? null, base_points: base,
            items: rows.map(row => ({ day: row.metadata.business_day, kind: 'daily', points: Number(row.granted) / POINT, streak: 1, operation_id: `checkin:${row.metadata.business_day}`, expires_at: row.expires_at })),
            signed_in: await s.facts.checkedIn(account.id, day), daily_free: await this.daily(account, benefits, s),
            policy: { base_points: base, step_points: 0, streak_cap: 1, makeup_days: 0, makeup_cost: null, reset_time: '04:00', revision: benefits.revision } };
    }
    private async bestTier(account: WalletAccount, scope: WalletScope, benefits: BenefitPolicy): Promise<Tier | undefined> {
        return (await this.unlimited(account, scope, benefits)).sort((a, b) => b.daily - a.daily)[0];
    }
    /** One check-in per reward day; the reward is a timed general batch ending at the next 04:00 Beijing time. */
    async checkin(account: WalletAccount, scope: WalletScope) {
        const { benefits } = await this.policies(scope);
        requireValue(benefits.daily_plan, 'reward_unavailable', '每日权益尚未启用。', 'conflict');
        const owner = await this.owner(account, scope), { day } = await scope.wallet.rewardDay();
        const tier = await this.bestTier(account, scope, benefits);
        const amount = (tier ? tier.daily : benefits.daily) * POINT, limit = benefits.rewards.limits.timed_general;
        const operation = `checkin:${day}`;
        if (await scope.facts.checkedIn(account.id, day)) {
            const prior = (await scope.wallet.timedGrants(owner, 'daily_checkin', 1))[0];
            return { replay: true, kind: 'daily', day, points: prior && prior.metadata.business_day === day ? Number(prior.granted) / POINT : 0, amount: prior?.granted ?? 0 };
        }
        const issued = amount > 0 ? await scope.wallet.issueTimed({ owner, operation, amount, reason: 'daily_checkin', metadata: { business_day: day, tier: tier?.id ?? 'ordinary' },
            bucket: 'general', limit: limit.limit * POINT, partial: limit.overflow === 'partial', quantum: POINT, revision: benefits.revision }) : { ok: true, granted: 0, replay: false } as WalletOutcome;
        if (!issued.ok) throw failure(issued);
        await scope.facts.recordCheckin(account.id, day, Number(issued.granted ?? 0));
        return { replay: !!issued.replay, kind: 'daily', day, points: Number(issued.granted ?? 0) / POINT, amount: issued.granted ?? 0, expires_at: issued.expires_at, membership_tier: null, tier_name: tier?.name ?? null };
    }
    /** Timed general credit for a reward that is claimed (invitations). The holding limit cuts the grant to the room left and refuses when there is none. */
    async grantTimedGeneral(account: WalletAccount, options: { operationId: string; amount: number; reason: string; metadata?: Record<string, unknown> }, scope?: WalletScope) {
        const s = this.scope(scope), { benefits } = await this.policies(s), owner = await this.owner(account, s), limit = benefits.rewards.limits.timed_general;
        const outcome = await s.wallet.issueTimed({ owner, operation: options.operationId, amount: options.amount, reason: options.reason, metadata: options.metadata ?? {}, bucket: 'general',
            limit: limit.limit * POINT, partial: true, quantum: 1, revision: benefits.revision });
        if (!outcome.ok) throw failure(outcome);
        return { granted: Number(outcome.granted), expires_at: String(outcome.expires_at) };
    }
    /** Timed general credit granted whole, or refused when it would pass the holding limit (a notice reward is not trimmed). */
    async grantTimedFull(account: WalletAccount, options: { operationId: string; amount: number; reason: string; metadata?: Record<string, unknown> }, scope?: WalletScope) {
        const s = this.scope(scope), { benefits } = await this.policies(s), owner = await this.owner(account, s), limit = benefits.rewards.limits.timed_general;
        const outcome = await s.wallet.issueTimed({ owner, operation: options.operationId, amount: options.amount, reason: options.reason, metadata: options.metadata ?? {}, bucket: 'general',
            limit: limit.limit * POINT, partial: false, quantum: POINT, revision: benefits.revision });
        if (!outcome.ok) throw failure(outcome);
        return { granted: Number(outcome.granted), expires_at: String(outcome.expires_at) };
    }
    /**
     * A reward by its configured source. `general` is the permanent wallet, which the caller credits through the ledger; the other three
     * are granted here: permanent free credit, or a batch ending at the next 04:00 Beijing time within the holding limit.
     */
    async grantReward(account: WalletAccount, options: { source: string; operationId: string; points: number; reason: string; metadata?: Record<string, unknown> }, scope?: WalletScope) {
        const s = this.scope(scope), { benefits } = await this.policies(s), bucket = benefits.rewards.sources[options.source]?.bucket ?? 'general';
        if (bucket === 'general') return { bucket, granted: undefined };
        const owner = await this.owner(account, s), amount = options.points * POINT, metadata = options.metadata ?? {};
        if (bucket === 'free') {
            const outcome = await s.wallet.adjustFree(owner, options.operationId, amount, options.reason, metadata);
            if (!outcome.ok) throw failure(outcome);
            return { bucket, granted: amount };
        }
        const limit = bucket === 'timed' ? benefits.rewards.limits.timed : benefits.rewards.limits.timed_general;
        const outcome = await s.wallet.issueTimed({ owner, operation: options.operationId, amount, reason: options.reason, metadata, bucket: bucket === 'timed' ? 'free' : 'general',
            limit: limit.limit * POINT, partial: limit.overflow === 'partial', quantum: POINT, revision: benefits.revision });
        if (!outcome.ok) throw failure(outcome);
        return { bucket, granted: Number(outcome.granted) };
    }
    async dailyTasks(account: WalletAccount, scope?: WalletScope) {
        const s = this.scope(scope), { benefits } = await this.policies(s);
        requireValue(benefits.daily_plan, 'reward_unavailable', '每日权益尚未启用。', 'conflict');
        return { items: [], daily_plan: true };
    }
    async paidOrders(account: WalletAccount, query: { limit: number; cursor: string | null }, scope?: WalletScope) {
        const rows = await this.scope(scope).facts.paidOrders(account.id, query.limit + 1, query.cursor);
        const items = rows.slice(0, query.limit);
        return { items, next_cursor: rows.length > query.limit ? String(items.at(-1)!.paid_at) : null };
    }
    async firstRecharge(account: WalletAccount, scope?: WalletScope) {
        const rows = await this.scope(scope).facts.paidOrders(account.id, 1, null, true);
        return { item: rows[0] ?? null };
    }
    async cards(account: WalletAccount, query: { limit: number; offset: number }, scope?: WalletScope) {
        const { rows, total } = await this.scope(scope).facts.heldCards(account.id, query.limit, query.offset);
        const items = rows.map(({ card }) => ({ work: null, ...(({ uses: _uses, ...rest }) => rest)(card) }));
        return { items, total, holding_limit: null, next_cursor: query.offset + query.limit < total ? String(query.offset + query.limit) : null };
    }
    async cardHistory(account: WalletAccount, query: { id: string; limit: number; offset: number }, scope?: WalletScope) {
        const { rows } = await this.scope(scope).facts.heldCards(account.id, 1000, 0);
        const row = rows.find(r => r.card.card_id === query.id);
        requireValue(row, 'not_found', '电卡不可用。', 'missing');
        const { uses = [], work: _work, activity: _activity, ...card } = row.card;
        requireValue(Array.isArray(uses) && (uses.length || (!card.used_turns && !card.held_turns)), 'history_unavailable', '暂无可核对的电卡使用记录。', 'conflict');
        const items = uses.slice(query.offset, query.offset + query.limit).map(({ turn_id, phase, held_at, finished_at, reversed_at }: Record<string, unknown>) => ({ turn_id, phase, held_at, finished_at, reversed_at }));
        return { card, items, next_cursor: query.offset + query.limit < uses.length ? String(query.offset + query.limit) : null };
    }
    // Operator publication.
    async readPurposePrices(scope?: WalletScope) { return (await this.policies(scope)).prices; }
    async readBenefits(scope?: WalletScope) { return (await this.policies(scope)).benefits; }
    private within<T>(scope: WalletScope | undefined, work: (scope: WalletScope) => Promise<T>) { return scope ? work(scope) : this.unit.transaction(work); }
    async publishPurposePrices(actor: string, body: unknown, outer?: WalletScope) {
        return this.within(outer, async scope => {
            await scope.wallet.lock('purpose-prices');
            const current = await scope.wallet.latestPurposePrices() ?? defaultPurposePolicy();
            const next = validatePurposePrices(body, current);
            requireValue((body as { expected_revision: number }).expected_revision === current.revision, 'revision_conflict', '用途价格已经更新，请重新加载后核对。', 'conflict');
            if (unchangedPurposePrices(next, current) && current.revision > 0) return current;
            await scope.wallet.savePurposePrices(current.revision + 1, next.rules, next.settings, actor);
            return await scope.wallet.latestPurposePrices() as PurposePolicy;
        });
    }
    async publishBenefits(actor: string, body: unknown, outer?: WalletScope) {
        return this.within(outer, async scope => {
            await scope.wallet.lock('benefits');
            const current = await scope.wallet.latestBenefits() ?? defaultBenefitPolicy();
            const next = validateBenefits(body, current);
            requireValue((body as { expected_revision: number }).expected_revision === current.revision, 'revision_conflict', '权益已更新，请重新读取后再修改。', 'conflict');
            if (unchangedBenefits(next, current) && current.revision > 0) return current;
            await scope.wallet.saveBenefits(current.revision + 1, next, actor);
            return await scope.wallet.latestBenefits() as BenefitPolicy;
        });
    }
}
export const actionId = (accountId: string, key: string) => 'turn:' + digest(`${accountId}:${key}`);
export function summary(order: OrderRow) {
    const pending = order.state === 'reserved';
    return { action_id: order.action_id, operation: order.operation, model: order.model, revision: order.model_revision, purpose_revision: order.purpose_revision, rule_version: 2,
        price: Number(order.price), free_price: Number(order.free_price), charge_mode: chargeMode(Number(order.price), Number(order.free_price)), state: order.state, reason: order.reason,
        general_share: Number(order.general_share), free_share: Number(order.free_share), timed_share: Number(order.timed_share), timed_general_share: Number(order.timed_general_share),
        held: pending ? Number(order.general_share) : 0, charged: order.state === 'charged' ? Number(order.general_share) : 0, released: order.state === 'released' ? Number(order.general_share) : 0,
        free_held: pending ? Number(order.free_share) : 0, free_charged: order.state === 'charged' ? Number(order.free_share) : 0, free_released: order.state === 'released' ? Number(order.free_share) : 0,
        created_at: order.created_at, deadline: order.deadline, decided_at: order.decided_at ?? null };
}
function failure(outcome: WalletOutcome, quote?: unknown) {
    const code = String(outcome.code), message = MESSAGES[code] ?? '计费操作未完成，请检查请求。';
    return new BusinessError(KINDS[outcome.http ?? 400] ?? 'invalid', code, message,
        { ...(outcome.order ? { billing: summary(outcome.order) } : {}), ...(outcome.required_general !== undefined ? { required_general: outcome.required_general, free_share: outcome.free_share } : {}), ...(quote ? { quote } : {}) });
}
