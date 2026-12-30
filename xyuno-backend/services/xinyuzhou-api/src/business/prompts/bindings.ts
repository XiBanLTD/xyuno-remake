import { createHash } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import { enumValue, id as newId, nonnegative } from '../product/values.js';
import { bindingPurposes, type BindingPurpose, type PromptBindingRepository } from '../ports/prompt-bindings.js';
import type { AdminActor, AdminScope } from '../ports/product-operations-admin.js';
import { GUARD_TEXT_LIMIT } from '../jobs/support-assistant.js';
export const promptPermission = 'product.prompt.manage';
/** Who manages prompt schemes manages their bindings: a superadmin, a tenant dealer, or an operator granted the permission (K10). */
export function mayManagePrompts(actor: { role: string; permissions?: unknown; capabilities?: unknown }): boolean {
    return actor.role === 'superadmin' || actor.role === 'dealer' || [actor.permissions, actor.capabilities].some(grants => Array.isArray(grants) && grants.includes(promptPermission));
}
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
function repository(c: AdminScope) { requireValue(c.promptBindings, 'prompt_bindings_unavailable', '提示词用途绑定服务未配置。', 'unavailable'); return c.promptBindings; }
function requireManager(actor: AdminActor) { requireValue(mayManagePrompts(actor), 'permission_denied', '没有管理提示词方案的权限。', 'forbidden'); }
/** Every binding in the operator's reach (without its text), the purposes that can be bound, and the latest changes. */
export async function readBindings(c: AdminScope, { actor, tenant }: { actor: AdminActor; tenant: string | null }) {
    requireManager(actor);
    const bindings = repository(c);
    return { purposes: bindingPurposes, items: await bindings.list(tenant), history: await bindings.history(tenant, 30) };
}
/**
 * Bind a purpose to the text of one published prompt version, or unbind it. The operator's page reads the published version first and
 * sends its text with the checksum; the checksum here only proves the text arrived whole. A tenant operator binds for their own tenant,
 * a superadmin for the platform (no `tenant_id`) or for a named tenant. `revision` is the current revision of that scope (0 when unbound).
 */
export async function writeBinding(c: AdminScope, { actor, tenant, body }: { actor: AdminActor; tenant: string | null; body: unknown }) {
    requireManager(actor);
    const bindings = repository(c);
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
    const action = enumValue((body as Record<string, unknown>).action, ['bind', 'unbind'] as const, 'action');
    fields(body, ['action', 'purpose', 'revision', ...(actor.role === 'superadmin' ? ['tenant_id'] : []), ...(action === 'bind' ? ['prompt_id', 'version', 'checksum', 'content'] : [])]);
    const purpose = enumValue(body.purpose, bindingPurposes, 'purpose') as BindingPurpose;
    // A superadmin names the scope ('' or absent is platform-wide); a tenant operator can only act inside their own tenant.
    const scope = actor.role === 'superadmin' ? (body.tenant_id === undefined ? '' : text(body.tenant_id, 'tenant_id', 160)) : (tenant ?? '');
    requireValue(actor.role === 'superadmin' || scope !== '', 'permission_denied', '没有设置平台级绑定的权限。', 'forbidden');
    const current = await bindings.lock(purpose, scope);
    requireValue((current?.revision ?? 0) === nonnegative(body.revision, 'revision', 2147483646), 'revision_conflict', '绑定已更新，请重新读取。', 'conflict');
    const audit = (details: Record<string, unknown>) =>
        c.repository.auditDetailed([newId('op'), actor.id, scope || '*', 'prompt_binding.' + action, `${purpose}:${scope || '*'}`, JSON.stringify({ action, actor_id: actor.id, purpose, tenant_id: scope, ...details })]);
    if (action === 'unbind') {
        requireValue(current, 'not_found', '该用途没有绑定。', 'missing');
        await bindings.remove(purpose, scope);
        await bindings.append({ purpose, tenant: scope, action, prompt_id: current.prompt_id, version: current.version, checksum: current.checksum, revision: current.revision + 1, actor: actor.id });
        await audit({ prompt_id: current.prompt_id, version: current.version, checksum: current.checksum });
        return { purpose, tenant_id: scope, action, revision: 0 };
    }
    const promptId = text(body.prompt_id, 'prompt_id', 100, true);
    requireValue(typeof body.version === 'number' && Number.isSafeInteger(body.version) && body.version > 0 && body.version <= 1000000, 'invalid_field', 'version必须为正整数。');
    const content = body.content;
    requireValue(typeof content === 'string' && content.trim().length > 0 && content.length <= 100000 && !content.includes('\0'), 'invalid_content', '模板文本应为 1 至 100000 字符。');
    // The checksum is optional; when the caller sends one it must match the text it arrived with. The stored value is always the text's own.
    const checksum = sha256(content as string);
    requireValue(body.checksum === undefined || body.checksum === checksum, 'checksum_mismatch', '模板文本与校验值不一致，请重新读取已发布版本。');
    // The support template is sent as context to the guardrail, which refuses a single text over 2000 characters.
    requireValue(purpose !== 'support' || (content as string).length <= GUARD_TEXT_LIMIT, 'template_too_long', `客服模板最多 ${GUARD_TEXT_LIMIT} 字符（内容安全检查的单次上限）。`);
    const revision = (current?.revision ?? 0) + 1;
    await bindings.save({ purpose, tenant: scope, prompt_id: promptId, version: body.version as number, checksum, content: content as string, revision, actor: actor.id });
    await bindings.append({ purpose, tenant: scope, action, prompt_id: promptId, version: body.version as number, checksum, revision, actor: actor.id });
    await audit({ prompt_id: promptId, version: body.version, checksum, characters: (content as string).length, was: current ? { prompt_id: current.prompt_id, version: current.version } : null });
    return { purpose, tenant_id: scope, action, revision };
}
/** What a task freezes: the text bound for a tenant's purpose, with where it came from. Without a binding the caller's built-in text applies. */
export interface FrozenTemplate { text: string; source: 'builtin' | { prompt_id: string; version: number; checksum: string } }
export class PromptTemplates {
    constructor(private readonly bindings: PromptBindingRepository) { }
    async resolve(purpose: BindingPurpose, tenant: string, builtin: string): Promise<FrozenTemplate> {
        const row = await this.bindings.resolve(purpose, tenant);
        return row ? { text: (row as unknown as { content: string }).content, source: { prompt_id: row.prompt_id, version: row.version, checksum: row.checksum } } : { text: builtin, source: 'builtin' };
    }
}
