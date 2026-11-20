export type FailureKind = 'invalid' | 'missing' | 'forbidden' | 'conflict' | 'unavailable' | 'unauthorized' | 'method_not_allowed' | 'rate_limited' | 'upstream' | 'unprocessable' | 'payment_required' | 'payload_too_large' | 'gateway_timeout';
export class BusinessError extends Error {
    constructor(readonly kind: FailureKind, readonly code: string, message: string, readonly details: Record<string, unknown> = {}) { super(message); }
}
export function requireValue(ok: unknown, code: string, message: string, kind: FailureKind = 'invalid'): asserts ok {
    if (!ok)
        throw new BusinessError(kind, code, message);
}
export function fields(body: unknown, allowed: readonly string[]): asserts body is Record<string, unknown> {
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'Expected a JSON object');
    for (const key of Object.keys(body))
        requireValue(allowed.includes(key), 'unknown_field', `Unsupported field: ${key}`);
}
export function text(value: unknown, name: string, max: number, required = false): string {
    requireValue(typeof value === 'string' && value.length <= max && !value.includes('\0') && (!required || value.trim()), 'invalid_field', `${name} must be ${required ? 'nonempty ' : ''}text of at most ${max} characters`);
    return value;
}
export function revision(body: Record<string, unknown>, actual: number) {
    requireValue(typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0, 'revision_required', 'revision is required');
    if (body.revision !== Number(actual))
        throw new BusinessError('conflict', 'revision_conflict', '内容已在其他操作中修改，请刷新后重试。', { revision: Number(actual) });
}
