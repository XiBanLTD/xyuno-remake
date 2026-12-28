import type { Response } from 'express';
/**
 * `{code, data, message}` answers of the internal listeners, written with `res.json` so the headers stay Express's own.
 * `json()` in `middleware/http-request.ts` is for the public routes and sets different headers; do not use it here.
 * Failures add `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; successes keep Express's own headers.
 * Envelopes without `message` (moderation) and the prompt and connection-control writers are not covered.
 */
export function sendEnvelope(res: Response, data: unknown) {
    return res.json({ code: 'ok', data, message: '成功' });
}
/** Failures are never cacheable or sniffed; a route that already chose its own Cache-Control keeps it. */
export function sendEnvelopeFailure(res: Response, status: number, code: string, message: string) {
    if (!res.getHeader('Cache-Control')) res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.status(status).json({ code, data: null, message });
}
