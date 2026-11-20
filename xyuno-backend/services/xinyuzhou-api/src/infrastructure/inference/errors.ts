import { BusinessError, type FailureKind } from '../../business/rules.js';
import { BusinessError as HttpError } from '../../shared/errors.js';
const statuses = new WeakMap<Error, number>();
const kinds: Record<number, FailureKind> = { 400: 'invalid', 401: 'unauthorized', 402: 'payment_required', 403: 'forbidden', 404: 'missing', 405: 'method_not_allowed', 409: 'conflict', 422: 'unprocessable', 429: 'rate_limited', 502: 'upstream', 503: 'unavailable', 504: 'gateway_timeout' };
// Preserve arbitrary upstream HTTP status at the transport boundary only.
export function transportFailure(status: number, code: string, message: string, details: Record<string, unknown> = {}) { const error = new BusinessError(kinds[status] || 'upstream', code, message, details); statuses.set(error, status); return error; }
export const transportStatus = (error: Error) => statuses.get(error);
export async function domainAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        if (error instanceof HttpError)
            throw transportFailure(error.status, error.code, error.message, error.extra || error.details);
        throw error;
    }
}
