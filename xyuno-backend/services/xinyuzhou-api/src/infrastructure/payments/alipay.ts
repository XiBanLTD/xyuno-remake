import { sign, verify, type KeyObject } from 'node:crypto';
import { NotificationRejected, PaymentResultUnknown, fen } from '../../business/payments/channel.js';
import type { ChannelOrder, CloseResult, CreateResult, NotificationReply, NotificationRequest, PaymentChannel, QueryResult, TradeObservation, VerifiedNotification } from '../../business/payments/channel.js';
import { notifyUrl, pattern, rsaPair, readJsonObject, readSmallFile } from './keys.js';
import type { Transport } from './wechat.js';
/**
 * Alipay desktop page payment (`alipay.trade.page.pay`), RSA2. Follows V4 `alipay/channel.mjs` and `notify.mjs`.
 * The page request is signed locally and handed to the payer's browser; the server only queries and closes.
 */
export interface AlipayMerchant { appid: string; seller: string; notifyUrl: string; desktopPage: boolean; privateKey: KeyObject; publicKey: KeyObject }
const gateway = 'https://openapi.alipay.com/gateway.do';
const maxResponse = 256 * 1024;
export const requestTimeoutMs = 5000;
export const minimumLifetimeMs = 66_000;
const configKeys = ['appid', 'seller', 'privateKeyFile', 'publicKeyFile', 'notifyUrl', 'desktopPage'];
export function loadAlipayMerchant(file: string | undefined): AlipayMerchant | undefined {
    if (!file) return undefined;
    try {
        const config = readJsonObject(file, configKeys);
        const { privateKey, publicKey } = rsaPair(readSmallFile(config.privateKeyFile), readSmallFile(config.publicKeyFile));
        if (config.desktopPage !== undefined && typeof config.desktopPage !== 'boolean') throw Error('invalid_config');
        return { appid: pattern(config.appid, /^\d{16}$/), seller: pattern(config.seller, /^\d{16}$/), notifyUrl: notifyUrl(config.notifyUrl),
            desktopPage: config.desktopPage === true, privateKey, publicKey };
    } catch {
        console.warn('alipay_config_invalid');
        return undefined;
    }
}
const beijing = (date: number | Date) => new Date(+date + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
export const canonical = (fields: Record<string, string>) => Object.keys(fields).sort().map(key => key + '=' + fields[key]).join('&');
export function authentic(key: KeyObject, data: string, signature: unknown) {
    return typeof signature === 'string' && /^[A-Za-z0-9+/]{342}==$/.test(signature) && verify('RSA-SHA256', Buffer.from(data), key, Buffer.from(signature, 'base64'));
}
function parameters(merchant: AlipayMerchant, method: string, biz: unknown, extra: Record<string, string> = {}) {
    const fields: Record<string, string> = { app_id: merchant.appid, method: 'alipay.trade.' + method, charset: 'utf-8', format: 'JSON',
        sign_type: 'RSA2', timestamp: beijing(Date.now()), version: '1.0', biz_content: JSON.stringify(biz), ...extra };
    const signature = sign('RSA-SHA256', Buffer.from(canonical(fields)), merchant.privateKey);
    return new URLSearchParams({ ...fields, sign: signature.toString('base64') });
}
/**
 * The platform signs exactly one JSON object, with its original whitespace. Reject a response with an ambiguous
 * top-level key, a duplicate inside the signed node, an extra top-level key, or a missing or bad signature.
 */
export function signedNode(text: string, method: string, key: KeyObject): Record<string, unknown> {
    const name = 'alipay_trade_' + method + '_response';
    const envelope = JSON.parse(text) as Record<string, unknown>;
    const token = /"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g;
    const stack: { keys: Set<string>; last?: string }[] = [];
    let start: number | undefined, raw: string | undefined;
    for (const m of text.matchAll(token)) {
        const word = m[0], at = m.index!;
        if (word === '{' || word === '[') {
            if (stack.length === 1 && stack[0].last === name) start = at;
            stack.push({ keys: new Set() });
        } else if (word === '}' || word === ']') {
            stack.pop();
            if (stack.length === 1 && start !== undefined) { raw = text.slice(start, at + 1); start = undefined; }
        } else if (word[0] === '"' && /^\s*:/.test(text.slice(at + word.length))) {
            const parent = stack.at(-1)!, field = JSON.parse(word) as string;
            if (parent.keys.has(field)) throw Error('ambiguous');
            parent.keys.add(field);
            parent.last = field;
        }
    }
    if (!raw || !raw.startsWith('{') || Object.keys(envelope).some(k => k !== name && k !== 'sign') || !authentic(key, raw, envelope.sign)) throw Error('bad_signature');
    return JSON.parse(raw) as Record<string, unknown>;
}
/** A notification form: UTF-8, decoded once, no duplicate field, signature over the sorted rest. */
export function verifiedForm(bytes: Buffer, key: KeyObject): Record<string, string> | undefined {
    const input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const decode = (part: string) => decodeURIComponent(part.replaceAll('+', ' '));
    const fields: Record<string, string> = Object.create(null);
    for (const pair of input.split('&')) {
        const i = pair.indexOf('=');
        if (i < 1) throw Error('invalid_field');
        const name = decode(pair.slice(0, i));
        if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(name) || Object.hasOwn(fields, name)) throw Error('invalid_field');
        fields[name] = decode(pair.slice(i + 1));
    }
    const { sign: signature, sign_type: type, ...data } = fields;
    if (type !== 'RSA2' || !authentic(key, canonical(data), signature)) return undefined;
    if (data.charset && data.charset.toLowerCase() !== 'utf-8') return undefined;
    return data;
}
const states: Record<string, TradeObservation['state']> = { TRADE_SUCCESS: 'paid', TRADE_FINISHED: 'paid', WAIT_BUYER_PAY: 'unpaid', TRADE_CLOSED: 'closed' };
/** Amount text that is present but not an amount is kept as -1, which never equals an order and is never in range. */
const amount = (value: unknown): number | undefined => value === undefined ? undefined : fen(value) ?? -1;
function observation(merchant: AlipayMerchant, v: Record<string, unknown>, notify: boolean): TradeObservation {
    const text = (key: string) => typeof v[key] === 'string' ? v[key] as string : undefined;
    const state = states[String(v.trade_status)] ?? 'unknown';
    const total = amount(v.total_amount), payerTotal = amount(v.buyer_pay_amount);
    const currency = ['currency', 'trans_currency', 'pay_currency'].map(k => v[k]).find(c => c !== undefined && c !== 'CNY');
    const paymentMark = !!(text('gmt_payment') || text('send_pay_date') || (payerTotal !== undefined && payerTotal > 0));
    const refundMark = !!(text('gmt_refund') || text('out_biz_no') || ['refund_fee', 'refund_amount', 'refund_money'].some(k => v[k] != null && fen(v[k]) !== 0));
    return { outTradeNo: text('out_trade_no') ?? '', merchant: notify ? text('seller_id') ?? '' : text('seller_id') ?? merchant.seller,
        appId: notify ? text('app_id') ?? '' : text('app_id') ?? merchant.appid, state, transactionId: text('trade_no'), total,
        currency: currency === undefined ? 'CNY' : String(currency), payerTotal, paymentMark, refundMark, ambiguousClose: state === 'closed',
        evidence: { trade_status: text('trade_status') ?? null, trade_no: text('trade_no') ?? null, total: total ?? null, payer_total: payerTotal ?? null,
            has_payment_time: !!(text('gmt_payment') || text('send_pay_date')), has_refund_fields: refundMark } };
}
export function createAlipay(merchant: AlipayMerchant, { transport = fetch, timeoutMs = requestTimeoutMs }: { transport?: Transport; timeoutMs?: number } = {}): PaymentChannel {
    async function call(method: 'query' | 'close', number: string): Promise<Record<string, unknown>> {
        try {
            const response = await transport(gateway, { method: 'POST', body: parameters(merchant, method, { out_trade_no: number }), redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
            if (!response.ok || !response.body) { await response.body?.cancel(); throw Error('unknown'); }
            let size = 0;
            const chunks: Buffer[] = [];
            for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
                if ((size += bytes.length) > maxResponse) throw Error('over_limit');
                chunks.push(Buffer.from(bytes));
            }
            return signedNode(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), method, merchant.publicKey);
        } catch (error) { throw new PaymentResultUnknown(error instanceof Error ? error.message : 'unknown'); }
    }
    const failureCode = (node: Record<string, unknown>) => String(node.sub_code ?? node.code ?? 'unknown');
    return {
        channel: 'alipay', merchant: merchant.seller, appId: merchant.appid, tradeType: 'PAGE', minimumLifetimeMs,
        async create(): Promise<CreateResult> { return { kind: 'rejected', code: 'not_supported' }; },
        page(order: ChannelOrder, subject: string) {
            const params = parameters(merchant, 'page.pay', { out_trade_no: order.outTradeNo, product_code: 'FAST_INSTANT_TRADE_PAY',
                total_amount: Math.floor(order.total / 100) + '.' + String(order.total % 100).padStart(2, '0'), subject, seller_id: merchant.seller,
                qr_pay_mode: '4', qrcode_width: 200, time_expire: beijing(order.expiresAt) }, { notify_url: merchant.notifyUrl });
            return { url: gateway + '?' + params };
        },
        async lookup(order): Promise<QueryResult> {
            const node = await call('query', order.outTradeNo);
            if (node.code !== '10000') return node.sub_code === 'ACQ.TRADE_NOT_EXIST' ? { kind: 'absent', code: 'ACQ.TRADE_NOT_EXIST' } : { kind: 'failed', code: failureCode(node) };
            return { kind: 'trade', observation: observation(merchant, node, false) };
        },
        async close(order): Promise<CloseResult> {
            const node = await call('close', order.outTradeNo);
            if (node.code !== '10000') return { kind: 'rejected', code: failureCode(node) };
            if (node.out_trade_no !== undefined && node.out_trade_no !== order.outTradeNo) return { kind: 'rejected', code: 'close_mismatch' };
            return { kind: 'closed', transactionId: typeof node.trade_no === 'string' ? node.trade_no : undefined };
        },
        verifyNotification(req: NotificationRequest): VerifiedNotification {
            if (!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(req.contentType ?? '') || req.contentEncoding) throw new NotificationRejected(415, 'content');
            let value: Record<string, string> | undefined;
            try { value = verifiedForm(req.body, merchant.publicKey); } catch { throw new NotificationRejected(400, 'malformed'); }
            if (!value) throw new NotificationRejected(401, 'signature');
            if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value.notify_id || '') || !/^[a-f0-9]{32}$/.test(value.out_trade_no || '')) throw new NotificationRejected(400, 'malformed');
            return { kind: 'trade', id: value.notify_id, observation: observation(merchant, value, true) };
        },
        reply(outcome, status): NotificationReply {
            return { status: outcome === 'accepted' ? 200 : status, contentType: 'text/plain; charset=utf-8', body: outcome === 'accepted' ? 'success' : 'failure' };
        },
    };
}
