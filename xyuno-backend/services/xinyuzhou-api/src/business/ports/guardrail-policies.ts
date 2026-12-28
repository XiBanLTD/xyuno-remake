export const guardrailChannels = ["direct", "worker", "conversation", "publication", "delivery"] as const;
export const guardrailScenes = ["private_chat", "private_draft", "public_work", "external_delivery"] as const;
export const guardrailDirections = ["input", "output"] as const;
export const guardrailModes = ["off", "observe", "enforce"] as const;

export interface GuardrailContext {
    tenant_id: string;
    policy_ref: string;
    channel: typeof guardrailChannels[number];
    scene: typeof guardrailScenes[number];
}
export interface GuardrailScope extends GuardrailContext {
    direction: typeof guardrailDirections[number];
}
export interface GuardrailSettings {
    mode: typeof guardrailModes[number];
    timeout_ms: number;
    requests_per_minute: number;
}
export interface GuardrailChange extends GuardrailSettings, GuardrailScope {
    revision: number;
    actor_id: string;
    reason: string;
    rollback_revision: number | null;
    changed_at: string;
}
export interface GuardrailPoliciesStore {
    current(context: GuardrailContext): Promise<GuardrailChange[]>;
    history(scope: GuardrailScope, limit?: number): Promise<GuardrailChange[]>;
    save(scope: GuardrailScope, expected: number, update: GuardrailSettings | number, actor: string, reason: string): Promise<GuardrailChange | undefined>;
    reserve(scope: GuardrailScope, limit: number): Promise<boolean>;
}
