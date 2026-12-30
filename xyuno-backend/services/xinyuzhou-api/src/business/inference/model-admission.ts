import type { InferenceAccount } from '../ports/inference.js';
import { BusinessError } from '../rules.js';

export type AdmissionSnapshot = {
    tenant_id: string;
    /** The model each non-chat use runs on, when Platform names one (batch 6). */
    purposes?: Array<{ purpose: string; model: string }>;
    models: Array<{
        id: string;
        guardrail_policy_ref?: string;
        pricing_ref?: string;
        version?: number;
        thinking_levels?: string[];
        thinking_level?: string;
        provider_id: string;
        upstream_model: string;
        binding_digest?: string;
        local_binding?: { provider_revision: number; base_url: string };
        permissions: Array<{ configuration_ids: string[]; capabilities: string[] }>;
    }>;
};
export type AdmissionRoute = { id: string; provider_id: string; upstream_model: string; provider_revision?: number; base_url?: string };

/** Snapshot reads remain live so queued work and retries cannot retain revoked grants. */
export class ModelAdmission {
    constructor(private readonly read: () => Promise<AdmissionSnapshot | null>, private readonly resolve?: (snapshot: AdmissionSnapshot) => Promise<AdmissionSnapshot>) { }
    async current() { const snapshot = await this.read(); return snapshot && this.resolve ? this.resolve(snapshot) : snapshot; }
    matches(snapshot: AdmissionSnapshot | null, account: InferenceAccount, route: AdmissionRoute, configuration: string, capabilities: string[] = ['text']) {
        if (!snapshot || snapshot.tenant_id !== account.tenant_id) return false;
        return snapshot.models.some(model => model.id === route.id
            && model.provider_id === route.provider_id && model.upstream_model === route.upstream_model
            && (!model.local_binding || (model.local_binding.provider_revision === route.provider_revision && model.local_binding.base_url === route.base_url))
            && model.permissions.some(grant => (!grant.configuration_ids.length || grant.configuration_ids.includes(configuration))
                && capabilities.every(capability => grant.capabilities.includes(capability))));
    }
    async allows(account: InferenceAccount, route: AdmissionRoute, configuration: string, capabilities: string[] = ['text']) {
        const snapshot = await this.current();
        return this.matches(snapshot, account, route, configuration, capabilities);
    }
    async assert(account: InferenceAccount, route: AdmissionRoute, configuration: string, capabilities: string[] = ['text']) {
        if (!await this.allows(account, route, configuration, capabilities)) {
            throw new BusinessError('forbidden', 'model_not_available', '模型不存在或未授权给当前应用。');
        }
    }
}

export const gatewayModelRoute = {id: 'qwen3.7-plus', provider_id: 'lingxin', upstream_model: 'qwen3.7-plus'};
/**
 * The model for a non-chat use (memory, status bar, support, prompt test, media). Platform's snapshot names it when it carries `purposes`;
 * otherwise `fallback` applies, which callers set to a model already in the snapshot. Nothing here reads local configuration.
 */
export async function executionModel(admission: Pick<ModelAdmission, 'current'>, purpose: string, fallback: string | null): Promise<string | null> {
    const snapshot = await admission.current();
    const named = snapshot?.purposes?.find(row => row.purpose === purpose)?.model;
    return named && snapshot!.models.some(model => model.id === named) ? named : fallback;
}
