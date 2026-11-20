import { BusinessError as HttpError } from '../errors.js';
import { BusinessError as RuleError, type FailureKind } from '../../business/rules.js';
// Compatibility adapter for pure context functions still exported by legacy modules.
const kinds: Record<number, FailureKind> = { 400: 'invalid', 401: 'unauthorized', 403: 'forbidden', 404: 'missing', 405: 'method_not_allowed', 409: 'conflict', 422: 'unprocessable', 429: 'rate_limited', 502: 'upstream', 503: 'unavailable' };
export function ruleResult<T>(run: () => T): T {
    try {
        return run();
    }
    catch (error) {
        if (error instanceof HttpError && kinds[error.status])
            throw new RuleError(kinds[error.status], error.code, error.message, error.extra || error.details);
        throw error;
    }
}
export async function ruleAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        return ruleResult(() => { throw error; });
    }
}
