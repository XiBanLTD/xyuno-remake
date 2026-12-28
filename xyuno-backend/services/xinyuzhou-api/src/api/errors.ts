import { BusinessError } from '../shared/errors.js';
export { BusinessError };
export function requireValue(ok: unknown, code: string, message: string, status = 400): asserts ok {
    if (!ok)
        throw new BusinessError(status, code, message);
}
/** Q13/D3: 405 with the permitted methods; `allow` is sent as the Allow header by the HTTP layer and is not part of the body. */
export function methodNotAllowed(allow: readonly string[], message: string, code = 'method_not_allowed'): never {
    throw new BusinessError(405, code, message, { allow });
}
export function fields(body: unknown, allowed: readonly string[]): asserts body is Record<string, unknown> {
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
    for (const key of Object.keys(body))
        requireValue(allowed.includes(key), 'unknown_field', `不支持的字段：${key}。`);
}
export function text(value: unknown, name: string, max: number, required = false): string {
    requireValue(typeof value === 'string' &&
        value.length <= max &&
        !value.includes('\0') &&
        (!required || value.trim()), 'invalid_field', `${name}必须是不超过 ${max} 个字符的${required ? '非空' : ''}文本。`);
    return value;
}
export function revision(body: Record<string, unknown>, actual: unknown) {
    requireValue(Number.isSafeInteger(body.revision) && (body.revision as number) >= 0, 'revision_required', '缺少有效的版本号 revision。');
    if (body.revision !== Number(actual))
        throw new BusinessError(409, 'revision_conflict', '内容已在其他操作中修改，请刷新后重试。', { revision: Number(actual) });
}
