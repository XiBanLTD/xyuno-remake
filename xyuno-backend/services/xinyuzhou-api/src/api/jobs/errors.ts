import { BusinessError as HttpError } from '../errors.js';
import { BusinessError, type FailureKind } from '../../business/rules.js';
const kinds: Record<number, FailureKind> = { 400: 'invalid', 401: 'unauthorized', 403: 'forbidden', 404: 'missing', 405: 'method_not_allowed', 409: 'conflict', 422: 'unprocessable', 429: 'rate_limited', 502: 'upstream', 503: 'unavailable' };
export function jobFailure(error: unknown): unknown {
    if (error instanceof HttpError && kinds[error.status])
        return new BusinessError(kinds[error.status], error.code, error.message, error.details);
    return error;
}
export function jobResult<A extends unknown[], R>(run: (...args: A) => R): (...args: A) => R {
    return (...args: A): R => {
        try {
            return run(...args);
        }
        catch (error) {
            throw jobFailure(error);
        }
    };
}
export async function jobAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        throw jobFailure(error);
    }
}
