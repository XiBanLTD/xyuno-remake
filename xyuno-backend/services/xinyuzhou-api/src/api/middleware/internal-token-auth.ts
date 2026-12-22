import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

/** Bearer check shared by the internal listeners. Callers validate token length at construction. */
export function internalTokenAuth(token: string): RequestHandler {
    const expected = Buffer.from('Bearer ' + token);
    return (req, res, next) => {
        const actual = Buffer.from(req.get('authorization') || '');
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
            res.status(401).json({ code: 'unauthorized', data: null, message: '内部服务身份无效。' }); return;
        }
        next();
    };
}
