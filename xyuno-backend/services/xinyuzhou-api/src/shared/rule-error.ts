export type FailureKind = 'invalid' | 'missing' | 'forbidden' | 'conflict' | 'unavailable' | 'unauthorized' | 'method_not_allowed' | 'rate_limited' | 'upstream' | 'unprocessable' | 'payment_required' | 'payload_too_large' | 'gateway_timeout';
export class RuleError extends Error {
    constructor(readonly kind: FailureKind, readonly code: string, message: string, readonly details: Record<string, unknown> = {}) { super(message); }
}
// Former name, kept so existing imports and instanceof checks stay valid.
export { RuleError as BusinessError };
