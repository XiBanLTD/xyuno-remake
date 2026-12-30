import { randomUUID } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import { enumValue } from '../product/values.js';
import type { NotificationRejected } from './channel.js';
import type { ChannelName, ChannelOrder, PaymentChannel, RefundSignal, TradeObservation, VerifiedNotification } from './channel.js';
import type { Attempt, Evidence, Locked, PayAccount, PaymentRepository, PaymentScope, PaymentUnit, ReviewKind } from '../ports/payments.js';
import { POLL_SECONDS, consistent, rewardPolicy, evaluate, evidenceOf, grantOf, paymentTitle, projectOrder, quoteOf, sameOffer, snapshotOf, validateOffers } from './rules.js';
import { BusinessError } from '../rules.js';
import type { Verdict } from './rules.js';
const POINT = 1_000_000;
export interface PaymentSettings { processing: boolean; newOrders: ReadonlySet<ChannelName> }
export type Checkout =
    | { kind: 'qr'; url: string; expires_at: string; order_id: string; channel: 'wechat'; payment_client: 'qr' }
    | { kind: 'alipay_page'; url: string; expires_at: string; order_id: string; channel: 'alipay'; payment_client: 'qr'; amount_minor: number };
export type NotificationOutcome = 'accepted' | 'conflict' | 'unavailable';
type Job = { checkout: Checkout } | { attempt: Attempt; token: string; create: boolean; description: string; account: PayAccount };
const entitlementId = () => 'entitlement_' + randomUUID().replaceAll('-', '');
const orderOf = (a: Attempt, description = ''): ChannelOrder => ({ outTradeNo: a.out_trade_no, total: a.total, tradeType: a.trade_type, expiresAt: a.expires_at, description, payerHash: a.payer_hash ?? undefined });
/**
 * Real payments. A request leaves only after the mark "it may have left" is committed, and only for a number that stays
 * with the order. Whatever a channel answers, the order is changed only by a signed statement that matches what it froze.
 */
export class PaymentService {
    private stopping = false;
    private readonly running = new Set<Promise<unknown>>();
    constructor(private readonly unit: PaymentUnit, private readonly channels: ReadonlyMap<ChannelName, PaymentChannel>, readonly settings: PaymentSettings) { }
    open(channel: ChannelName) { return !this.stopping && this.settings.newOrders.has(channel) && this.channels.has(channel); }
    get configured() { return [...this.channels.keys()]; }
    stop() { this.stopping = true; return Promise.allSettled([...this.running]); }

    // ── catalog and order creation ────────────────────────────────────────────────────────────────────────
    /**
     * What the player may buy. Alipay is the desktop page only, so without `desktop` it is not offered at all. An order that may have been
     * paid, or is waiting on a person, is returned whole and keeps its product out of the sellable list until it is settled.
     */
    async catalog(scope: PaymentScope, account: PayAccount, membership: boolean, options: { desktop?: boolean; web?: boolean } = {}) {
        const { desktop = true, web = false } = options;
        const offers = (await scope.payments.offers(account.tenant_id)).filter(o => o.enabled && o.kind === (membership ? 'membership' : 'credits'));
        const channels = [...this.channels.keys()].filter(c => this.open(c) && (c !== 'alipay' || desktop));
        const benefits = membership ? await scope.ledger.benefits() : undefined;
        const items: Array<Record<string, unknown> & { sku: string; first_recharge?: boolean }> = [], held = new Map<string, ReturnType<typeof projectOrder>>();
        let firstUsed = false;
        for (const offer of offers) {
            const orders = await scope.payments.history(account.id, offer.sku);
            const used = orders.some(h => !h.ordinary_pending && (h.status !== 'cancelled' || !!h.review));
            if (used && offer.first_bonus_points > 0) firstUsed = true;
            const quote = quoteOf(offer, !used);
            const offered = offer.channels.filter(c => channels.includes(c));
            const pending = orders.find(h => !h.ordinary_pending && (h.status === 'pending' || !!h.review));
            if (pending) held.set(offer.sku, await this.read(scope, account.id, pending.id));
            const tier = benefits?.tiers.find(t => t.id === offer.sku);
            items.push({ sku: offer.sku, name: offer.name, kind: offer.kind, revision: quote.revision, amount_minor: offer.amount_minor, currency: 'CNY', channel: 'merchant',
                ...(offer.kind === 'credits' ? { points: quote.points, bonus_points: quote.bonus_points, first_recharge: quote.first_recharge, ...(offer.regular_bonus_points ? { regular_bonus_points: offer.regular_bonus_points } : {}) }
                    : { days: offer.days, duration_days: offer.days, purchase_allowed: true, term_mode: 'sku_renewal', ...(tier?.unlimited ? { free_unlimited: true } : {}),
                        ...(tier ? { reward_policy: rewardPolicy(tier, offer.days!, benefits!.sources) } : {}) }),
                channels: offered, qr_channels: offered, qr_only_channels: offered, ...(offered.includes('alipay') ? { alipay_page: true } : {}),
                ...(pending ? { pending_order: pending.id, pending_payment: true } : {}) });
        }
        if (membership) return { items, ...await this.membershipState(scope, account, benefits!) };
        const pendingOrders = [...held.values()];
        const firstOffer = items.find(i => i.first_recharge && !held.has(i.sku));
        // A held first-gift order, or a held order of a pack that carries a first gift, takes the pack out of the sellable list.
        const lockedFirst = (i: { sku: string }) => held.has(i.sku) && (offers.find(o => o.sku === i.sku)!.first_bonus_points > 0 || held.get(i.sku)!.first_recharge);
        return {
            ...(web && pendingOrders.length ? { display: items.map(i => held.has(i.sku) ? { ...i, channels: [], qr_channels: [], qr_only_channels: [] } : i) } : {}),
            daily_plan: (await scope.ledger.benefits()).daily_plan,
            items: items.filter(i => i !== firstOffer && !lockedFirst(i)), first_recharge_used: !firstOffer && !pendingOrders.some(o => o.first_recharge) && firstUsed,
            first_recharge: { offer: firstOffer, pending_order: pendingOrders.find(o => o.first_recharge) ?? pendingOrders[0] }, pending_first_orders: pendingOrders,
            large_payment: { threshold_minor: null, revision: 1 },
        };
    }
    /** The terms the account holds now: one per month-card sku, renewals continuing the same term. */
    private async membershipState(scope: PaymentScope, account: PayAccount, benefits: Awaited<ReturnType<PaymentScope['ledger']['benefits']>>) {
        const terms = await scope.payments.activeMemberships(account.id);
        const latest = terms[0];
        return {
            ordinary: { opening: benefits.opening, daily: benefits.daily, ...(benefits.daily_plan ? { free_rounds: benefits.free_rounds } : {}) }, daily_plan: benefits.daily_plan,
            active_tiers: terms.map(t => ({ sku: t.sku, name: benefits.tiers.find(x => x.id === t.sku)?.name ?? t.sku, starts_at: t.starts_at, expires_at: t.expires_at, daily_points: benefits.tiers.find(x => x.id === t.sku)?.daily ?? 0 })),
            membership_mode: 'by_sku', current_sku: latest?.sku, valid_until: latest?.expires_at ?? null, warning_at: latest ? new Date(+new Date(latest.expires_at) - 48 * 3600_000).toISOString() : null,
        };
    }
    /** The history page: one six-month window at a time, newest first, with the pointer to the window before it. */
    async window(scope: PaymentScope, accountId: string, query: { window: number; paid: boolean; limit: number; offset: number }) {
        const { items, total, from, through, earlier } = await scope.payments.orderWindow(accountId, query);
        return { from, through, total, window: String(query.window), earlier_window: earlier ? String(query.window + 1) : null,
            items: items.slice(0, query.limit).map(projectOrder), next_cursor: items.length > query.limit ? String(query.offset + query.limit) : null };
    }
    async firstRecord(scope: PaymentScope, accountId: string, sku: string | null) {
        const row = await scope.payments.firstRechargeOrder(accountId, sku);
        return { order: row ? projectOrder(row) : undefined };
    }
    async createOrder(scope: PaymentScope, account: PayAccount, body: unknown, membership: boolean, options: { desktop?: boolean } = {}) {
        fields(body, ['sku', 'expected_revision', 'payment']);
        text(body.sku, 'sku', 120, true);
        fields(body.payment, ['channel', 'client']);
        const channel = enumValue(body.payment.channel, ['wechat', 'alipay'] as const, 'channel');
        requireValue(this.open(channel) && body.payment.client === 'qr' && (channel !== 'alipay' || options.desktop !== false), 'offer_changed', '支付方式已变化，请重新选择。', 'conflict');
        const p = scope.payments, locked = await p.lockActiveAccount(account.id);
        requireValue(locked, 'account_unavailable', '账号当前不可下单。', 'conflict');
        const offer = await p.offer(locked.tenant_id, body.sku as string);
        requireValue(offer?.enabled && offer.kind === (membership ? 'membership' : 'credits') && offer.channels.includes(channel), 'quote_changed', '商品已更新，请重新选择。', 'conflict');
        const history = await p.history(locked.id, offer.sku);
        // An order that may have been paid, or is waiting on a person, protects its product; only an untouched, unexpired one does not.
        requireValue(!history.some(h => !h.ordinary_pending && (h.status === 'pending' || !!h.review)), 'offer_changed', '上一笔支付正在确认，请稍后重试或联系客服。', 'conflict');
        const first = !history.some(h => !h.ordinary_pending && (h.status !== 'cancelled' || !!h.review));
        requireValue(body.expected_revision === quoteOf(offer, first).revision, 'quote_changed', '商品已更新，请重新选择。', 'conflict');
        const opening = membership ? await scope.ledger.opening(offer.sku) : undefined;
        const number = randomUUID().replaceAll('-', ''), id = 'order_' + number, snapshot = snapshotOf(offer, first, opening);
        const channelImpl = this.channels.get(channel)!;
        await p.insertOrder({ id, accountId: locked.id, sku: offer.sku, snapshot, channel });
        await p.insertAttempt({ orderId: id, channel, merchant: channelImpl.merchant, appId: channelImpl.appId, outTradeNo: number, total: offer.amount_minor, tradeType: channelImpl.tradeType });
        return this.read(scope, locked.id, id);
    }
    async read(scope: PaymentScope, accountId: string, orderId: string) {
        const view = await scope.payments.order(accountId, orderId);
        requireValue(view, 'not_found', '查不到订单。', 'missing');
        return projectOrder(view);
    }
    async list(scope: PaymentScope, accountId: string, query: { kind: string | null; paid: boolean; limit: number; offset: number }) {
        const { total, items } = await scope.payments.orders(accountId, query);
        return { total, items: items.map(projectOrder) };
    }

    // ── the player's two actions ──────────────────────────────────────────────────────────────────────────
    async checkout(account: PayAccount, orderId: string): Promise<Checkout | ReturnType<typeof projectOrder>> {
        const code = await this.process(orderId, 'checkout', account);
        return code ?? this.unit.transaction(s => this.read(s, account.id, orderId));
    }
    async sync(account: PayAccount, orderId: string) {
        await this.process(orderId, 'sync', account);
        return this.unit.transaction(s => this.read(s, account.id, orderId));
    }
    /** The recovery task's entry: the same function the player's sync uses, for one due order. */
    recover(orderId: string) { return this.process(orderId, 'recover'); }

    private async process(orderId: string, action: 'checkout' | 'sync' | 'recover', owner?: PayAccount): Promise<Checkout | undefined> {
        if (this.stopping || this.running.size >= 8 || (!this.settings.processing && !owner)) return undefined;
        const task = this.processOrder(orderId, action, owner);
        this.running.add(task);
        try { return await task; } finally { this.running.delete(task); }
    }
    /** Locks, decides whether this caller may talk to the channel, and records that it will. No lock crosses the network. */
    private claim(id: string, action: 'checkout' | 'sync' | 'recover', owner?: PayAccount): Promise<Job | undefined> {
        return this.unit.transaction<Job | undefined>(async scope => {
            const p = scope.payments, L = await p.lock(id);
            if (!L) { requireValue(!owner, 'not_found', '查不到订单。', 'missing'); return undefined; }
            const { account, order, attempt: a } = L;
            if (owner) { requireValue(owner.id === account.id, 'not_found', '查不到订单。', 'missing'); await scope.access.enforce(owner); }
            const channel = this.channels.get(a.channel);
            if (!channel || a.review || order.status !== 'pending' || a.state === 'delivered' || a.state === 'closed') return undefined;
            // Work belongs to the holder of a live lease, or to a due order; a player may also ask for an unleased, unretried one.
            if (!a.due && (a.token || a.failures > 0 || !owner)) return undefined;
            if (!consistent(a, order)) { await this.hold(p, L, { kind: 'hold', reason: 'snapshot_mismatch', review: 'discrepancy', evidence: evidenceOf('snapshot_mismatch', a, order, L.receipt, undefined) }); return undefined; }
            if (a.state === 'ready' && a.expired) { await p.closeAttempt(id, 'never_submitted'); await p.cancelOrder(id); return undefined; }
            const lifetime = +a.expires_at - +a.now > channel.minimumLifetimeMs;
            if (action === 'checkout' && !a.expired && (a.state === 'ready' || a.state === 'open' || (a.state === 'issued' && channel.channel === 'alipay'))) {
                if (a.state === 'open' && a.code_url) return { checkout: this.qr(a, a.code_url) };
                if (!this.open(a.channel) || !lifetime) return undefined;
                if (channel.channel === 'alipay') {
                    // The request is signed here and handed to the browser; commit that it may be used before it leaves.
                    await p.markIssued(id);
                    const page = channel.page(orderOf(a), paymentTitle(order.snapshot));
                    return page ? { checkout: { kind: 'alipay_page', url: page.url, expires_at: a.expires_at.toISOString(), order_id: id, channel: 'alipay', payment_client: 'qr', amount_minor: a.total } } : undefined;
                }
                const token = randomUUID();
                await p.claim(id, token, true);
                return { attempt: a, token, create: true, description: paymentTitle(order.snapshot), account };
            }
            if (a.state === 'ready') return undefined;
            if (action === 'sync' && a.last_result === 'unpaid' && a.recent && !a.expired) return undefined;
            const token = randomUUID();
            await p.claim(id, token, false);
            return { attempt: a, token, create: false, description: '', account };
        });
    }
    private qr(a: Attempt, url: string): Checkout { return { kind: 'qr', url, expires_at: a.expires_at.toISOString(), order_id: a.order_id, channel: 'wechat', payment_client: 'qr' }; }

    private async processOrder(id: string, action: 'checkout' | 'sync' | 'recover', owner?: PayAccount): Promise<Checkout | undefined> {
        const job = await this.claim(id, action, owner);
        if (!job) return undefined;
        if ('checkout' in job) return job.checkout;
        const { attempt: a, token, create, description } = job, channel = this.channels.get(a.channel)!;
        if (a.state === 'received') {
            await this.deliver(id, token).catch(() => this.retry(id, token, 'delivery_failed'));
            return undefined;
        }
        const order = orderOf(a, description);
        if (create) {
            const created = await channel.create(order).catch(() => undefined);
            if (!created) { await this.retry(id, token, 'response_unknown'); return undefined; }
            if (created.kind === 'rejected') { await this.retry(id, token, created.code); return undefined; }
            const codeUrl = created.codeUrl;
            return this.finish(id, token, async (p, L) => {
                await p.schedule(id, { state: 'open', codeUrl, lastResult: 'qr', soonSeconds: POLL_SECONDS });
                return L.attempt.expired ? undefined : this.qr(L.attempt, codeUrl);
            });
        }
        const answer = await channel.lookup(order).catch(() => undefined);
        if (!answer) { await this.retry(id, token, 'response_unknown'); return undefined; }
        if (answer.kind === 'absent') {
            const code = answer.code;
            await this.finish(id, token, async (p, L) => {
                // Before the deadline, a channel that does not yet know the number is only slow to learn it.
                if (!L.attempt.expired && !L.receipt) return p.schedule(id, { lastResult: code, soonSeconds: POLL_SECONDS });
                return this.retryIn(p, L, code);
            });
            return undefined;
        }
        if (answer.kind === 'failed') { await this.retry(id, token, answer.code); return undefined; }
        const v = answer.observation;
        const outcome = await this.finish(id, token, async (p, L) => {
            const verdict = evaluate(L.attempt, L.order, L.receipt, v);
            if (verdict.kind === 'unpaid' && L.attempt.expired) return { close: true as const };
            return { applied: await this.apply(p, L, verdict, v, { source: 'query', leased: true }) };
        });
        if (outcome && 'close' in outcome) await this.closeUnpaid(id, token, channel, order, v);
        else if (outcome && outcome.applied === 'paid') await this.deliver(id).catch(() => undefined);
        return undefined;
    }
    /** Past its deadline and still unpaid: say so to the channel, and cancel the order only on a matching, signed answer. */
    private async closeUnpaid(id: string, token: string, channel: PaymentChannel, order: ChannelOrder, observed: TradeObservation) {
        const proceed = await this.finish(id, token, async (p, L) => {
            if (L.attempt.review || L.attempt.state === 'received') return false;
            await p.setClosing(id);
            return true;
        });
        if (!proceed) return;
        const answer = await channel.close(order).catch(() => undefined);
        if (!answer) { await this.retry(id, token, 'close_unknown'); return; }
        await this.finish(id, token, async (p, L) => {
            const a = L.attempt;
            if (answer.kind === 'rejected') return this.retryIn(p, L, answer.code);
            // Alipay names the trade it closed; it must be the one this order's query showed.
            if (answer.transactionId !== undefined && observed.transactionId !== undefined && answer.transactionId !== observed.transactionId)
                return this.hold(p, L, { kind: 'hold', reason: 'close_mismatch', review: 'discrepancy', evidence: evidenceOf('close_mismatch', a, L.order, L.receipt, observed) });
            if (L.receipt || a.review) return undefined;
            await p.closeAttempt(id, 'close_confirmed');
            await p.cancelOrder(id);
        });
    }

    /** Runs `fn` under the order's locks if this caller still owns the lease and nothing has stopped the order since. */
    private finish<T>(id: string, token: string, fn: (p: PaymentRepository, L: Locked) => Promise<T>): Promise<T | undefined> {
        return this.unit.transaction(async scope => {
            const L = await scope.payments.lock(id);
            if (!L || L.attempt.token !== token) return undefined;
            const a = L.attempt;
            if (a.review) { await scope.payments.release(id, token, false); return undefined; }
            if (a.state === 'received' || a.state === 'delivered') { await scope.payments.release(id, token, true); return undefined; }
            // The row lock can outlive the lease; a result that arrives after it elapsed may already have been replaced.
            if (!a.due_at || +a.due_at <= +a.now) return undefined;
            return fn(scope.payments, L);
        });
    }
    private retry(id: string, token: string, result: string) {
        return this.unit.transaction(async scope => {
            const L = await scope.payments.lock(id);
            if (!L || L.attempt.token !== token || L.attempt.review) return;
            if (L.attempt.state === 'received' && result !== 'delivery_failed') return scope.payments.release(id, token, true);
            return this.retryIn(scope.payments, L, result);
        });
    }
    private async retryIn(p: PaymentRepository, L: Locked, result: string) {
        if (L.attempt.failures >= 7) {
            // Verification ran out, which is an operational alarm, not a finding: no ticket. A late, complete, signed statement resumes the order.
            console.warn('payment_recovery_exhausted');
            return p.hold(L.attempt.order_id, 'retry_limit', result);
        }
        await p.retry(L.attempt.order_id, result);
    }

    // ── one statement about a trade, from a query or a notification ──────────────────────────────────────
    private async hold(p: PaymentRepository, L: Locked, verdict: Extract<Verdict, { kind: 'hold' }>, peer: string | null = null) {
        await p.hold(L.attempt.order_id, verdict.reason, verdict.reason);
        await p.openReview({ id: 'prv_' + randomUUID().replaceAll('-', ''), accountId: L.account.id, orderId: L.attempt.order_id, peerOrderId: peer, kind: verdict.review, channel: L.attempt.channel, evidence: verdict.evidence });
    }
    private async apply(p: PaymentRepository, L: Locked, verdict: Verdict, v: TradeObservation, ctx: { source: 'query' | 'notify'; leased: boolean; notification?: string }): Promise<'paid' | 'held' | 'unpaid' | 'closed' | 'ignored'> {
        const a = L.attempt, id = a.order_id;
        if (verdict.kind === 'hold') { await this.hold(p, L, verdict); return 'held'; }
        if (verdict.kind === 'ignore') return 'ignored';
        if (verdict.kind === 'unpaid') {
            if (ctx.leased) await p.schedule(id, { state: a.channel === 'wechat' && (a.state === 'issued' || a.state === 'open') ? 'open' : undefined, lastResult: 'unpaid', soonSeconds: POLL_SECONDS });
            return 'unpaid';
        }
        if (verdict.kind === 'closed') {
            await p.closeAttempt(id, 'CLOSED');
            await p.cancelOrder(id);
            return 'closed';
        }
        if (ctx.notification) {
            const prior = await p.notification(a.channel, a.merchant, ctx.notification);
            if (prior && (prior.order_id !== id || prior.transaction_id !== v.transactionId)) {
                await this.hold(p, L, { kind: 'hold', reason: 'notification_reused', review: 'trade_contested', evidence: evidenceOf('notification_reused', a, L.order, L.receipt, v, { notification_id: ctx.notification }) });
                return 'held';
            }
        }
        const transaction = v.transactionId!;
        if (!L.receipt) {
            const inserted = await p.insertReceipt({ orderId: id, channel: a.channel, merchant: a.merchant, transactionId: transaction, total: a.total, payerTotal: v.payerTotal ?? null });
            if (!inserted) {
                // The channel's transaction number already belongs to another original order: stop both, move no money.
                const owner = await p.receiptOwner(a.channel, a.merchant, transaction);
                if (owner && owner !== id) {
                    const peerAccount = await p.ownerOf(owner);
                    await p.hold(owner, 'receipt_mismatch', 'receipt_mismatch');
                    if (peerAccount) await p.openReview({ id: 'prv_' + randomUUID().replaceAll('-', ''), accountId: peerAccount, orderId: owner, peerOrderId: id, kind: 'trade_contested', channel: a.channel,
                        evidence: { ...evidenceOf('receipt_mismatch', a, L.order, undefined, v), order_status: 'unknown', delivered: false, expected_total: a.total } });
                }
                await this.hold(p, L, { kind: 'hold', reason: 'duplicate_reference', review: 'trade_contested', evidence: evidenceOf('duplicate_reference', a, L.order, undefined, v) }, owner ?? null);
                return 'held';
            }
            await p.markReceived(id, true);
        } else if (L.receipt.payer_total == null && v.payerTotal != null) await p.setPayerTotal(id, v.payerTotal);
        if (ctx.notification) await p.insertNotification({ channel: a.channel, merchant: a.merchant, id: ctx.notification, orderId: id, transactionId: transaction, status: v.state });
        return 'paid';
    }

    /** A signed notification: committed against the original order, or refused with the reason an operator will need. */
    async acceptNotification(channelName: ChannelName, verified: VerifiedNotification): Promise<NotificationOutcome> {
        const channel = this.channels.get(channelName);
        if (!channel || !this.settings.processing || this.stopping) return 'unavailable';
        if (verified.kind === 'refund') return this.flagRefund(channel, verified.id, verified.refund);
        const v = verified.observation;
        const id = await this.unit.transaction(s => s.payments.attemptByNumber(channel.channel, channel.merchant, v.outTradeNo));
        if (!id) return 'conflict';
        const result = await this.unit.transaction(async scope => {
            const L = await scope.payments.lock(id);
            if (!L) return undefined;
            return this.apply(scope.payments, L, evaluate(L.attempt, L.order, L.receipt, v), v, { source: 'notify', leased: false, notification: verified.id });
        });
        if (result === 'paid') { await this.deliver(id).catch(() => undefined); return 'accepted'; }
        if (result === 'unpaid' || (result === 'ignored' && v.state === 'unpaid')) return 'accepted';
        return 'conflict';
    }
    private async flagRefund(channel: PaymentChannel, notification: string, refund: RefundSignal): Promise<NotificationOutcome> {
        const id = await this.unit.transaction(s => s.payments.attemptByNumber(channel.channel, channel.merchant, refund.outTradeNo));
        if (!id) return 'conflict';
        return this.unit.transaction(async scope => {
            const L = await scope.payments.lock(id);
            if (!L) return 'conflict' as const;
            const a = L.attempt, matched = refund.total === a.total && refund.refund <= a.total && (!L.receipt || refund.transactionId === L.receipt.transaction_id) && consistent(a, L.order);
            const reason = matched ? 'refund' : 'refund_mismatch';
            await this.hold(scope.payments, L, { kind: 'hold', reason, review: 'refund_signal', evidence: evidenceOf(reason, a, L.order, L.receipt, undefined, { notification_id: notification, refund_total: refund.refund, observed_total: refund.total, transaction_id: refund.transactionId }) });
            return matched ? 'accepted' as const : 'conflict' as const;
        });
    }
    /** A signed notice that contradicts this merchant is evidence against the order it names. */
    async noteMismatch(channelName: ChannelName, rejection: NotificationRejected) {
        const channel = this.channels.get(channelName);
        if (!channel || !rejection.outTradeNo || !this.settings.processing) return;
        const id = await this.unit.transaction(s => s.payments.attemptByNumber(channel.channel, channel.merchant, rejection.outTradeNo!));
        if (!id) return;
        await this.unit.transaction(async scope => {
            const L = await scope.payments.lock(id);
            if (!L) return;
            await this.hold(scope.payments, L, { kind: 'hold', reason: 'notification_mismatch', review: 'discrepancy', evidence: evidenceOf('notification_mismatch', L.attempt, L.order, L.receipt, undefined, rejection.evidence ?? {}) });
        });
    }

    // ── delivery: its own transaction, after the receipt is committed ────────────────────────────────────
    async deliver(id: string, token: string | null = null) {
        return this.unit.transaction(async scope => {
            const p = scope.payments, L = await p.lock(id);
            if (!L) return false;
            const { account, order, attempt: a, receipt: r } = L;
            if (a.token !== token || a.review || a.state !== 'received' || order.status !== 'pending') return false;
            if (!r || r.delivered_at || r.total !== a.total || !consistent(a, order) || account.product_status === 'deactivated') {
                await this.hold(p, L, { kind: 'hold', reason: 'delivery_mismatch', review: 'discrepancy', evidence: evidenceOf('delivery_mismatch', a, order, r, undefined) });
                return false;
            }
            const config = order.snapshot.config;
            if (order.snapshot.kind === 'membership') {
                await p.extendMembership({ id: entitlementId(), accountId: account.id, orderId: order.id, sku: order.product_id, days: config.days!, config: { days: config.days, label: order.snapshot.name } });
                if (config.opening_points) await scope.ledger.reward(account, { source: config.opening_source!, operationId: 'reward:membership-opening:' + order.id, points: config.opening_points, reason: 'membership_opening', metadata: { order_id: order.id } });
            } else {
                const grant = grantOf(order.snapshot, await p.paidBefore(account.id, order.product_id, order.id));
                await scope.ledger.credit(account, { operationId: 'order:' + order.id, amount: grant.points * POINT, reason: a.channel + '_topup',
                    metadata: { order_id: order.id, bonus: grant.bonus_points * POINT, ...(config.first_recharge ? { first_recharge: grant.first_recharge } : {}) } });
            }
            await p.markDelivered(id);
            await p.markPaid(id);
            return true;
        });
    }

    // ── recovery ───────────────────────────────────────────────────────────────────────────────────────────
    /** Due orders of every configured channel, at most twelve per scan, two at a time. */
    async sweep() {
        if (this.stopping || !this.settings.processing) return 0;
        const ids = await this.unit.transaction(async s => (await Promise.all([...this.channels.values()].map(c => s.payments.due(c.channel, c.merchant, 12)))).flat());
        const queue = [...new Set(ids)].slice(0, 12);
        const worker = async () => {
            while (queue.length && !this.stopping) {
                try { await this.recover(queue.shift()!); } catch { console.warn('payment_recovery_order_failed'); }
            }
        };
        await Promise.allSettled([worker(), worker()]);
        return ids.length;
    }

    // ── the operator's offers ─────────────────────────────────────────────────────────────────────────────
    async offers(scope: PaymentScope, tenant: string | null) {
        return { items: await scope.payments.allOffers(tenant) };
    }
    /** One transaction, one revision per changed offer. An offer whose content is unchanged adds nothing; a stale revision refuses all. */
    async publishOffers(scope: PaymentScope, actor: string, tenantScope: string | null, body: unknown) {
        const { tenant: requested, items } = validateOffers(body);
        const tenant = tenantScope ?? requested ?? '*';
        requireValue(tenantScope === null || requested === null || requested === tenantScope, 'permission_denied', '只能发布本租户的商品。', 'forbidden');
        const p = scope.payments, changed: string[] = [];
        for (const item of items) {
            const current = await p.lockOffer(tenant, item.sku);
            const revision = current?.revision ?? 0;
            if (item.expected_revision !== revision) throw new BusinessError('conflict', 'revision_conflict', `商品 ${item.sku} 已在其他操作中修改，请刷新后重试。`, { revision });
            if (current && sameOffer(item, current)) continue;
            await p.saveOffer({ tenant_id: tenant, sku: item.sku, revision: revision + 1, kind: item.kind, name: item.name, amount_minor: item.amount_minor, base_points: item.base_points,
                first_bonus_points: item.first_bonus_points, regular_bonus_points: item.regular_bonus_points, days: item.days, channels: item.channels, enabled: item.enabled, updated_by: actor });
            changed.push(`${item.sku}@${revision + 1}`);
        }
        return { id: changed.join(',').slice(0, 200) || 'unchanged', changed, items: await p.allOffers(tenantScope) };
    }

    // ── facts that stop an order, and the person's answer ────────────────────────────────────────────────
    /** A held fact from outside the channel adapters (Apple Sandbox outside the review list). Evidence is whitelisted here. */
    async openReview(scope: PaymentScope, input: { accountId: string; orderId: string; kind: ReviewKind; channel: ChannelName | 'apple'; peerOrderId?: string; evidence: Evidence }) {
        const allowed = ['reason', 'channel', 'merchant', 'out_trade_no', 'transaction_id', 'expected_total', 'observed_total', 'payer_total', 'trade_state', 'notification_id', 'order_status', 'delivered', 'observed_at', 'environment'];
        const evidence = Object.fromEntries(Object.entries(input.evidence).filter(([key]) => allowed.includes(key)));
        requireValue(typeof evidence.reason === 'string' && evidence.reason, 'invalid_review', '待核事实需要说明原因。');
        const id = 'prv_' + randomUUID().replaceAll('-', '');
        await scope.payments.openReview({ id, accountId: input.accountId, orderId: input.orderId, peerOrderId: input.peerOrderId ?? null, kind: input.kind, channel: input.channel, evidence });
        return id;
    }
    /** A person's conclusion is recorded; no order, receipt or ledger row changes with it. */
    async conclude(scope: PaymentScope, actor: string, id: string, body: unknown, tenant: string | null = null) {
        fields(body, ['conclusion', 'reason', 'work_order_revision']);
        const conclusion = enumValue(body.conclusion, ['verified_paid', 'verified_unpaid', 'refund_handled', 'no_action'] as const, 'conclusion');
        const reason = text(typeof body.reason === 'string' ? body.reason.trim() : body.reason, '结论说明', 2000, true);
        requireValue(typeof body.work_order_revision === 'number' && Number.isSafeInteger(body.work_order_revision) && body.work_order_revision > 0, 'revision_required', '审批版本无效。');
        const review = await scope.payments.review(id);
        // An operator limited to a tenant sees only that tenant's accounts; anything else is simply not there.
        requireValue(review && (tenant === null || await scope.payments.accountTenant(review.account_id) === tenant), 'not_found', '待核记录不存在。', 'missing');
        if (review.status === 'concluded') {
            requireValue(review.conclusion === conclusion && review.reason === reason && review.reviewed_by === actor, 'idempotency_conflict', '该待核记录已有不同的结论。', 'conflict');
            return { ...review, replay: true };
        }
        requireValue(await scope.payments.concludeReview(id, { conclusion, reason, reviewedBy: actor }), 'conflict', '待核记录状态已变化。', 'conflict');
        return { ...(await scope.payments.review(id))!, replay: false };
    }
}
