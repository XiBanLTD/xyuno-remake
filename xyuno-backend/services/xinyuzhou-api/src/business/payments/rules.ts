import { fields, requireValue } from '../rules.js';
import type { ChannelName, TradeObservation } from './channel.js';
import type { Attempt, Evidence, Offer, OfferSnapshot, OrderRowView, PayOrder, Receipt, ReviewKind } from '../ports/payments.js';
/** Payment rules that need no database and no channel: quotes, what a signed statement means for an order, and the order's public face. */
export const QUOTE_SHIFT = 2 ** 52;
export const ORDER_LIFETIME_SECONDS = 15 * 60;
export const LEASE_SECONDS = 20;
export const MAX_FAILURES = 8;
export const POLL_SECONDS = 15;

/** The bonus a purchase carries now, and the revision a client must echo back to buy it. */
export function quoteOf(offer: Offer, firstEligible: boolean) {
    const first = firstEligible && offer.first_bonus_points > 0;
    const bonus = offer.kind === 'credits' ? (first ? offer.first_bonus_points : offer.regular_bonus_points) : 0;
    // A repeat purchase of a pack with a first gift is quoted above 2^52, so a stale first-gift quote can never match it.
    const revision = offer.revision + (offer.kind === 'credits' && offer.first_bonus_points > 0 && !firstEligible ? QUOTE_SHIFT : 0);
    return { revision, bonus_points: bonus, points: offer.base_points + bonus, first_recharge: first };
}
export function snapshotOf(offer: Offer, firstEligible: boolean, opening?: { points: number; source: string }): OfferSnapshot {
    const quote = quoteOf(offer, firstEligible);
    const common = { v: 'merchant' as const, revision: offer.revision, amount_minor: offer.amount_minor, currency: 'CNY' as const, channels: offer.channels };
    const config = offer.kind === 'credits'
        ? { ...common, base_points: offer.base_points, first_bonus_points: offer.first_bonus_points, regular_bonus_points: offer.regular_bonus_points,
            bonus_points: quote.bonus_points, points: quote.points, first_recharge: quote.first_recharge }
        : { ...common, days: offer.days!, ...(opening && opening.points > 0 ? { opening_points: opening.points, opening_source: opening.source } : {}) };
    return { id: offer.sku, tenant_id: offer.tenant_id, name: offer.name, kind: offer.kind, price: 0, config };
}
/** A month card's gifts in the shape the player's membership page reads. The daily gift is the check-in, claimed once a day for the term. */
export function rewardPolicy(tier: { id: string; opening: number; daily: number }, days: number, sources: Record<string, { bucket: string }>) {
    const asset = (points: number, bucket: string) => ({ bucket, points, asset: 'reward' as const, scope: 'wallet_reward' as const, expiry_days: null, refund: 'keep' as const });
    return { version: 1 as const, opening: asset(tier.opening, sources[`${tier.id}:opening`]?.bucket ?? 'general'), daily: asset(tier.daily, 'timed_general'), renewal: 'each_payment' as const, daily_limit: days + 1 };
}
export const paymentTitle = (snapshot: OfferSnapshot) => snapshot.config.first_recharge && snapshot.config.bonus_points
    ? `${snapshot.config.base_points}电量充值（本档首赠仅限首笔到账）` : snapshot.name;
/** Points granted when the order is delivered. A first gift only goes to the first paid order of the pack. */
export function grantOf(snapshot: OfferSnapshot, hadPaidBefore: boolean) {
    const c = snapshot.config, base = c.base_points ?? 0;
    const first = !!c.first_recharge && !hadPaidBefore;
    const bonus = first ? (c.first_bonus_points ?? 0) : (c.regular_bonus_points ?? 0);
    return { points: base + bonus, bonus_points: bonus, first_recharge: first };
}

const REFUND = new Set(['refund', 'refund_mismatch', 'closed_after_payment', 'closed_unconfirmed']);
const CONTESTED = new Set(['receipt_mismatch', 'duplicate_reference', 'notification_reused']);
export const reviewKindOf = (reason: string): ReviewKind => REFUND.has(reason) ? 'refund_signal' : CONTESTED.has(reason) ? 'trade_contested' : 'discrepancy';

export function consistent(a: Attempt, o: PayOrder) {
    const c = o.snapshot.config;
    return a.snapshot_matches && o.id === 'order_' + a.out_trade_no && o.product_id === o.snapshot.id && c.amount_minor === a.total
        && a.currency === 'CNY' && c.currency === 'CNY' && c.channels.includes(a.channel);
}
export type Source = 'notify' | 'query' | 'close';
export type Verdict =
    | { kind: 'hold'; reason: string; review: ReviewKind; evidence: Evidence }
    | { kind: 'paid' } | { kind: 'unpaid' } | { kind: 'closed' } | { kind: 'ignore' };
/** The facts an operator may see about a held order. No payer identity, no signature, no full notice. */
export function evidenceOf(reason: string, a: Attempt, o: PayOrder, r: Receipt | undefined, v: TradeObservation | undefined, extra: Evidence = {}): Evidence {
    return { reason, channel: a.channel, merchant: a.merchant, out_trade_no: a.out_trade_no, expected_total: a.total, order_status: o.status,
        attempt_state: a.state, delivered: a.state === 'delivered', transaction_id: r?.transaction_id ?? v?.transactionId ?? null,
        observed_total: v?.total ?? null, payer_total: v?.payerTotal ?? r?.payer_total ?? null, trade_state: v?.state ?? null,
        observed_at: new Date().toISOString(), ...(v ? Object.fromEntries(Object.entries(v.evidence).filter(([key]) => ['trade_status', 'trade_no', 'has_refund_fields', 'has_payment_time'].includes(key))) : {}), ...extra };
}
/**
 * What a signed statement about the trade means for the order. `hold` stops the order for a person; `paid` is a payment fact
 * that matches the frozen order; the rest leave the order's money untouched.
 */
export function evaluate(a: Attempt, o: PayOrder, r: Receipt | undefined, v: TradeObservation): Verdict {
    const hold = (reason: string): Verdict => ({ kind: 'hold', reason, review: reviewKindOf(reason), evidence: evidenceOf(reason, a, o, r, v) });
    if (!consistent(a, o)) return hold('snapshot_mismatch');
    if (v.outTradeNo !== a.out_trade_no || v.merchant !== a.merchant || v.appId !== a.app_id) return hold('identity_or_amount');
    if ((v.currency !== undefined && v.currency !== 'CNY') || (v.total !== undefined && v.total !== a.total)
        || ((v.state === 'paid' || v.state === 'refund') && v.total === undefined) || (v.tradeType !== undefined && v.tradeType !== a.trade_type)) return hold('identity_or_amount');
    if (r && v.transactionId !== undefined && v.transactionId !== r.transaction_id) return hold('receipt_mismatch');
    if (v.payerTotal !== undefined && (v.payerTotal < 0 || v.payerTotal > a.total)) return hold('payer_amount');
    if (r?.payer_total != null && v.payerTotal !== undefined && v.state !== 'unpaid' && v.payerTotal !== r.payer_total) return hold('payer_amount');
    if (v.state === 'refund' || v.refundMark) return hold('refund');
    if (v.state === 'failed') return hold('payer_error');
    if (v.state === 'unknown') return hold('unrecognised_status');
    const held = !!a.review && a.review !== 'retry_limit';
    const settled = !!r || a.state === 'received' || a.state === 'delivered';
    if (v.state === 'closed') {
        if (v.ambiguousClose) {
            if (settled || v.paymentMark) return hold('closed_after_payment');
            if (a.state === 'closed' && o.status === 'cancelled' && !a.review) return { kind: 'ignore' };
            return hold('closed_unconfirmed');
        }
        if (settled) return hold('closed_after_receipt');
        return held ? { kind: 'ignore' } : { kind: 'closed' };
    }
    if (v.state === 'unpaid') {
        if (v.paymentMark) return hold('unexpected_payment');
        return held || settled || a.state === 'closed' ? { kind: 'ignore' } : { kind: 'unpaid' };
    }
    if (a.state === 'ready') return hold('payment_without_issue');
    if (a.state === 'closed' || a.closed_at || !['pending', 'paid'].includes(o.status)) return hold('payment_after_close');
    if ((a.state === 'delivered') !== (o.status === 'paid')) return hold('delivery_mismatch');
    return held ? { kind: 'ignore' } : { kind: 'paid' };
}

/** A held order is not a paid order, whatever the channel said: the player sees it as still awaiting. */
export function projectOrder(view: OrderRowView) {
    const a = view.attempt, o = view, c = o.snapshot.config;
    const delivered = !!view.receipt?.delivered_at;
    const review = !!a && (!!a.review || (o.status === 'paid' && !delivered) || (o.status === 'cancelled' && a.state !== 'closed'));
    const settled = o.status === 'paid' && delivered && !review;
    const status = review && !settled ? (o.status === 'refunded' ? 'refunded' : 'awaiting_payment') : o.status === 'pending' ? 'awaiting_payment' : o.status === 'cancelled' ? 'closed' : o.status;
    const verifiedCash = settled && !o.refunded_at && view.receipt!.payer_total != null && view.receipt!.total === c.amount_minor ? view.receipt!.payer_total : undefined;
    return {
        order_id: o.id, sku: o.product_id, pack_name: o.snapshot.name, pack_revision: c.revision,
        channel: a?.channel ?? 'test', payment_client: 'qr', payment_review_pending: review,
        ...(status === 'awaiting_payment' && a ? { payment_deadline: a.expires_at.toISOString() } : {}),
        status, created_at: o.created_at, paid_at: review && !settled ? null : o.paid_at, amount_minor: c.amount_minor, first_recharge: !!c.first_recharge,
        ...(verifiedCash !== undefined ? { payer_total_minor: verifiedCash } : {}), merchant_refund_minor: o.refunded_at ? c.amount_minor : 0,
        ...(o.snapshot.kind === 'membership'
            ? { kind: 'membership', membership_duration_days: c.days, membership_starts_at: view.membership?.starts_at ?? null, membership_expires_at: view.membership?.expires_at ?? null,
                membership_rewards: { opening_points: c.opening_points ?? 0, daily_points: 0, net_points: o.status === 'paid' ? c.opening_points ?? 0 : 0 } }
            : { points: c.points, bonus_points: c.bonus_points, credited_points: view.paid_at ? String(grantOfStored(view)) : null, repaid_shortfall_points: '0', reclaimed_principal_points: o.refunded_at ? String(c.points) : '0' }),
    };
}
// The points the order credited are whatever delivery recorded; before that, the quote.
const grantOfStored = (view: OrderRowView) => view.delivered_total ?? view.snapshot.config.points ?? 0;

export interface OfferInput { sku: string; expected_revision: number; kind: 'credits' | 'membership'; name: string; amount_minor: number; base_points: number; first_bonus_points: number; regular_bonus_points: number; days: number | null; channels: ChannelName[]; enabled: boolean }
const whole = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
/** An operator's offer lines. Everything is checked here, before any revision is read: amounts in fen, points whole, channels the two we have. */
export function validateOffers(body: unknown): { tenant: string | null; items: OfferInput[] } {
    fields(body, ['tenant_id', 'items']);
    requireValue(body.tenant_id === undefined || (typeof body.tenant_id === 'string' && /^(?:\*|[A-Za-z0-9][A-Za-z0-9._:-]{0,159})$/.test(body.tenant_id)), 'invalid_offer', '租户范围无效。');
    requireValue(Array.isArray(body.items) && body.items.length >= 1 && body.items.length <= 50, 'invalid_offer', '请提交 1 至 50 个商品。');
    const seen = new Set<string>(), items: OfferInput[] = [];
    for (const row of body.items as unknown[]) {
        fields(row, ['sku', 'expected_revision', 'kind', 'name', 'amount_minor', 'base_points', 'first_bonus_points', 'regular_bonus_points', 'days', 'channels', 'enabled']);
        const { sku, kind, name, channels } = row;
        requireValue(typeof sku === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(sku) && !seen.has(sku), 'invalid_offer', '商品编号无效或重复。');
        requireValue(kind === 'credits' || kind === 'membership', 'invalid_offer', '商品类型须为电量包或月卡。');
        requireValue(typeof name === 'string' && name.trim().length > 0 && Buffer.byteLength(name.trim()) <= 127, 'invalid_offer', '商品名称须为 1 至 127 字节。');
        requireValue(whole(row.expected_revision, 0, 2 ** 31 - 1), 'invalid_offer', '请提交当前版本号。');
        requireValue(whole(row.amount_minor, 1, 2147483647), 'invalid_offer', '售价须为 1 至 2147483647 分的整数。');
        const first = row.first_bonus_points ?? 0, regular = row.regular_bonus_points ?? 0, base = row.base_points ?? 0;
        requireValue(whole(base, 0, 1_000_000) && whole(first, 0, 1_000_000) && whole(regular, 0, 1_000_000), 'invalid_offer', '电量须为 0 至 1,000,000 的整数点。');
        const days = row.days ?? null;
        if (kind === 'credits') requireValue(base as number > 0 && days === null && (base as number) + (first as number) <= 1_000_000 && (base as number) + (regular as number) <= 1_000_000, 'invalid_offer', '电量包的本金须大于 0，本金加赠电不超过 1,000,000 点，不设天数。');
        else requireValue(days !== null && whole(days, 1, 3660) && base === 0 && first === 0 && regular === 0, 'invalid_offer', '月卡须设 1 至 3660 天，不设电量与赠电。');
        requireValue(Array.isArray(channels) && channels.length <= 2 && new Set(channels).size === channels.length && channels.every(c => c === 'wechat' || c === 'alipay'), 'invalid_offer', '支付渠道只能是微信、支付宝，且不重复。');
        requireValue(typeof row.enabled === 'boolean', 'invalid_offer', '请说明是否上架。');
        seen.add(sku as string);
        items.push({ sku: sku as string, expected_revision: row.expected_revision as number, kind, name: (name as string).trim(), amount_minor: row.amount_minor as number, base_points: base as number,
            first_bonus_points: first as number, regular_bonus_points: regular as number, days: days as number | null, channels: [...(channels as ChannelName[])].sort(), enabled: row.enabled });
    }
    return { tenant: (body.tenant_id as string | undefined) ?? null, items: items.sort((a, b) => a.sku < b.sku ? -1 : 1) };
}
export const sameOffer = (a: OfferInput, b: Offer) => a.kind === b.kind && a.name === b.name && a.amount_minor === b.amount_minor && a.base_points === b.base_points
    && a.first_bonus_points === b.first_bonus_points && a.regular_bonus_points === b.regular_bonus_points && a.days === b.days && a.enabled === b.enabled
    && JSON.stringify(a.channels) === JSON.stringify([...b.channels].sort());
