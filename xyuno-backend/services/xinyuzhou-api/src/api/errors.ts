import { BusinessError } from '../shared/errors.js';
export { BusinessError };
export function requireValue(ok: unknown, code: string, message: string, status = 400): asserts ok {
    if (!ok)
        throw new BusinessError(status, code, message);
}
export function fields(body: unknown, allowed: readonly string[]): asserts body is Record<string, unknown> {
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'Expected a JSON object');
    for (const key of Object.keys(body))
        requireValue(allowed.includes(key), 'unknown_field', `Unsupported field: ${key}`);
}
export function text(value: unknown, name: string, max: number, required = false): string {
    requireValue(typeof value === 'string' &&
        value.length <= max &&
        !value.includes('\0') &&
        (!required || value.trim()), 'invalid_field', `${name} must be ${required ? 'nonempty ' : ''}text of at most ${max} characters`);
    return value;
}
export function revision(body: Record<string, unknown>, actual: unknown) {
    requireValue(Number.isSafeInteger(body.revision) && (body.revision as number) >= 0, 'revision_required', 'revision is required');
    if (body.revision !== Number(actual))
        throw new BusinessError(409, 'revision_conflict', '内容已在其他操作中修改，请刷新后重试。', { revision: Number(actual) });
}
