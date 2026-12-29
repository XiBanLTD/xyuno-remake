import type { IncomingMessage, ServerResponse } from 'node:http';
import { NotificationRejected } from '../../business/payments/channel.js';
import type { ChannelName, PaymentChannel } from '../../business/payments/channel.js';
import type { NotificationOutcome } from '../../business/payments/service.js';
import type { VerifiedNotification } from '../../business/payments/channel.js';
export interface NotifyService {
    acceptNotification(channel: ChannelName, verified: VerifiedNotification): Promise<NotificationOutcome>;
    noteMismatch(channel: ChannelName, rejection: NotificationRejected): Promise<void>;
}
export const notifyPaths: Record<string, ChannelName> = { '/api/v1/payments/wechat/notify': 'wechat', '/api/v1/payments/alipay/notify': 'alipay' };
const maxBytes = 128 * 1024;
function header(req: IncomingMessage) {
    const out: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) out[name] = Array.isArray(value) ? value[0] : value;
    return out;
}
async function readRaw(req: IncomingMessage, signal: AbortSignal) {
    if (Number(req.headers['content-length']) > maxBytes) return undefined;
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        signal.throwIfAborted();
        length += chunk.length;
        if (length > maxBytes) return undefined;
        chunks.push(chunk);
    }
    if (!req.complete) throw Error('incomplete');
    return Buffer.concat(chunks);
}
/**
 * The two public notification endpoints. They read no login, take at most 128 KiB in four seconds, eight at a time, and
 * answer success only after the notice is committed against the original order.
 */
export function paymentNotify(channels: ReadonlyMap<ChannelName, PaymentChannel>, service: NotifyService, { timeoutMs = 4000 }: { timeoutMs?: number } = {}) {
    let active = 0, tokens = 32, last = performance.now();
    return async function notify(name: ChannelName, req: IncomingMessage, res: ServerResponse) {
        const channel = channels.get(name);
        const reply = (outcome: 'accepted' | 'rejected', status: number) => {
            if (res.destroyed || res.writableEnded || !channel) return;
            const answer = channel.reply(outcome, status);
            res.writeHead(answer.status, { 'Content-Type': answer.contentType, 'Cache-Control': 'no-store', Connection: 'close' });
            res.end(answer.body);
        };
        if (!channel) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', Connection: 'close' }); res.end(); return; }
        const start = performance.now();
        tokens = Math.min(32, tokens + (start - last) * 32 / 1000);
        last = start;
        if (active >= 8 || tokens < 1) return reply('rejected', 429);
        tokens--;
        active++;
        const controller = new AbortController();
        const abort = () => { controller.abort(); if (!req.complete) req.destroy(); };
        const timer = setTimeout(() => { reply('rejected', 503); abort(); }, timeoutMs);
        res.once('close', abort);
        let status = 400;
        try {
            const body = await readRaw(req, controller.signal);
            if (!body) return reply('rejected', 413);
            const verified = channel.verifyNotification({ contentType: req.headers['content-type'], contentEncoding: req.headers['content-encoding'] as string | undefined, headers: header(req), body });
            status = 503;
            controller.signal.throwIfAborted();
            const outcome = await service.acceptNotification(name, verified);
            controller.signal.throwIfAborted();
            if (performance.now() - start >= timeoutMs) return reply('rejected', 503);
            return outcome === 'accepted' ? reply('accepted', 200) : reply('rejected', outcome === 'conflict' ? 409 : 503);
        } catch (error) {
            if (error instanceof NotificationRejected) {
                // A signed notice that contradicts this merchant is evidence against the order it names, but never answers success.
                if (error.status === 400 && error.outTradeNo) await service.noteMismatch(name, error).catch(() => undefined);
                return reply('rejected', error.status);
            }
            return reply('rejected', status);
        } finally {
            res.off('close', abort);
            clearTimeout(timer);
            active--;
        }
    };
}
