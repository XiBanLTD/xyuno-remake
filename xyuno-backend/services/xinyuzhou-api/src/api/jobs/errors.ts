import { BusinessError as HttpError } from '../errors.js';
import { BusinessError, type FailureKind } from '../../business/rules.js';
import { asHttpFailure } from '../failures.js';
const kinds: Record<number, FailureKind> = { 400: 'invalid', 401: 'unauthorized', 402: 'payment_required', 403: 'forbidden', 404: 'missing', 405: 'method_not_allowed', 409: 'conflict', 413: 'payload_too_large', 422: 'unprocessable', 429: 'rate_limited', 502: 'upstream', 503: 'unavailable', 504: 'gateway_timeout' };
// Statuses outside the table become `upstream` so the job keeps the real code and message; the original status is remembered for the request path.
const statuses = new WeakMap<Error, number>();
export const jobStatus = (error: Error) => statuses.get(error);
export function jobFailure(error: unknown): unknown {
    if (error instanceof HttpError && error.status >= 400) {
        const failure = new BusinessError(kinds[error.status] ?? 'upstream', error.code, error.message, error.details);
        if (!kinds[error.status]) statuses.set(failure, error.status);
        return failure;
    }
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
/** The request path of the jobs: the same mapping as `legacyAsync`, but a status outside the table is answered as it was thrown. */
export async function jobHttpAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        const status = error instanceof BusinessError ? jobStatus(error) : undefined;
        if (error instanceof BusinessError && status !== undefined)
            throw new HttpError(status, error.code, error.message, error.details);
        throw asHttpFailure(error);
    }
}
