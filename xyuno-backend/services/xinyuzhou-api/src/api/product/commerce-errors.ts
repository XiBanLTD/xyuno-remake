import { BusinessError as HttpError } from '../errors.js';
import { BusinessError, type FailureKind } from '../../business/rules.js';
const kinds: Record<number, FailureKind> = { 400: 'invalid', 401: 'unauthorized', 402: 'payment_required', 403: 'forbidden', 404: 'missing', 405: 'method_not_allowed', 409: 'conflict', 422: 'unprocessable', 429: 'rate_limited', 502: 'upstream', 503: 'unavailable' };
export async function commerceRule<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        if (error instanceof HttpError && kinds[error.status])
            throw new BusinessError(kinds[error.status], error.code, error.message, error.extra || error.details);
        throw error;
    }
}
