import type { CommittedPinFailure } from '../../business/ports/product-core.js';
// Called before the old transaction returns so its stored replay payload is exact.
export function legacyPinOutcome<T>(result: T | CommittedPinFailure) {
    if (result && typeof result === 'object' && 'failure' in result) {
        const failure = (result as CommittedPinFailure).failure;
        return { _error: { status: failure.kind === 'rate_limited' ? 429 : 403, code: failure.code, message: failure.message } };
    }
    return result;
}
