import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NotificationOutcome } from '../../business/apple/service.js';
export const appleNotifyPath = '/api/v1/payments/apple/notify';
export interface AppleNotifyService { acceptNotification(body: unknown): Promise<NotificationOutcome> }
const maxBytes = 128 * 1024;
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
const send = (res: ServerResponse, status: number) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
    res.end(status === 200 ? '{}' : JSON.stringify({ error: { code: status === 503 ? 'payment_unavailable' : 'rejected' } }));
};
/**
 * The public notification endpoint for App Store Server Notifications V2. It reads no login and takes at most 128 KiB in four seconds,
 * eight at a time. Without a configured channel it answers 503, so Apple retries, and the body is not read.
 */
export function appleNotify(service: AppleNotifyService | undefined, { timeoutMs = 4000 }: { timeoutMs?: number } = {}) {
    let active = 0, tokens = 32, last = performance.now();
    return async function notify(req: IncomingMessage, res: ServerResponse) {
        if (!service) return send(res, 503);
        const start = performance.now();
        tokens = Math.min(32, tokens + (start - last) * 32 / 1000);
        last = start;
        if (active >= 8 || tokens < 1) return send(res, 429);
        if (req.method !== 'POST') return send(res, 405);
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') || req.headers['content-encoding']) return send(res, 415);
        tokens--;
        active++;
        const controller = new AbortController();
        const abort = () => { controller.abort(); if (!req.complete) req.destroy(); };
        const timer = setTimeout(() => { send(res, 503); abort(); }, timeoutMs);
        res.once('close', abort);
        try {
            const raw = await readRaw(req, controller.signal);
            if (!raw) return send(res, 413);
            let body: unknown;
            try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { return send(res, 400); }
            const outcome = await service.acceptNotification(body);
            controller.signal.throwIfAborted();
            // Success is the answer only once the notification is committed.
            return send(res, outcome === 'accepted' ? 200 : outcome === 'unauthorized' ? 401 : outcome === 'malformed' ? 400 : 503);
        } catch { return send(res, 503); }
        finally { res.off('close', abort); clearTimeout(timer); active--; }
    };
}
