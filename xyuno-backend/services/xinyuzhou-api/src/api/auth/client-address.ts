import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
const address = (value: unknown) => String(value || '').replace(/^::ffff:/, '');
export function clientAddress(req: Pick<IncomingMessage, 'headers'> & {
    socket?: {
        remoteAddress?: string;
    };
}, trusted: string[] = []) {
    let current = address(req.socket?.remoteAddress) || 'unknown';
    const chain = String(req.headers['x-forwarded-for'] || '').split(',').map(v => address(v.trim()));
    if (!trusted.includes(current) || chain.length > 16 || chain.some(v => !isIP(v)))
        return current;
    // Work from the nearest proxy toward the client. An untrusted hop stops the
    // walk, so a client cannot bypass throttling by prepending a fake address.
    for (let i = chain.length - 1; i >= 0 && trusted.includes(current); i--)
        current = chain[i];
    return current;
}
