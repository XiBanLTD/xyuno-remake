import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { sendEnvelopeFailure } from '../internal-envelope.js';

/** Bearer check shared by the internal listeners. Callers validate token length at construction. */
export function internalTokenAuth(token: string): RequestHandler {
    const expected = Buffer.from('Bearer ' + token);
    return (req, res, next) => {
        const actual = Buffer.from(req.get('authorization') || '');
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
            sendEnvelopeFailure(res, 401, 'unauthorized', '内部服务身份无效。'); return;
        }
        next();
    };
}
