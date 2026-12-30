import { checkLabelPrompts, KNOWN_LABELS, DEFAULT_INTERCEPT, PROMPT_LIMIT } from '@xinyuzhou/contracts/guardrail-prompts';
import { fields, requireValue } from '../rules.js';
import { id as newId, nonnegative } from '../product/values.js';
import type { AdminActor, AdminScope } from '../ports/product-operations-admin.js';
function repository(c: AdminScope) { requireValue(c.labelPrompts, 'label_prompts_unavailable', '输入风控提示服务未配置。', 'unavailable'); return c.labelPrompts; }
function requireSuperadmin(actor: AdminActor) { requireValue(actor.role === 'superadmin', 'permission_denied', '只有超级管理员可以设置输入风控提示。', 'forbidden'); }
/** The configuration in force with what the page needs to lay it out: the labels the detector is known to name, and which of them are handled by default. */
export async function readLabelPrompts(c: AdminScope, { actor }: { actor: AdminActor }) {
    requireSuperadmin(actor);
    const current = await repository(c).current();
    return { ...current, known_labels: KNOWN_LABELS, default_intercept: [...DEFAULT_INTERCEPT], prompt_limit: PROMPT_LIMIT };
}
/** Save a new revision. `revision` is the revision the operator read (0 when nothing was saved yet); a stale one is a conflict. */
export async function writeLabelPrompts(c: AdminScope, { actor, body }: { actor: AdminActor; body: unknown }) {
    requireSuperadmin(actor);
    const prompts = repository(c);
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
    fields(body, ['revision', 'general_prompt', 'prompts', 'intercept']);
    const checked = checkLabelPrompts(body);
    requireValue(!checked.error, 'invalid_field', checked.error ?? '配置无效。');
    const value = checked.value!;
    const current = await prompts.lock();
    requireValue(current.revision === nonnegative((body as Record<string, unknown>).revision, 'revision', 2147483646), 'revision_conflict', '输入风控提示已更新，请重新读取。', 'conflict');
    const revision = current.revision + 1;
    await prompts.save({ ...value, revision, actor: actor.id });
    // The prompts are the operator's own wording and are not copied into the audit trail; it records what changed in size and which labels.
    await c.repository.auditDetailed([newId('op'), actor.id, '*', 'guardrail_label_prompts.save', `guardrail-label-prompts:${revision}`,
        JSON.stringify({ actor_id: actor.id, revision, was: current.revision, labels: Object.keys(value.prompts).length, intercept: Object.keys(value.intercept).length, general_characters: value.general_prompt.length })]);
    return { revision };
}
