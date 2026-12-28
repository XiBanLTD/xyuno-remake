import { BusinessError, type FailureKind } from '../shared/rule-error.js';
export { BusinessError, type FailureKind } from '../shared/rule-error.js';
export function requireValue(ok: unknown, code: string, message: string, kind: FailureKind = 'invalid'): asserts ok {
    if (!ok)
        throw new BusinessError(kind, code, message);
}
/** Q13/D3: a method the route does not accept; `allow` is sent as the Allow header by the HTTP layer and is not part of the body. */
export function methodNotAllowed(allow: readonly string[], message: string, code = 'method_not_allowed'): never {
    throw new BusinessError('method_not_allowed', code, message, { allow });
}
export function fields(body: unknown, allowed: readonly string[]): asserts body is Record<string, unknown> {
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
    for (const key of Object.keys(body))
        requireValue(allowed.includes(key), 'unknown_field', `不支持的字段：${key}。`);
}
export function text(value: unknown, name: string, max: number, required = false): string {
    requireValue(typeof value === 'string' && value.length <= max && !value.includes('\0') && (!required || value.trim()), 'invalid_field', `${name}必须是不超过 ${max} 个字符的${required ? '非空' : ''}文本。`);
    return value;
}
export function revision(body: Record<string, unknown>, actual: number) {
    requireValue(typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0, 'revision_required', '缺少有效的版本号 revision。');
    if (body.revision !== Number(actual))
        throw new BusinessError('conflict', 'revision_conflict', '内容已在其他操作中修改，请刷新后重试。', { revision: Number(actual) });
}
