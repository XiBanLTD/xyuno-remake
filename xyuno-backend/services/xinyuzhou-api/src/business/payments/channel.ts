/**
 * What the payment use cases need from a payment channel. The adapters in infrastructure/payments translate a
 * provider's signed protocol into these values; nothing here knows about keys, signatures or HTTP.
 */
export type ChannelName = 'wechat' | 'alipay';
export type TradeType = 'NATIVE' | 'PAGE' | 'JSAPI';

/** The original order as frozen at creation. Channels address a trade only by these values. */
export interface ChannelOrder {
    outTradeNo: string;
    total: number;
    tradeType: TradeType;
    expiresAt: Date;
    description: string;
    transactionId?: string;
    payerHash?: string;
}

/** A signed statement about one trade. Whether it matches the original order is decided by the use case, not the channel. */
export interface TradeObservation {
    outTradeNo: string;
    merchant: string;
    appId: string;
    /** `paid`: money was taken. `refund`: taken and returned. `closed`: the channel closed it. `failed`: the payer's attempt failed. */
    state: 'paid' | 'unpaid' | 'closed' | 'refund' | 'failed' | 'unknown';
    transactionId?: string;
    total?: number;
    currency?: string;
    payerTotal?: number;
    tradeType?: TradeType;
    payerHash?: string;
    /** A close the channel cannot tell from a full refund (Alipay `TRADE_CLOSED`). */
    ambiguousClose?: boolean;
    /** The statement carries a payment time or a positive payer amount. */
    paymentMark?: boolean;
    /** The statement carries refund fields. */
    refundMark?: boolean;
    /** Fields that may be shown to an operator. Never the payer identity, the full notice or a signature. */
    evidence: Record<string, string | number | boolean | null>;
}

export interface RefundSignal {
    outTradeNo: string;
    merchant: string;
    transactionId: string;
    refundId: string;
    outRefundNo: string;
    total: number;
    refund: number;
}

export type QueryResult =
    | { kind: 'trade'; observation: TradeObservation }
    /** The channel says it has no such trade. Not a reason to release the number. */
    | { kind: 'absent'; code: string }
    /** A signed error answer that does not describe the trade; retry later. */
    | { kind: 'failed'; code: string };

export type CloseResult =
    | { kind: 'closed'; transactionId?: string }
    | { kind: 'rejected'; code: string };

export type CreateResult = { kind: 'code'; codeUrl: string } | { kind: 'rejected'; code: string };

export type VerifiedNotification =
    | { kind: 'trade'; id: string; observation: TradeObservation }
    | { kind: 'refund'; id: string; refund: RefundSignal };

export interface NotificationRequest { contentType: string | undefined; contentEncoding: string | undefined; headers: Readonly<Record<string, string | undefined>>; body: Buffer }
export interface NotificationReply { status: number; contentType: string; body: string }

export interface PaymentChannel {
    readonly channel: ChannelName;
    /** `mchid` for WeChat, `seller` for Alipay. */
    readonly merchant: string;
    readonly appId: string;
    readonly tradeType: TradeType;
    /** The wait the channel needs between taking an order and being willing to show it, in milliseconds. */
    readonly minimumLifetimeMs: number;
    /** Sends the order to the channel. Call only after the "may have been sent" mark is committed; never retry with another number. */
    create(order: ChannelOrder): Promise<CreateResult>;
    /** A signed page address built locally; nothing is sent. */
    page(order: ChannelOrder, subject: string): { url: string } | undefined;
    lookup(order: ChannelOrder): Promise<QueryResult>;
    close(order: ChannelOrder): Promise<CloseResult>;
    verifyNotification(request: NotificationRequest): VerifiedNotification;
    reply(outcome: 'accepted' | 'rejected', status: number): NotificationReply;
}

/** The request left, or its answer came back, in a state that proves nothing. The order number stays reserved. */
export class PaymentResultUnknown extends Error {
    constructor(readonly reason: string) { super('payment_result_unknown:' + reason); }
}

/** A notification the channel layer refuses before any order is read. `status` is the HTTP status to answer. */
export class NotificationRejected extends Error {
    /** `outTradeNo` and `evidence` are set when a signed notice contradicts our merchant or shape: the order it names is held. */
    constructor(readonly status: number, readonly reason: string, readonly outTradeNo?: string, readonly evidence?: Record<string, string | number | null>) { super('notification_rejected:' + reason); }
}

/** Alipay amounts are decimal strings of yuan; the order is in fen. */
export function fen(value: unknown): number | undefined {
    if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(value)) return undefined;
    const [integer, fraction = ''] = value.split('.');
    const amount = Number(integer) * 100 + Number(fraction.padEnd(2, '0'));
    return amount <= 2147483647 ? amount : undefined;
}
