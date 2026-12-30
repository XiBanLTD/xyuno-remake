import {thinkingLevels} from '@xinyuzhou/contracts/model-thinking';
import {createHash} from 'node:crypto';

import type {AppliedRelease, FailureCode, ModelPeer, ModelTarget, ReleaseNotice, SnapshotStore} from './ports/model-sync.js';
export type {AppliedRelease, ModelPeer, ModelTarget, ReleaseNotice, SnapshotStore} from './ports/model-sync.js';

export class ModelDigestConflict extends Error {}
/** Batch 6: the uses a snapshot may name an execution model for (the player's own chat model is chosen by the player). */
export const executionPurposes = ['summary', 'short', 'long', 'regenerate', 'agent_panel', 'agent_panel_repair', 'support', 'prompt_test', 'image', 'video'] as const;

function text(value: unknown) {
    return typeof value === 'string' && value.length <= 200 && value.trim().length > 0;
}
function list(values: unknown): values is string[] {
    return Array.isArray(values) && values.length <= 1000 && values.every(text);
}
function record(value: unknown, fields: string): asserts value is Record<string, unknown> {
    const keys = fields.split(' ');
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) {
        throw Error('Unexpected model distribution fields');
    }
}
export function validate(payload: string, event: ReleaseNotice, target: ModelTarget) {
    if (typeof payload !== 'string' || createHash('sha256').update(payload).digest('hex') !== event.digest) {
        throw Error('Snapshot checksum mismatch');
    }
    const snapshot: unknown = JSON.parse(payload);
    // `purposes` is optional (batch 6): which model runs each non-chat use. A snapshot without it stays valid.
    const named = !!snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && Object.hasOwn(snapshot, 'purposes');
    record(snapshot, 'tenant_id node_id sequence models' + (named ? ' purposes' : ''));
    if (snapshot.tenant_id !== target.tenant_id || snapshot.node_id !== target.node_id
        || snapshot.sequence !== event.sequence || !Array.isArray(snapshot.models)) {
        throw Error('Invalid snapshot target');
    }
    const ids = new Set<string>();
    for (const model of snapshot.models) {
        const selected = !!model && typeof model === 'object' && Object.hasOwn(model, 'thinking_level');
        const bound = !!model && typeof model === 'object' && Object.hasOwn(model, 'binding_digest');
        record(model, 'id version display_name provider_id upstream_model context_tokens output_tokens thinking_levels pricing_ref guardrail_policy_ref permissions' + (bound ? ' binding_digest' : '') + (selected ? ' thinking_level' : ''));
        if (bound && (typeof model.binding_digest !== 'string' || !/^[a-f0-9]{64}$/.test(model.binding_digest)
            || (model.id === 'qwen3.7-plus' && model.provider_id === 'lingxin' && model.upstream_model === 'qwen3.7-plus'))) {
            throw Error('Invalid model binding digest');
        }
        if (typeof model.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(model.id) || ids.has(model.id)
            || ![model.display_name, model.provider_id, model.upstream_model, model.pricing_ref, model.guardrail_policy_ref].every(text)
            || ![model.version, model.context_tokens, model.output_tokens].every(n => Number.isSafeInteger(n) && Number(n) > 0)
            || Number(model.context_tokens) < 2048 || Number(model.context_tokens) > 2000000
            || Number(model.output_tokens) >= Number(model.context_tokens)
            || !list(model.thinking_levels) || !Array.isArray(model.permissions)
            || !model.permissions.length || model.permissions.length > 1000) {
            throw Error('Invalid model release');
        }
        const supported = thinkingLevels(model.upstream_model as string);
        if ((model.thinking_levels as string[]).some(level => !supported.includes(level))
            || new Set(model.thinking_levels as string[]).size !== (model.thinking_levels as string[]).length
            || (selected && (typeof model.thinking_level !== 'string' || !(model.thinking_levels as string[]).includes(model.thinking_level)))) {
            throw Error('Invalid model thinking level');
        }
        ids.add(model.id);
        for (const grant of model.permissions) {
            record(grant, 'configuration_ids capabilities');
            if (!list(grant.configuration_ids) || !list(grant.capabilities) || !grant.capabilities.length) {
                throw Error('Invalid model grants');
            }
        }
    }
    if (named) {
        const purposes = (snapshot as {purposes: unknown}).purposes;
        const seen = new Set<string>();
        if (!Array.isArray(purposes) || purposes.length > executionPurposes.length) throw Error('Invalid execution purposes');
        for (const row of purposes) {
            record(row, 'purpose model');
            if (!(executionPurposes as readonly string[]).includes(row.purpose as string) || seen.has(row.purpose as string) || typeof row.model !== 'string' || !ids.has(row.model)) {
                throw Error('Invalid execution purpose');
            }
            seen.add(row.purpose as string);
        }
    }
    return snapshot;
}

function compare(event: ReleaseNotice, current?: AppliedRelease) {
    if (current) {
        if (BigInt(current.target_sequence) > BigInt(event.sequence)) return 'stale';
        if (current.target_sequence === event.sequence && current.target_digest !== event.digest) {
            throw new ModelDigestConflict('Conflicting model snapshot digest');
        }
    }
    if (!current || BigInt(current.sequence) < BigInt(event.sequence)) return 'applied';
    if (current.sequence !== event.sequence) return 'stale';
    if (event.digest !== current.digest) throw new ModelDigestConflict('Conflicting model snapshot digest');
    return 'unchanged';
}

export function activeSnapshot(row: AppliedRelease | undefined, target: ModelTarget) {
    if (!row) return null;
    try {
        return validate(row.payload, {
            sequence: row.sequence, digest: row.digest, event_id: '', emergency: false
        }, target);
    } catch {
        // A corrupt durable snapshot cannot authorize a request. Report without its contents.
        console.error('Stored model snapshot validation failed');
        return null;
    }
}

export async function synchronizeModels(target: ModelTarget, peer: ModelPeer, store: SnapshotStore) {
    const {event} = await peer.latest();
    if (event === null) return 'empty';
    if (!event || typeof event.event_id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event.event_id)
        || typeof event.sequence !== 'string' || !/^[1-9]\d{0,18}$/.test(event.sequence) || BigInt(event.sequence) > 9223372036854775807n
        || typeof event.digest !== 'string' || !/^[a-f0-9]{64}$/.test(event.digest) || typeof event.emergency !== 'boolean') {
        throw Error('Invalid model notification');
    }
    let code: FailureCode = 'apply_failed';
    try {
        await store.observe(event);
        let current = await store.current();
        let result = compare(event, current);
        if (result === 'applied') {
            const {payload} = await peer.snapshot(event);
            code = 'invalid_snapshot';
            validate(payload, event, target);
            code = 'apply_failed';
            await store.activate(event, payload);
            current = await store.current();
            if (!current) throw Error('Missing current model snapshot');
            const status = compare(event, current);
            if (status !== 'unchanged') result = status;
        }
        if (result !== 'stale') {
            // Validate the bytes that are durable, including on every same-version renewal.
            code = 'invalid_snapshot';
            if (!current || current.sequence !== event.sequence) throw Error('Missing applied model snapshot');
            validate(current.payload, event, target);
            code = 'apply_failed';
            const receipt = await peer.acknowledge(event);
            const now = Date.now();
            const expires = Date.parse(receipt.lease_expires_at ?? '');
            if (receipt.ok !== true || !Number.isFinite(expires) || expires <= now || expires > now + 35000) {
                throw Error('Invalid model lease');
            }
            const localLease = new Date(Math.min(expires, now + 30000)).toISOString();
            await store.confirm(event, localLease, current.payload);
        }
        return result;
    } catch (error) {
        if (peer.failure) {
            try {
                await peer.failure(event, error instanceof ModelDigestConflict ? 'digest_conflict' : code);
            } catch {
                console.error('Model synchronization failure reporting failed');
            }
        }
        throw error;
    }
}
