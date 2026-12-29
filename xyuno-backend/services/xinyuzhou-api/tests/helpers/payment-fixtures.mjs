import { createCipheriv, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWechatMerchant, createWechat } from '../../src/infrastructure/payments/wechat.js';
import { loadAlipayMerchant, createAlipay, canonical } from '../../src/infrastructure/payments/alipay.js';
/**
 * Offline payment platforms. Keys are generated per test and written to a private temporary directory; nothing
 * here names a real merchant, and the transports below never leave the process.
 */
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const directory = t => {
    const dir = mkdtempSync(join(tmpdir(), 'xyuno-pay-'));
    t?.after?.(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
};
const never = signal => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
// A body that delivers a prefix and then fails, the way a connection cut mid-answer does.
const cut = (text, status, headers) => new Response(new ReadableStream({ start(c) { c.enqueue(Buffer.from(text.slice(0, Math.max(1, text.length >> 1)))); }, pull(c) { c.error(new Error('connection reset')); } }), { status, headers });

export function wechatPlatform(t, { notifyUrl = 'https://pay.example.test/api/v1/payments/wechat/notify', timeoutMs = 2000 } = {}) {
    const dir = directory(t), merchantKeys = pair(), platformKeys = pair(), apiKey = randomBytes(32);
    const ids = { appid: 'wx1234567890abcdef', mchid: '1900000001', serial: 'ABCDEF0123456789', publicKeyId: 'PUB_KEY_ID_0000000000000000000001' };
    writeFileSync(join(dir, 'merchant.pem'), merchantKeys.privateKey); writeFileSync(join(dir, 'platform.pem'), platformKeys.publicKey); writeFileSync(join(dir, 'v3.key'), apiKey);
    writeFileSync(join(dir, 'wechat.json'), JSON.stringify({ ...ids, privateKeyFile: join(dir, 'merchant.pem'), publicKeyFile: join(dir, 'platform.pem'), apiV3KeyFile: join(dir, 'v3.key'), notifyUrl }));
    const platform = { dir, ids, trades: new Map(), calls: [], badRequests: 0, fault: undefined, faults: [], notifyUrl };
    const signed = (body, { time = Math.floor(Date.now() / 1000), nonce = randomUUID().replaceAll('-', ''), serial = ids.publicKeyId, key = platformKeys.privateKey, tamper } = {}) => {
        const signature = sign('RSA-SHA256', Buffer.from(`${time}\n${nonce}\n${body}\n`), key).toString('base64');
        return { 'Wechatpay-Serial': serial, 'Wechatpay-Signature': signature, 'Wechatpay-Timestamp': String(time), 'Wechatpay-Nonce': nonce, 'Wechatpay-Signature-Type': 'WECHATPAY2-SHA256-RSA2048', ...(tamper ?? {}) };
    };
    const reply = (status, object, options) => {
        const text = object === undefined ? '' : JSON.stringify(object);
        const headers = { 'Content-Type': 'application/json', ...signed(text, options) };
        return status === 204 ? new Response(null, { status, headers }) : new Response(text, { status, headers });
    };
    const verifyRequest = (init, path) => {
        const match = /timestamp="(\d+)",serial_no="([^"]+)",signature="([^"]+)"/.exec(init.headers.Authorization) ?? [];
        const nonce = /nonce_str="([^"]+)"/.exec(init.headers.Authorization)?.[1];
        const message = Buffer.from([init.method, path, match[1], nonce, init.body ?? '', ''].join('\n'));
        return match[2] === ids.serial && verify('RSA-SHA256', message, createPublicKey(merchantKeys.publicKey), Buffer.from(match[3], 'base64'));
    };
    const view = (trade, number) => ({ appid: ids.appid, mchid: ids.mchid, out_trade_no: number, transaction_id: trade.transaction_id, trade_type: 'NATIVE', trade_state: trade.state,
        amount: { total: trade.total, currency: 'CNY', ...(trade.payer_total !== undefined && { payer_total: trade.payer_total, payer_currency: 'CNY' }) }, ...(trade.extra ?? {}) });
    platform.transport = async (url, init) => {
        const path = new URL(url).pathname + new URL(url).search;
        platform.calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
        if (!verifyRequest(init, path)) { platform.badRequests++; return new Response('{"code":"SIGN_ERROR"}', { status: 401 }); }
        const fault = platform.faults.shift() ?? platform.fault;
        if (fault === 'timeout') return never(init.signal);
        if (fault === 'down') throw new Error('connect ECONNREFUSED');
        const body = init.body ? JSON.parse(init.body) : {};
        let response;
        if (init.method === 'POST' && path === '/v3/pay/transactions/native') {
            const trade = platform.trades.get(body.out_trade_no) ?? { state: 'NOTPAY', total: body.amount.total };
            platform.trades.set(body.out_trade_no, trade);
            response = reply(200, { code_url: 'weixin://wxpay/bizpayurl?pr=' + body.out_trade_no.slice(0, 7) });
        } else if (init.method === 'GET' && path.startsWith('/v3/pay/transactions/out-trade-no/')) {
            const number = path.split('/').pop().split('?')[0], trade = platform.trades.get(number);
            response = trade ? reply(200, view(trade, number)) : reply(404, { code: 'ORDER_NOT_EXIST' });
        } else if (init.method === 'POST' && path.endsWith('/close')) {
            const number = path.split('/').at(-2), trade = platform.trades.get(number);
            if (!trade) response = reply(404, { code: 'ORDER_NOT_EXIST' });
            else if (trade.state === 'SUCCESS') response = reply(400, { code: 'ORDERPAID' });
            else { trade.state = 'CLOSED'; response = reply(204); }
        } else response = new Response('{}', { status: 404 });
        if (fault === 'cut') { const text = await response.clone().text(); return cut(text || '{"code":"x"}', response.status, Object.fromEntries(response.headers)); }
        if (fault === 'badsig') return reply(200, { code_url: 'weixin://wxpay/bizpayurl?pr=forged' }, { tamper: { 'Wechatpay-Signature': 'A'.repeat(342) + '==' } });
        if (fault === 'stale') return reply(response.status === 204 ? 204 : 200, response.status === 204 ? undefined : await response.json(), { time: Math.floor(Date.now() / 1000) - 3600 });
        if (fault === 'foreignkey') return reply(200, await response.json(), { key: pair().privateKey });
        return response;
    };
    platform.merchant = () => loadWechatMerchant(join(dir, 'wechat.json'));
    platform.channel = (options = {}) => createWechat(platform.merchant(), { transport: platform.transport, timeoutMs, ...options });
    /** Marks a trade as paid at the platform, as the payer's phone would. */
    platform.pay = (number, { transaction_id = String(BigInt('4200000000000000000') + BigInt(Math.floor(Math.random() * 1e9))), payer_total, total } = {}) => {
        const trade = platform.trades.get(number);
        trade.state = 'SUCCESS'; trade.transaction_id = transaction_id; trade.payer_total = payer_total ?? trade.total; if (total) trade.total = total;
        return transaction_id;
    };
    /** A signed and encrypted notification, as WeChat would send it to the merchant's notify URL. */
    platform.notification = (resource, { id = 'NTF' + randomUUID().slice(0, 12), event = 'TRANSACTION.SUCCESS', type = 'transaction', key = apiKey, signKey, time, serial, tamper, aadNonce = randomBytes(6).toString('hex') } = {}) => {
        const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(aadNonce), { authTagLength: 16 });
        cipher.setAAD(Buffer.from(type));
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(resource)), cipher.final(), cipher.getAuthTag()]);
        const body = JSON.stringify({ id, create_time: new Date().toISOString(), event_type: event, resource_type: 'encrypt-resource',
            resource: { original_type: type, algorithm: 'AEAD_AES_256_GCM', ciphertext: encrypted.toString('base64'), associated_data: type, nonce: aadNonce }, summary: 'x' });
        const headers = signed(body, { key: signKey ?? platformKeys.privateKey, time, serial, tamper });
        return { id, raw: Buffer.from(body), headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), contentType: 'application/json', contentEncoding: undefined };
    };
    platform.successNotice = (number, { transaction_id, total, payer_total, mchid, appid, ...rest } = {}) => {
        const trade = platform.trades.get(number);
        return { appid: appid ?? ids.appid, mchid: mchid ?? ids.mchid, out_trade_no: number, transaction_id: transaction_id ?? trade.transaction_id, trade_type: 'NATIVE', trade_state: 'SUCCESS',
            amount: { total: total ?? trade.total, currency: 'CNY', payer_total: payer_total ?? trade.payer_total ?? trade.total, payer_currency: 'CNY' }, ...rest };
    };
    platform.refundNotice = (number, transaction_id, { total = 100, refund = 100, mchid } = {}) => ({ mchid: mchid ?? ids.mchid, out_trade_no: number, transaction_id,
        out_refund_no: 'R' + number.slice(0, 20), refund_id: '50000000001', refund_status: 'SUCCESS', amount: { total, refund, currency: 'CNY' } });
    return platform;
}

export function alipayPlatform(t, { notifyUrl = 'https://pay.example.test/api/v1/payments/alipay/notify', desktopPage = true } = {}) {
    const dir = directory(t), merchantKeys = pair(), platformKeys = pair();
    const ids = { appid: '2021000000000001', seller: '2088000000000001' };
    writeFileSync(join(dir, 'merchant.pem'), merchantKeys.privateKey); writeFileSync(join(dir, 'platform.pem'), platformKeys.publicKey);
    writeFileSync(join(dir, 'alipay.json'), JSON.stringify({ ...ids, privateKeyFile: join(dir, 'merchant.pem'), publicKeyFile: join(dir, 'platform.pem'), notifyUrl, desktopPage }));
    const platform = { dir, ids, trades: new Map(), calls: [], badRequests: 0, fault: undefined, faults: [], notifyUrl };
    const sig = (text, key = platformKeys.privateKey) => sign('RSA-SHA256', Buffer.from(text), key).toString('base64');
    const money = fen => (fen / 100).toFixed(2);
    const envelope = (method, node, { key, extra, reorder } = {}) => {
        const text = JSON.stringify(node), name = `alipay_trade_${method}_response`;
        return reorder ? `{"sign":"${sig(text, key)}","${name}":${text}${extra ?? ''}}` : `{"${name}":${text}${extra ?? ''},"sign":"${sig(text, key)}"}`;
    };
    const view = (number, trade) => ({ code: '10000', msg: 'Success', trade_no: trade.trade_no ?? ('2026' + number.slice(0, 20)), out_trade_no: number, trade_status: trade.state, total_amount: money(trade.total),
        ...(trade.state === 'TRADE_SUCCESS' && { buyer_pay_amount: money(trade.payer_total ?? trade.total), send_pay_date: '2026-12-29 10:00:00' }), ...(trade.extra ?? {}) });
    platform.transport = async (url, init) => {
        const form = new URLSearchParams(init.body), fields = Object.fromEntries(form), { sign: signature, ...rest } = fields;
        platform.calls.push({ url, method: fields.method, biz: JSON.parse(fields.biz_content) });
        if (url !== 'https://openapi.alipay.com/gateway.do' || !verify('RSA-SHA256', Buffer.from(canonical(rest)), createPublicKey(merchantKeys.publicKey), Buffer.from(signature, 'base64'))) {
            platform.badRequests++; return new Response('{}', { status: 400 });
        }
        const fault = platform.faults.shift() ?? platform.fault;
        if (fault === 'timeout') return never(init.signal);
        if (fault === 'down') throw new Error('connect ECONNREFUSED');
        const number = JSON.parse(fields.biz_content).out_trade_no, trade = platform.trades.get(number), method = fields.method.split('.').at(-1);
        let text;
        if (method === 'query') text = envelope('query', trade ? view(number, trade) : { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST', sub_msg: '交易不存在' });
        else if (trade?.state === 'TRADE_SUCCESS') text = envelope('close', { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_STATUS_ERROR' });
        else if (trade) { trade.state = 'TRADE_CLOSED'; text = envelope('close', { code: '10000', msg: 'Success', trade_no: trade.trade_no ?? ('2026' + number.slice(0, 20)), out_trade_no: number }); }
        else text = envelope('close', { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' });
        if (fault === 'cut') return cut(text, 200, {});
        if (fault === 'badsig') return new Response(envelope(method, { code: '10000', trade_no: '1', out_trade_no: number, trade_status: 'TRADE_SUCCESS', total_amount: '1.00' }, { key: pair().privateKey }));
        if (fault === 'extrakey') return new Response(envelope(method, { code: '10000', out_trade_no: number }, { extra: ',"other":1' }));
        if (fault === 'duplicate') return new Response(text.replace('"code":"10000"', '"code":"10000","code":"10000"'));
        return new Response(text, { status: 200 });
    };
    platform.signatureOk = fields => { const { sign: signature, ...rest } = fields; return verify('RSA-SHA256', Buffer.from(canonical(rest)), createPublicKey(merchantKeys.publicKey), Buffer.from(signature, 'base64')); };
    platform.merchant = () => loadAlipayMerchant(join(dir, 'alipay.json'));
    platform.channel = (options = {}) => createAlipay(platform.merchant(), { transport: platform.transport, timeoutMs: 2000, ...options });
    platform.pay = (number, { trade_no = '2026' + randomBytes(8).toString('hex'), payer_total, total } = {}) => {
        const trade = platform.trades.get(number);
        trade.state = 'TRADE_SUCCESS'; trade.trade_no = trade_no; trade.payer_total = payer_total ?? trade.total; if (total) trade.total = total;
        return trade_no;
    };
    /** A signed notification form. `fields` override the standard ones; `signKey` signs with another key. */
    platform.notification = (number, fields = {}, { signKey, signType = 'RSA2', repeat, raw } = {}) => {
        const trade = platform.trades.get(number) ?? { total: 100, state: 'TRADE_SUCCESS' };
        const data = { notify_id: 'N' + randomUUID().replaceAll('-', ''), notify_type: 'trade_status_sync', charset: 'utf-8', app_id: ids.appid, seller_id: ids.seller, out_trade_no: number,
            trade_no: trade.trade_no ?? ('2026' + number.slice(0, 20)), trade_status: trade.state, total_amount: money(trade.total), buyer_pay_amount: money(trade.payer_total ?? trade.total),
            gmt_payment: '2026-12-29 10:00:00', sign_type: signType, ...fields };
        for (const key of Object.keys(data)) if (data[key] === undefined) delete data[key];
        const { sign_type, ...signed } = data;
        const body = new URLSearchParams({ ...data, sign: sig(canonical(signed), signKey ?? platformKeys.privateKey) }).toString() + (repeat ? '&' + repeat : '');
        return { id: data.notify_id, raw: Buffer.from(raw ?? body), headers: {}, contentType: 'application/x-www-form-urlencoded; charset=utf-8', contentEncoding: undefined, fields: data };
    };
    return platform;
}
export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
