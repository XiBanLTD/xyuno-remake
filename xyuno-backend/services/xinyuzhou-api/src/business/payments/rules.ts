import type { TradeObservation } from './channel.js';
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
