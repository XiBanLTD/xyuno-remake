import { BusinessError as RuleError } from '../business/rules.js';
import { BusinessError as HttpError } from './errors.js';
export function asHttpFailure(error: unknown): unknown {
    if (error instanceof RuleError)
        return new HttpError({ invalid: 400, missing: 404, forbidden: 403, conflict: 409, unavailable: 503, unauthorized: 401, method_not_allowed: 405, rate_limited: 429, upstream: 502, unprocessable: 422, payment_required: 402, payload_too_large: 413, gateway_timeout: 504 }[error.kind], error.code, error.message, error.details);
    return error;
}
export function legacyResult<T>(run: () => T): T {
    try {
        return run();
    }
    catch (error) {
        throw asHttpFailure(error);
    }
}
export async function legacyAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        throw asHttpFailure(error);
    }
}
