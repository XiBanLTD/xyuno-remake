import { createDecipheriv, createHash, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { NotificationRejected, PaymentResultUnknown } from '../../business/payments/channel.js';
import type { ChannelOrder, CloseResult, CreateResult, NotificationReply, NotificationRequest, PaymentChannel, QueryResult, RefundSignal, TradeObservation, VerifiedNotification } from '../../business/payments/channel.js';
import { notifyUrl, pattern, rsaPair, readJsonObject, readSmallFile } from './keys.js';
/**
 * WeChat Pay APIv3, Native trade type. Follows V4 `wechat-native/protocol.mjs`, `channel.mjs` and `notify.mjs`.
 * Every answer, including an error answer, is verified against the merchant's platform public key before it is read.
 */
export interface WechatMerchant {
    appid: string; mchid: string; serial: string; publicKeyId: string; notifyUrl: string;
    privateKey: KeyObject; publicKey: KeyObject; key: Buffer;
}
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
const host = 'https://api.mch.weixin.qq.com';
const tradeNo = /^[a-zA-Z0-9_-]{6,32}$/;
const transactionIdPattern = /^\d{1,32}$/;
const maxResponse = 256 * 1024;
export const requestTimeoutMs = 5000;
// Native raises a shorter deadline to one minute. Reserve the whole request timeout and one second of timestamp precision.
export const minimumLifetimeMs = 60_000 + requestTimeoutMs + 1000;
const configKeys = ['appid', 'mchid', 'serial', 'publicKeyId', 'privateKeyFile', 'publicKeyFile', 'apiV3KeyFile', 'notifyUrl'];
export function loadWechatMerchant(file: string | undefined): WechatMerchant | undefined {
    if (!file) return undefined;
    try {
        const config = readJsonObject(file, configKeys);
        const { privateKey, publicKey } = rsaPair(readSmallFile(config.privateKeyFile), readSmallFile(config.publicKeyFile));
        const key = readSmallFile(config.apiV3KeyFile);
        if (key.length !== 32) throw Error('invalid_key');
        return { appid: pattern(config.appid, /^[a-zA-Z0-9]{1,32}$/), mchid: pattern(config.mchid, /^\d{1,32}$/),
            serial: pattern(config.serial, /^[A-Fa-f0-9]{1,64}$/), publicKeyId: pattern(config.publicKeyId, /^PUB_KEY_ID_\d{1,64}$/),
            notifyUrl: notifyUrl(config.notifyUrl), privateKey, publicKey, key };
    } catch {
        console.warn('wechat_config_invalid');
        return undefined;
    }
}
function parseJson(bytes: Buffer): unknown { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
const record = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_body');
    return value as Record<string, unknown>;
};
function authorization(merchant: WechatMerchant, method: string, path: string, body: string) {
    const nonce = randomBytes(16).toString('hex'), timestamp = Math.floor(Date.now() / 1000);
    const message = [method, path, timestamp, nonce, body, ''].join('\n');
    const signature = sign('RSA-SHA256', Buffer.from(message), merchant.privateKey).toString('base64');
    return 'WECHATPAY2-SHA256-RSA2048 ' + [`mchid="${merchant.mchid}"`, `nonce_str="${nonce}"`, `timestamp="${timestamp}"`,
        `serial_no="${merchant.serial}"`, `signature="${signature}"`].join(',');
}
/** The signature covers the raw bytes exactly as received; a parsed and re-serialized body proves nothing. */
export function authentic(merchant: WechatMerchant, header: (name: string) => string | null | undefined, raw: Buffer, now = Date.now()) {
    const serial = header('wechatpay-serial'), type = header('wechatpay-signature-type'), nonce = header('wechatpay-nonce');
    const time = header('wechatpay-timestamp'), signature = header('wechatpay-signature');
    if (serial !== merchant.publicKeyId || (type != null && type !== 'WECHATPAY2-SHA256-RSA2048') ||
        !nonce || !/^[\x21-\x2b\x2d-\x7e]{1,64}$/.test(nonce) || !time || !/^\d{10}$/.test(time) ||
        Math.abs(Math.floor(now / 1000) - Number(time)) > 300 ||
        !signature || !/^[A-Za-z0-9+/]{342}==$/.test(signature)) return false;
    const message = Buffer.concat([Buffer.from(time + '\n' + nonce + '\n'), raw, Buffer.from('\n')]);
    const bytes = Buffer.from(signature, 'base64');
    return bytes.toString('base64') === signature && verify('RSA-SHA256', message, merchant.publicKey, bytes);
}
const states: Record<string, TradeObservation['state']> = { SUCCESS: 'paid', REFUND: 'refund', NOTPAY: 'unpaid', USERPAYING: 'unpaid', CLOSED: 'closed', REVOKED: 'closed', PAYERROR: 'failed' };
const cash = (value: unknown, positive: boolean): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value > 2147483647 || value < (positive ? 1 : 0)) throw Error('invalid_amount');
    return value;
};
/** A transaction as WeChat describes it. Self-consistency only; the use case compares it with the frozen order. */
function transaction(merchant: WechatMerchant, data: Record<string, unknown>): TradeObservation {
    const state = states[String(data.trade_state)];
    const outTradeNo = data.out_trade_no;
    if (!state || typeof outTradeNo !== 'string' || !tradeNo.test(outTradeNo)) throw Error('invalid_transaction');
    if (data.mchid !== merchant.mchid || data.appid !== merchant.appid) throw Error('wrong_merchant');
    const transactionId = data.transaction_id === undefined ? undefined : String(data.transaction_id);
    if (transactionId !== undefined && !transactionIdPattern.test(transactionId)) throw Error('invalid_transaction');
    const tradeType = data.trade_type;
    if (tradeType !== undefined && tradeType !== 'NATIVE' && tradeType !== 'JSAPI') throw Error('invalid_transaction');
    let total: number | undefined, payerTotal: number | undefined, currency: string | undefined;
    if (data.amount !== undefined) {
        const amount = record(data.amount);
        total = cash(amount.total, true);
        currency = amount.currency === 'CNY' ? 'CNY' : (() => { throw Error('invalid_amount'); })();
        if (amount.payer_total !== undefined) payerTotal = cash(amount.payer_total, false);
        if (amount.payer_currency !== undefined && amount.payer_currency !== 'CNY') throw Error('invalid_amount');
        if (payerTotal !== undefined && payerTotal > total) throw Error('invalid_amount');
    }
    if ((state === 'paid' || state === 'refund') && (!transactionId || total === undefined || !tradeType)) throw Error('invalid_transaction');
    const payer = data.payer && typeof data.payer === 'object' ? (data.payer as Record<string, unknown>).openid : undefined;
    const payerHash = typeof payer === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(payer) ? createHash('sha256').update(payer).digest('hex') : undefined;
    return { outTradeNo, merchant: merchant.mchid, appId: merchant.appid, state, transactionId, total, currency, payerTotal, tradeType, payerHash,
        evidence: { trade_state: String(data.trade_state), transaction_id: transactionId ?? null, total: total ?? null, payer_total: payerTotal ?? null, currency: currency ?? null, trade_type: tradeType ?? null } };
}
function decrypt(merchant: WechatMerchant, raw: Buffer): { id: string; refund: boolean; payload: Record<string, unknown> } {
    const body = record(parseJson(raw));
    const id = body.id, event = body.event_type, resource = record(body.resource);
    if (typeof id !== 'string' || !id || id.length > 64 || (event !== 'TRANSACTION.SUCCESS' && event !== 'REFUND.SUCCESS') || body.resource_type !== 'encrypt-resource') throw Error('invalid_notice');
    const refund = event === 'REFUND.SUCCESS';
    const nonce = resource.nonce, associated = resource.associated_data ?? '', cipher = resource.ciphertext;
    if (resource.original_type !== (refund ? 'refund' : 'transaction') || resource.algorithm !== 'AEAD_AES_256_GCM' ||
        typeof nonce !== 'string' || Buffer.byteLength(nonce) !== 12 || typeof associated !== 'string' || associated.length > 16 ||
        typeof cipher !== 'string' || cipher.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cipher)) throw Error('invalid_notice');
    const encrypted = Buffer.from(cipher, 'base64');
    if (encrypted.length <= 16) throw Error('invalid_notice');
    const decipher = createDecipheriv('aes-256-gcm', merchant.key, Buffer.from(nonce), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(associated));
    decipher.setAuthTag(encrypted.subarray(-16));
    const payload = record(parseJson(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()])));
    // A transaction resource must not carry refund fields, nor a refund resource a trade state.
    if (refund ? payload.trade_state !== undefined : payload.refund_status !== undefined || payload.out_refund_no !== undefined) throw Error('invalid_notice');
    return { id, refund, payload };
}
function refundSignal(merchant: WechatMerchant, payload: Record<string, unknown>): RefundSignal {
    const amount = record(payload.amount);
    const text = (value: unknown, expression: RegExp) => { if (typeof value !== 'string' || !expression.test(value)) throw Error('invalid_notice'); return value; };
    if (payload.refund_status !== 'SUCCESS' || payload.mchid !== merchant.mchid || (payload.appid != null && payload.appid !== merchant.appid)) throw Error('invalid_notice');
    return { outTradeNo: text(payload.out_trade_no, tradeNo), merchant: merchant.mchid, transactionId: text(payload.transaction_id, transactionIdPattern),
        refundId: text(payload.refund_id, /^\d{1,32}$/), outRefundNo: text(payload.out_refund_no, /^[a-zA-Z0-9_-]{1,64}$/),
        total: cash(amount.total, true), refund: cash(amount.refund, true) };
}
async function readResponse(response: Response) {
    const chunks: Buffer[] = [];
    let size = 0;
    if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > maxResponse) throw Error('response_too_large');
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}
const known = ['ORDERPAID', 'ORDERCLOSED', 'ORDER_NOT_EXIST', 'RESOURCE_NOT_EXISTS', 'PARAM_ERROR'];
export function createWechat(merchant: WechatMerchant, { transport = fetch, timeoutMs = requestTimeoutMs }: { transport?: Transport; timeoutMs?: number } = {}): PaymentChannel {
    async function request(method: string, path: string, data: unknown, expected = 200): Promise<{ data: unknown } | { error: string } | { closed: true }> {
        const body = data ? JSON.stringify(data) : '';
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await transport(host + path, { method, body: data ? body : undefined, signal: controller.signal, redirect: 'error',
                headers: { Accept: 'application/json', 'Accept-Encoding': 'identity', 'Content-Type': 'application/json', 'User-Agent': 'xyuno-v1/wechat-native',
                    'Wechatpay-Serial': merchant.publicKeyId, Authorization: authorization(merchant, method, path, body) } });
            const raw = await readResponse(response);
            controller.signal.throwIfAborted();
            if (!authentic(merchant, name => response.headers.get(name), raw)) throw Error('invalid_signature');
            if (response.status !== expected) {
                const code = record(parseJson(raw)).code;
                if (response.status >= 400 && response.status < 500 && typeof code === 'string' && known.includes(code)) return { error: code };
                throw Error('unexpected_status');
            }
            if (expected === 204) {
                if (raw.length) throw Error('unexpected_body');
                return { closed: true };
            }
            return { data: parseJson(raw) };
        } catch (error) {
            throw new PaymentResultUnknown(error instanceof Error ? error.message : 'unknown');
        } finally { clearTimeout(timer); }
    }
    const base = '/v3/pay/transactions/out-trade-no/';
    const outTradeNo = (order: ChannelOrder) => { if (!tradeNo.test(order.outTradeNo)) throw new PaymentResultUnknown('invalid_order'); return order.outTradeNo; };
    return {
        channel: 'wechat', merchant: merchant.mchid, appId: merchant.appid, tradeType: 'NATIVE', minimumLifetimeMs,
        async create(order): Promise<CreateResult> {
            const answer = await request('POST', '/v3/pay/transactions/native', { appid: merchant.appid, mchid: merchant.mchid,
                description: order.description.slice(0, 127), out_trade_no: outTradeNo(order), time_expire: order.expiresAt.toISOString(),
                notify_url: merchant.notifyUrl, amount: { total: order.total, currency: 'CNY' } });
            if ('error' in answer) return { kind: 'rejected', code: answer.error };
            const codeUrl = 'data' in answer ? record(answer.data).code_url : undefined;
            // Only the verified code_url is shown to the payer; anything else about the answer is ignored.
            if (typeof codeUrl !== 'string' || codeUrl.length > 512 || !/^weixin:\/\/wxpay\/bizpayurl(?:\/up)?\?pr=[^\s&#]+(?:&[^\s#]+)*$/.test(codeUrl))
                throw new PaymentResultUnknown('invalid_code_url');
            return { kind: 'code', codeUrl };
        },
        page: () => undefined,
        async lookup(order): Promise<QueryResult> {
            const answer = await request('GET', base + outTradeNo(order) + '?mchid=' + merchant.mchid, undefined);
            if ('error' in answer) return answer.error === 'ORDER_NOT_EXIST' || answer.error === 'RESOURCE_NOT_EXISTS' ? { kind: 'absent', code: answer.error } : { kind: 'failed', code: answer.error };
            try { return { kind: 'trade', observation: transaction(merchant, record('data' in answer ? answer.data : undefined)) }; }
            catch { throw new PaymentResultUnknown('invalid_transaction'); }
        },
        async close(order): Promise<CloseResult> {
            const answer = await request('POST', base + outTradeNo(order) + '/close', { mchid: merchant.mchid }, 204);
            return 'error' in answer ? { kind: 'rejected', code: answer.error } : { kind: 'closed' };
        },
        verifyNotification(req: NotificationRequest): VerifiedNotification {
            if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.contentType ?? '') || req.contentEncoding) throw new NotificationRejected(415, 'content');
            if (!authentic(merchant, name => req.headers[name], req.body)) throw new NotificationRejected(401, 'signature');
            let opened: ReturnType<typeof decrypt>;
            try { opened = decrypt(merchant, req.body); } catch { throw new NotificationRejected(400, 'malformed'); }
            if (opened.refund) {
                try { return { kind: 'refund', id: opened.id, refund: refundSignal(merchant, opened.payload) }; }
                catch { throw new NotificationRejected(400, 'malformed'); }
            }
            try {
                const observation = transaction(merchant, opened.payload);
                if (observation.state !== 'paid') throw Error('not_success');
                return { kind: 'trade', id: opened.id, observation };
            } catch {
                const number = opened.payload.out_trade_no;
                const amount = opened.payload.amount && typeof opened.payload.amount === 'object' ? (opened.payload.amount as Record<string, unknown>).total : undefined;
                // A signed, decrypted notice that contradicts our own merchant or shape is evidence against that order.
                throw new NotificationRejected(400, 'mismatch', typeof number === 'string' && number.length <= 32 ? number : undefined,
                    { total: typeof amount === 'number' ? amount : null, transaction_id: typeof opened.payload.transaction_id === 'string' ? opened.payload.transaction_id.slice(0, 32) : null,
                      mchid: typeof opened.payload.mchid === 'string' ? opened.payload.mchid.slice(0, 32) : null, appid: typeof opened.payload.appid === 'string' ? opened.payload.appid.slice(0, 32) : null });
            }
        },
        reply(outcome, status): NotificationReply {
            return outcome === 'accepted' ? { status: 204, contentType: 'text/plain', body: '' }
                : { status, contentType: 'application/json', body: '{"code":"FAIL","message":"Notification not accepted"}' };
        },
    };
}
