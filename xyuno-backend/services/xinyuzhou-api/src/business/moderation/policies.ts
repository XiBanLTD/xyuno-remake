import { fields, requireValue, text } from "../rules.js";

import {guardrailChannels, guardrailDirections, guardrailModes, guardrailScenes,
    type GuardrailPoliciesStore, type GuardrailScope} from "../ports/guardrail-policies.js";

function option<T extends readonly string[]>(value: unknown, values: T): T[number] {
    requireValue(typeof value === "string" && values.includes(value), "invalid_guardrail_scope", "防护策略的范围或模式无效。");
    return value as T[number];
}
function integer(value: unknown, min: number, max: number, label: string) {
    requireValue(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max,
        "invalid_guardrail_value", label + "超出允许范围。");
    return value;
}
const historyLimit = 100;
export class GuardrailPolicies {
    constructor(private readonly store: GuardrailPoliciesStore) {}
    private scope(actor: {role: string; tenant_id?: string | null}, value: Record<string, unknown>): GuardrailScope {
        requireValue(actor.role === "superadmin", "permission_denied", "仅超级管理员可以管理防护策略。", "forbidden");
        return {tenant_id: text(value.tenant_id, "tenant_id", 160, true), policy_ref: text(value.policy_ref, "policy_ref", 100, true),
            channel: option(value.channel, guardrailChannels), scene: option(value.scene, guardrailScenes),
            direction: option(value.direction, guardrailDirections)};
    }
    // Only the latest 100 revisions are returned; one more is read to tell whether older ones exist (PG14).
    async history(actor: Parameters<GuardrailPolicies["scope"]>[0], query: Record<string, unknown>) {
        const rows = await this.store.history(this.scope(actor, query), historyLimit + 1);
        return {items: rows.slice(0, historyLimit), has_more: rows.length > historyLimit};
    }
    async change(actor: Parameters<GuardrailPolicies["scope"]>[0] & {id: string}, body: unknown, rollback = false) {
        fields(body, ["tenant_id", "policy_ref", "channel", "scene", "direction", "revision", "reason",
            ...(rollback ? ["target_revision"] : ["mode", "timeout_ms", "requests_per_minute"])]);
        const scope = this.scope(actor, body);
        const revision = integer(body.revision, 0, 2147483646, "版本");
        const update = rollback ? integer(body.target_revision, 1, revision, "回退版本") : {
            mode: option(body.mode, guardrailModes),
            timeout_ms: integer(body.timeout_ms, 250, 10000, "超时"),
            requests_per_minute: integer(body.requests_per_minute, 1, 10000, "每分钟请求数"),
        };
        const change = await this.store.save(scope, revision, update, actor.id, text(body.reason, "reason", 1000, true));
        requireValue(change, "guardrail_revision_conflict", "防护策略版本已变更或目标版本不存在，请刷新。", "conflict");
        return change;
    }
}
