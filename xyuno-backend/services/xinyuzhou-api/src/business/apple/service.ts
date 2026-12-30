import { randomUUID } from 'node:crypto';
import { BusinessError, fields, requireValue, text } from '../rules.js';
import type { AppleLocked, AppleScope, AppleUnit } from '../ports/apple.js';
import type { Evidence, OfferSnapshot, PayAccount, ReviewKind } from '../ports/payments.js';
import { grantOf, projectOrder, quoteOf, rewardPolicy, snapshotOf } from '../payments/rules.js';
import { classify, SANDBOX_UNLISTED } from './classify.js';
import { orderFromToken, orderToken } from './token.js';
import type { AppleConfig, AppleTransaction } from './types.js';
const POINT = 1_000_000;
export const MAX_RECEIPT_LENGTH = 65536;
const TRANSACTION_ID = /^\d{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFLICT = 'apple_transaction_conflict', MISMATCH = 'apple_order_mismatch', REFUND = 'apple_refund';
/** Verifies an Apple signed payload offline and returns what it says. Throws when the signature does not hold. */
export type VerifyPayload = (compact: string) => Record<string, unknown>;
export type NotificationOutcome = 'accepted' | 'malformed' | 'unauthorized' | 'unavailable';
export interface SettleResult { status: string; kind: 'points' | 'membership'; review?: string; replay?: boolean; revoked?: boolean; reject?: { http: number; code: string } }
const kindOf = (snapshot: OfferSnapshot) => snapshot.kind === 'membership' ? 'membership' as const : 'points' as const;
const optionalText = (value: unknown, max: number) => typeof value === 'string' && value.length <= max ? value : null;
const missing = () => new BusinessError('missing', 'not_found', '内容不存在或无权访问。');
/** What kind of ticket a held reason opens. */
const reviewKindOf = (reason: string): ReviewKind => reason === SANDBOX_UNLISTED ? 'apple_sandbox_unlisted' : reason === CONFLICT ? 'trade_contested' : reason === REFUND ? 'refund_signal' : 'discrepancy';
/**
 * Apple in-app purchase. The client submits the StoreKit transaction; the server verifies it offline, checks it against the
 * order it froze, and delivers once. Nothing about a transaction is believed before its signature holds, and a transaction
 * that does not match its order stops the order for a person instead of being fixed up.
 */
export class AppleService {
    private stopping = false;
    private readonly running = new Set<Promise<unknown>>();
    constructor(readonly unit: AppleUnit, readonly config: AppleConfig, private readonly verify: VerifyPayload) { }
    get open() { return !this.stopping && this.config.newOrders; }
    stop() { this.stopping = true; return Promise.allSettled([...this.running]); }
    private track<T>(work: Promise<T>) { this.running.add(work); return work.finally(() => this.running.delete(work)); }

    // ── catalog and order creation ────────────────────────────────────────────────────────────────────────
    /** What an iOS player may buy: the offers that have an enabled App Store product, quoted as the WeChat and Alipay catalog quotes them. */
    async catalog(scope: AppleScope, account: PayAccount, membership: boolean) {
        const p = scope.payments, mappings = new Map((await scope.apple.offers(account.tenant_id)).filter(o => o.enabled).map(o => [o.sku, o]));
        const offers = (await p.offers(account.tenant_id)).filter(o => o.enabled && o.kind === (membership ? 'membership' : 'credits') && mappings.has(o.sku));
        const benefits = membership ? await scope.ledger.benefits() : undefined;
        const items: Array<Record<string, unknown>> = [], pendingOrders: unknown[] = [];
        for (const offer of offers) {
            const reusable = await scope.apple.reusable(account.id, offer.sku);
            const history = await p.history(account.id, offer.sku, reusable?.id ?? '');
            const used = history.some(h => !h.ordinary_pending && (h.status !== 'cancelled' || !!h.review));
            const quote = quoteOf(offer, !used), held = history.find(h => !h.ordinary_pending && (h.status === 'pending' || !!h.review));
            const tier = benefits?.tiers.find(t => t.id === offer.sku), channels = this.open && !held ? ['apple'] : [];
            if (held) pendingOrders.push(await this.read(scope, account.id, held.id));
            items.push({ sku: offer.sku, name: offer.name, kind: offer.kind, revision: quote.revision, amount_minor: offer.amount_minor, currency: 'CNY', channel: 'merchant',
                apple_product_id: mappings.get(offer.sku)!.apple_product_id,
                ...(offer.kind === 'credits' ? { points: quote.points, bonus_points: quote.bonus_points, first_recharge: quote.first_recharge, ...(offer.regular_bonus_points ? { regular_bonus_points: offer.regular_bonus_points } : {}) }
                    : { days: offer.days, duration_days: offer.days, purchase_allowed: true, term_mode: 'sku_renewal', ...(tier?.unlimited ? { free_unlimited: true } : {}), ...(tier ? { reward_policy: rewardPolicy(tier, offer.days!, benefits!.sources) } : {}) }),
                channels, qr_channels: [], qr_only_channels: [], ...(held ? { pending_order: held.id, pending_payment: true } : {}) });
        }
        if (!membership) return { items, daily_plan: (await scope.ledger.benefits()).daily_plan, pending_first_orders: pendingOrders };
        const terms = await p.activeMemberships(account.id), latest = terms[0];
        return { items, daily_plan: benefits!.daily_plan, ordinary: { opening: benefits!.opening, daily: benefits!.daily, ...(benefits!.daily_plan ? { free_rounds: benefits!.free_rounds } : {}) },
            active_tiers: terms.map(t => ({ sku: t.sku, name: benefits!.tiers.find(x => x.id === t.sku)?.name ?? t.sku, starts_at: t.starts_at, expires_at: t.expires_at, daily_points: benefits!.tiers.find(x => x.id === t.sku)?.daily ?? 0 })),
            membership_mode: 'by_sku', current_sku: latest?.sku, valid_until: latest?.expires_at ?? null };
    }
    /**
     * A new order, or the open one for this pack when it has not changed since it was frozen: a double tap or a retried request must
     * not leave two StoreKit purchases for one choice.
     */
    async createOrder(scope: AppleScope, account: PayAccount, body: unknown, membership: boolean) {
        fields(body, ['sku', 'expected_revision', 'payment']);
        text(body.sku, 'sku', 120, true);
        fields(body.payment, ['channel', 'client']);
        requireValue(body.payment.channel === 'apple' && body.payment.client === 'ios' && this.open, 'offer_changed', '支付方式已变化，请重新选择。', 'conflict');
        const p = scope.payments, locked = await p.lockActiveAccount(account.id);
        requireValue(locked, 'account_unavailable', '账号当前不可下单。', 'conflict');
        const offer = await p.offer(locked.tenant_id, body.sku as string), mapping = offer && await scope.apple.offer(locked.tenant_id, offer.sku);
        requireValue(offer?.enabled && mapping?.enabled && offer.kind === (membership ? 'membership' : 'credits'), 'quote_changed', '商品已更新，请重新选择。', 'conflict');
        const reusable = await scope.apple.reusable(locked.id, offer.sku);
        const history = await p.history(locked.id, offer.sku, reusable?.id ?? '');
        const first = !history.some(h => !h.ordinary_pending && (h.status !== 'cancelled' || !!h.review));
        const quote = quoteOf(offer, first);
        if (reusable) {
            requireValue(reusable.revision === offer.revision && body.expected_revision === quote.revision, 'quote_changed', '商品已更新，请重新选择。', 'conflict');
            return { apple_order: reusable.id };
        }
        requireValue(!history.some(h => !h.ordinary_pending && (h.status === 'pending' || !!h.review)), 'offer_changed', '上一笔支付正在确认，请稍后重试或联系客服。', 'conflict');
        requireValue(body.expected_revision === quote.revision, 'quote_changed', '商品已更新，请重新选择。', 'conflict');
        const opening = membership ? await scope.ledger.opening(offer.sku) : undefined;
        const id = 'order_' + randomUUID().replaceAll('-', ''), base = snapshotOf(offer, first, opening);
        // The snapshot is what the transaction is later compared with: it freezes the App Store product and lists no WeChat or Alipay channel.
        const snapshot = { ...base, config: { ...base.config, channels: [], apple_product_id: mapping.apple_product_id } };
        const inserted = await scope.apple.insertOrder({ id, accountId: locked.id, sku: offer.sku, snapshot, token: orderToken(id)!, bundleId: this.config.bundleId, environment: this.config.environment, productId: mapping.apple_product_id, ttlSeconds: this.config.orderTtlSeconds });
        requireValue(inserted, 'offer_changed', '支付方式已变化，请重新选择。', 'conflict');
        return { apple_order: id };
    }
    /** The original order as the player sees it: while open, what StoreKit needs to start the purchase; after that, how it ended. */
    async read(scope: AppleScope, accountId: string, orderId: string) {
        const view = await scope.apple.view(accountId, orderId);
        requireValue(view, 'not_found', '内容不存在或无权访问。', 'missing');
        const { order, apple } = view, delivered = !!apple.delivered_at;
        const state = delivered ? 'delivered' : order.status === 'pending' ? 'open' : 'closed';
        const base = projectOrder({ ...order, attempt: { channel: 'apple' as never, state, review: apple.review, expires_at: apple.expires_at },
            receipt: delivered ? { delivered_at: apple.delivered_at, payer_total: null, total: order.snapshot.config.amount_minor } : undefined, delivered_total: null, membership: null });
        // Revoked before delivery, the order is closed for good and the app may finish the transaction; revoked after, a person decides.
        const refunded = !!apple.revoked_at && !apple.delivered_at;
        const out = { ...base, channel: 'apple', payment_client: 'ios', ...(refunded ? { status: 'refunded' } : {}) };
        if (order.status !== 'pending' || apple.review || apple.expired) return out;
        return { ...out, kind: 'storekit', product: apple.product_id, order: order.id, amount: order.snapshot.config.amount_minor };
    }
    /** The player opens the purchase sheet: only an original, unexpired, unheld order may be paid. */
    async prepare(scope: AppleScope, account: PayAccount, orderId: string) {
        const view = await scope.apple.view(account.id, orderId);
        requireValue(view, 'not_found', '内容不存在或无权访问。', 'missing');
        if (view.order.status === 'pending') {
            requireValue(!view.apple.review, 'payment_review_pending', '订单正在核对，请稍后查看或联系客服。', 'conflict');
            requireValue(!view.apple.expired, 'offer_changed', '订单已过期，请重新下单。', 'conflict');
        }
        return this.read(scope, account.id, orderId);
    }

    // ── the client's receipt ─────────────────────────────────────────────────────────────────────────────
    /**
     * The StoreKit signed transaction of one order. The answer is `paid` or `refunded` only when the order has reached that state in the
     * database, which is the only time the app may finish the transaction; every other outcome keeps it unfinished.
     */
    submit(account: PayAccount, orderId: string, body: unknown) {
        return this.track(this.submitReceipt(account, orderId, body));
    }
    private async submitReceipt(account: PayAccount, orderId: string, body: unknown) {
        requireValue(!this.stopping, 'payment_unavailable', '支付暂不可用。', 'unavailable');
        fields(body, ['receipt']);
        const receipt = body.receipt;
        requireValue(typeof receipt === 'string' && receipt.length > 0 && receipt.length <= MAX_RECEIPT_LENGTH, 'invalid_receipt', '交易凭证无效。');
        // Local computation only: no field of the transaction is used before the signature has held.
        const tx = this.verify(receipt) as AppleTransaction;
        requireValue(orderToken(orderId), 'not_found', '内容不存在或无权访问。', 'missing');
        const result = await this.unit.transaction(async scope => {
            // Ownership is settled before the order's account row is locked, so a foreign order is neither locked nor told apart from a missing one.
            const owner = await scope.apple.ownerOf(orderId);
            if (owner !== account.id) throw missing();
            await scope.access.enforce(account);
            return tx.revocationDate !== undefined ? this.revoke(scope, { orderId, tx, accountId: account.id }) : this.settle(scope, { orderId, tx, source: 'client', accountId: account.id });
        });
        // The hold was committed with the transaction above; only now is the player told.
        if (result.reject) throw result.reject.http === 404 ? missing() : new BusinessError(result.reject.http === 400 ? 'invalid' : 'conflict', result.reject.code, '交易信息与订单不符。');
        if (result.review) throw new BusinessError('conflict', 'payment_review_pending', '订单正在核对，请稍后查看或联系客服。');
        if (result.revoked && result.status === 'cancelled') return { status: 'refunded' as const, kind: result.kind };
        requireValue(result.status === 'paid', 'payment_review_pending', '订单正在核对，请稍后查看或联系客服。', 'conflict');
        return { status: 'paid' as const, kind: result.kind };
    }

    // ── one verified transaction about one order, from the client, a notification or recovery ────────────
    private evidence(reason: string, L: AppleLocked, tx: AppleTransaction | undefined, extra: Evidence = {}): Evidence {
        const price = typeof tx?.price === 'number' && tx.currency === 'CNY' ? tx.price / 10 : null;
        return { reason, channel: 'apple', merchant: this.config.bundleId, out_trade_no: L.order.id, transaction_id: typeof tx?.transactionId === 'string' ? tx.transactionId : L.apple.transaction_id,
            expected_total: L.order.snapshot.config.amount_minor, observed_total: price, order_status: L.order.status, delivered: !!L.apple.delivered_at,
            trade_state: typeof tx?.environment === 'string' ? tx.environment : null, observed_at: new Date().toISOString(), ...extra };
    }
    /** Stops the order for a person and writes the fact they will read. A reason already held is kept. */
    private async hold(scope: AppleScope, L: AppleLocked, reason: string, tx: AppleTransaction | undefined, peer: string | null = null) {
        const stored = await scope.apple.hold(L.order.id, reason);
        await scope.payments.openReview({ id: 'prv_' + randomUUID().replaceAll('-', ''), accountId: L.account.id, orderId: L.order.id, peerOrderId: peer, kind: reviewKindOf(stored), channel: 'apple', evidence: this.evidence(stored, L, tx, peer ? { peer_order_id: peer } : {}) });
        return stored;
    }
    /** One transaction id belongs to one order: a different id on this order, or this id on another order, holds every order involved. */
    private async conflict(scope: AppleScope, L: AppleLocked, tx: AppleTransaction, peerId: string | undefined) {
        await scope.apple.holdAll([L.order.id, ...(peerId ? [peerId] : [])], CONFLICT);
        await this.hold(scope, L, CONFLICT, tx, peerId ?? null);
        if (peerId) {
            const owner = await scope.apple.ownerOf(peerId), peer = owner && await scope.apple.view(owner, peerId);
            if (peer) await scope.payments.openReview({ id: 'prv_' + randomUUID().replaceAll('-', ''), accountId: owner, orderId: peerId, peerOrderId: L.order.id, kind: 'trade_contested', channel: 'apple',
                evidence: { reason: CONFLICT, channel: 'apple', merchant: this.config.bundleId, out_trade_no: peerId, transaction_id: peer.apple.transaction_id, expected_total: peer.order.snapshot.config.amount_minor, observed_total: null,
                    order_status: peer.order.status, delivered: !!peer.apple.delivered_at, trade_state: null, observed_at: new Date().toISOString(), peer_order_id: L.order.id } });
        }
        return CONFLICT;
    }
    private recordedOf(tx: AppleTransaction) {
        return { transactionId: tx.transactionId as string, originalTransactionId: optionalText(tx.originalTransactionId, 64), storefront: optionalText(tx.storefront, 16), currency: optionalText(tx.currency, 8),
            price: Number.isSafeInteger(tx.price) ? tx.price as number : null, purchasedAtMs: Number.isSafeInteger(tx.purchaseDate) && (tx.purchaseDate as number) > 0 ? tx.purchaseDate as number : null,
            environment: tx.environment as AppleConfig['environment'] };
    }
    /** The checks every transaction passes before it may change an order: it belongs to this server, this order, and no other order claims it. */
    private async admit(scope: AppleScope, L: AppleLocked, tx: AppleTransaction, accountId: string | undefined): Promise<{ stop: SettleResult } | { ok: true; verdict: ReturnType<typeof classify> }> {
        const kind = kindOf(L.order.snapshot);
        const verdict = classify(tx, { id: L.order.id, account_id: L.order.account_id, snapshot: L.order.snapshot }, this.config, accountId);
        if ('reject' in verdict) return { stop: { status: L.order.status, kind, reject: verdict.reject } };
        if (typeof tx.transactionId !== 'string' || !TRANSACTION_ID.test(tx.transactionId)) return { stop: { status: L.order.status, kind, reject: { http: 400, code: 'invalid_transaction' } } };
        const id = tx.transactionId, held = (review: string): { stop: SettleResult } => ({ stop: { status: L.order.status, kind, review } });
        if (L.apple.transaction_id && L.apple.transaction_id !== id) return held(await this.conflict(scope, L, tx, await scope.apple.transactionOwner(id)));
        if (!L.apple.transaction_id) {
            // Two first claims of one id queue here, so the second one sees the first owner.
            await scope.apple.lockTransaction(id);
            const peer = await scope.apple.transactionOwner(id);
            if (peer && peer !== L.order.id) return held(await this.conflict(scope, L, tx, peer));
        }
        if (L.apple.review) return held(L.apple.review);
        return { ok: true, verdict };
    }
    private async settle(scope: AppleScope, { orderId, tx, source, accountId }: { orderId: string; tx: AppleTransaction; source: 'client' | 'notify' | 'recovery'; accountId?: string }): Promise<SettleResult> {
        const L = await scope.apple.lock(orderId);
        if (!L) throw missing();
        const kind = kindOf(L.order.snapshot), status = L.order.status;
        const admitted = await this.admit(scope, L, tx, accountId);
        if ('stop' in admitted) return admitted.stop;
        // Refunded, revoked or already delivered: the answer is the current state, whatever arrives again.
        if (status === 'refunded' || L.apple.revoked_at || L.apple.delivered_at) return { status, kind, replay: true, revoked: !!L.apple.revoked_at };
        if ('review' in admitted.verdict) { await scope.apple.record(orderId, this.recordedOf(tx)); return { status, kind, review: await this.hold(scope, L, admitted.verdict.review, tx) }; }
        const snapshot = L.order.snapshot, c = this.config;
        const consistent = L.apple.source_digest.equals(L.digest) && L.apple.bundle_id === c.bundleId && L.apple.environment === c.environment && L.order.product_id === snapshot.id
            && L.apple.product_id === snapshot.config.apple_product_id && (snapshot.kind === 'credits' || snapshot.kind === 'membership') && L.account.product_status !== 'deactivated';
        if (!consistent || !(status === 'pending' || status === 'cancelled')) { await scope.apple.record(orderId, this.recordedOf(tx)); return { status, kind, review: await this.hold(scope, L, MISMATCH, tx) }; }
        // Pending, or cancelled and never delivered (a purchase that was verified late): deliver.
        await scope.apple.record(orderId, this.recordedOf(tx));
        const expected = snapshot.config.amount_minor * 10;
        if (tx.currency === 'CNY' && tx.price !== expected) console.warn('apple_price_mismatch', { order: orderId, price: tx.price, expected, source });
        await this.deliver(scope, L);
        return { status: 'paid', kind, replay: false };
    }
    /** Delivery rides the same transaction as the record of the purchase: the credit, the paid order and `delivered_at` commit together or not at all. */
    private async deliver(scope: AppleScope, L: AppleLocked) {
        const { account, order } = L, p = scope.payments, config = order.snapshot.config;
        if (order.snapshot.kind === 'membership') {
            await p.extendMembership({ id: 'entitlement_' + randomUUID().replaceAll('-', ''), accountId: account.id, orderId: order.id, sku: order.product_id, days: config.days!, config: { days: config.days, label: order.snapshot.name } });
            if (config.opening_points) await scope.ledger.reward(account, { source: config.opening_source!, operationId: 'reward:membership-opening:' + order.id, points: config.opening_points, reason: 'membership_opening', metadata: { order_id: order.id } });
        }
        else {
            const grant = grantOf(order.snapshot, await p.paidBefore(account.id, order.product_id, order.id));
            await scope.ledger.credit(account, { operationId: 'order:' + order.id, amount: grant.points * POINT, reason: 'apple_topup',
                metadata: { order_id: order.id, bonus: grant.bonus_points * POINT, ...(config.first_recharge ? { first_recharge: grant.first_recharge } : {}) } });
        }
        await p.markPaid(order.id);
        await scope.apple.markDelivered(order.id);
    }
    /**
     * Apple took the purchase back. Nothing is reclaimed: an order not yet delivered is closed for good, and one already delivered is held with
     * a refund ticket, because the decision to take points back belongs to a person.
     */
    private async revoke(scope: AppleScope, { orderId, tx, accountId }: { orderId: string; tx: AppleTransaction; accountId?: string }): Promise<SettleResult> {
        const L = await scope.apple.lock(orderId);
        if (!L) throw missing();
        const kind = kindOf(L.order.snapshot), status = L.order.status;
        const admitted = await this.admit(scope, L, tx, accountId);
        if ('stop' in admitted) return admitted.stop;
        if (L.apple.revoked_at) return { status, kind, replay: true, revoked: true };
        if (!L.apple.transaction_id) await scope.apple.record(orderId, this.recordedOf(tx));
        const at = typeof tx.revocationDate === 'number' && Number.isSafeInteger(tx.revocationDate) ? new Date(tx.revocationDate) : null;
        await scope.apple.markRevoked(orderId, at, Number.isSafeInteger(tx.revocationReason) ? tx.revocationReason as number : null);
        if (L.apple.delivered_at) return { status, kind, revoked: true, review: await this.hold(scope, L, REFUND, tx) };
        if (status === 'pending') await scope.payments.cancelOrder(orderId);
        return { status: 'cancelled', kind, revoked: true };
    }

    // ── Apple's server notifications ─────────────────────────────────────────────────────────────────────
    /**
     * A signed notification, recorded once by its UUID. A purchase is delivered as the client's receipt would be; a refund or revocation is
     * recorded and, when the order was already delivered, held for a person. Anything else is only recorded.
     */
    acceptNotification(body: unknown): Promise<NotificationOutcome> { return this.track(this.accept(body)); }
    private async accept(body: unknown): Promise<NotificationOutcome> {
        if (this.stopping) return 'unavailable';
        if (!body || typeof body !== 'object' || Array.isArray(body) || typeof (body as { signedPayload?: unknown }).signedPayload !== 'string') return 'malformed';
        let outer: Record<string, unknown>, tx: AppleTransaction | undefined;
        try {
            outer = this.verify((body as { signedPayload: string }).signedPayload);
            const data = outer.data;
            if (data && typeof data === 'object' && typeof (data as { signedTransactionInfo?: unknown }).signedTransactionInfo === 'string') tx = this.verify((data as { signedTransactionInfo: string }).signedTransactionInfo) as AppleTransaction;
        }
        catch { return 'unauthorized'; }
        const type = outer.notificationType, subtype = outer.subtype, uuid = outer.notificationUUID, signed = outer.signedDate;
        if (typeof type !== 'string' || typeof uuid !== 'string' || !UUID.test(uuid) || !Number.isSafeInteger(signed) || (subtype !== undefined && typeof subtype !== 'string')) return 'malformed';
        const signedAt = new Date(signed as number);
        await this.unit.transaction(async scope => {
            if (await scope.apple.notification(uuid.toLowerCase())) return;
            const orderId = tx ? orderFromToken(tx.appAccountToken) : undefined;
            const known = orderId && await scope.apple.ownerOf(orderId);
            const outcome = !tx || !['ONE_TIME_CHARGE', 'REFUND', 'REVOKE'].includes(type) ? 'ignored' : !known ? 'unmatched' : await this.notified(scope, type, orderId, tx);
            await scope.apple.insertNotification({ id: uuid.toLowerCase(), type, subtype: (subtype as string | undefined) ?? null, transactionId: typeof tx?.transactionId === 'string' ? tx.transactionId : null, orderId: known ? orderId : null, signedAt, outcome });
        });
        return 'accepted';
    }
    private async notified(scope: AppleScope, type: string, orderId: string, tx: AppleTransaction) {
        const result = type === 'ONE_TIME_CHARGE' ? await this.settle(scope, { orderId, tx, source: 'notify' }) : await this.revoke(scope, { orderId, tx });
        return result.reject ? 'ignored' : result.review ? 'review' : type === 'ONE_TIME_CHARGE' ? (result.replay ? 'replay' : 'settled') : 'revoked';
    }

    // ── recovery: the same settlement, for a transaction already on record ───────────────────────────────
    /** One recorded, undelivered transaction: delivered again if it still matches, otherwise held. Applied from recovery only. */
    async redeliver(orderId: string) {
        return this.track(this.unit.transaction(async scope => {
            const L = await scope.apple.lock(orderId);
            if (!L || !L.apple.transaction_id || L.apple.delivered_at || L.apple.revoked_at || L.apple.review) return false;
            const stored: AppleTransaction = { transactionId: L.apple.transaction_id, originalTransactionId: L.apple.original_transaction_id, bundleId: this.config.bundleId, productId: L.apple.product_id,
                type: L.order.snapshot.kind === 'membership' ? 'Non-Renewing Subscription' : 'Consumable', environment: L.apple.tx_environment ?? L.apple.environment, appAccountToken: L.apple.token,
                storefront: L.apple.storefront, currency: L.apple.currency, price: L.apple.price === null ? undefined : Number(L.apple.price) };
            const result = await this.settle(scope, { orderId, tx: stored, source: 'recovery' });
            return result.status === 'paid' && !result.replay;
        }));
    }
}
