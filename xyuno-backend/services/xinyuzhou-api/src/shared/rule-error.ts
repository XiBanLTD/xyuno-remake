export type FailureKind = 'invalid' | 'missing' | 'forbidden' | 'conflict' | 'unavailable' | 'unauthorized' | 'method_not_allowed' | 'rate_limited' | 'upstream' | 'unprocessable' | 'payment_required' | 'payload_too_large' | 'gateway_timeout';
export class BusinessError extends Error {
    constructor(readonly kind: FailureKind, readonly code: string, message: string, readonly details: Record<string, unknown> = {}) { super(message); }
}
