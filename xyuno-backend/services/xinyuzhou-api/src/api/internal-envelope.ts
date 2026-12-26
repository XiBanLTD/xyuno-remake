import type { Response } from 'express';
/**
 * `{code, data, message}` answers of the internal listeners, written with `res.json` so the headers stay Express's own.
 * `json()` in `middleware/http-request.ts` is for the public routes and sets different headers; do not use it here.
 * Envelopes without `message` (moderation) and the prompt and connection-control writers are not covered.
 */
export function sendEnvelope(res: Response, data: unknown) {
    return res.json({ code: 'ok', data, message: '成功' });
}
export function sendEnvelopeFailure(res: Response, status: number, code: string, message: string) {
    return res.status(status).json({ code, data: null, message });
}
