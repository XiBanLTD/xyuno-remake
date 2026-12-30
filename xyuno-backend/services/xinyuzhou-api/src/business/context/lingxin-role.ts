import { statusPromptRule } from '@xinyuzhou/contracts/status-bar-rules';
import type { ContextContent, ContextConversation, ContextSnapshot } from './types.js';
import { variableDefinitions } from './variables.js';
// 灵芯路线的角色设定上限，取 V4 的 LINGXIN_ROLE_LIMIT。超出时 V4 不拒绝，而是按固定顺序截取：
// 前后状态栏规则与变量声明先占位，其余设定依次填入剩余额度，在句末截断，第一个被截断的字段之后的字段不再放入
// （v1 对应 `renderLingxinRole` 的 `limit` 分支；V4 同时在保存与会话页提示“可能记不全”）。
export const LINGXIN_ROLE_LIMIT = 5000;
const LINGXIN_MODEL = 'qwen3.7-plus';
type Part = { text: string; set: (value: string) => void };
function clippedText(value: string, capacity: number) {
    if (capacity <= 0)
        return '';
    let end = Math.min(capacity, value.length);
    if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]))
        end--;
    const prefix = value.slice(0, end);
    let lastEnd = 0;
    for (const match of prefix.matchAll(/[。！？!?\n]|\.(?=\s|$)/gu))
        lastEnd = match.index + 1;
    return lastEnd ? prefix.slice(0, lastEnd) : prefix;
}
const own = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function settingParts(content: ContextContent, copy: ContextContent): Part[] {
    const parts: Part[] = [];
    // 与 v1 `setting()` 实际发送的设定字段一致，顺序沿用 V4：身份、性格、场景、配角、剧情规则、回复风格、输出规范。
    for (const key of ['identity', 'personality', 'scenario'] as const)
        if (own(content[key]))
            parts.push({ text: own(content[key]), set: value => { copy[key] = value; } });
    const roles = Array.isArray(content.supportingRoles) ? content.supportingRoles as { name?: string; description?: string }[] : [];
    const copied = roles.map(role => ({ ...role }));
    if (roles.length)
        copy.supportingRoles = copied;
    roles.forEach((role, index) => {
        const description = own(role.description);
        if (description)
            parts.push({ text: description, set: value => { copied[index].description = value; } });
    });
    for (const key of ['plotRules', 'replyStyle', 'outputRules', 'postHistoryInstruction'] as const)
        if (own(content[key]))
            parts.push({ text: own(content[key]), set: value => { copy[key] = value; } });
    return parts;
}
function variableSize(snapshot: ContextSnapshot) {
    const definitions = variableDefinitions(snapshot as never);
    return definitions.length ? JSON.stringify(definitions.map(({ key, label, type, description }) => ({ key, label, type, description }))).length : 0;
}
// 卡的设定部分超过上限时返回截取后的快照副本，否则原样返回同一个对象，其他路线和不超限的卡完全不受影响。
export function lingxinSnapshot<T extends ContextConversation['work_snapshot']>(conversation: Pick<ContextConversation, 'model'> & { work_snapshot: T }): T {
    const snapshot = conversation.work_snapshot;
    if ((conversation.model || LINGXIN_MODEL) !== LINGXIN_MODEL || snapshot?.kind !== 'character')
        return snapshot;
    const content = snapshot.content;
    const copy: ContextContent = { ...content };
    const parts = settingParts(content, copy);
    const settings = parts.reduce((sum, part) => sum + part.text.length, 0);
    const reserved = variableSize(snapshot) + statusPromptRule(content, 'before').length + statusPromptRule(content, 'after').length;
    if (settings + reserved <= LINGXIN_ROLE_LIMIT)
        return snapshot;
    const room = Math.max(0, LINGXIN_ROLE_LIMIT - reserved);
    let used = 0, clipped = false;
    for (const part of parts) {
        const capacity = Math.max(0, room - used);
        const fragment = clipped ? '' : part.text.length <= capacity ? part.text : clippedText(part.text, capacity);
        if (fragment.length < part.text.length)
            clipped = true;
        used += fragment.length;
        part.set(fragment);
    }
    return { ...snapshot, content: copy };
}
