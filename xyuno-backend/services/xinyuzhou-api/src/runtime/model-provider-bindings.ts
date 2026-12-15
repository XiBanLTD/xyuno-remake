import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { AdmissionSnapshot } from '../business/inference/model-admission.js';
import { gatewayModelRoute } from '../business/inference/model-admission.js';

export type LocalProvider = { id: string; revision: number; base_url: string; credential: string };
type Binding = { provider_id: string; credential_ref: string; provider_revision: number; base_url: string };
export function parseProviderBindings(value: unknown): Binding[] {
    if (!Array.isArray(value)) throw new Error('Invalid model provider bindings');
    const keys = ['base_url', 'credential_ref', 'provider_id', 'provider_revision'];
    const seen = new Set<string>();
    return value.map((row) => {
        if (
            !row ||
            typeof row !== 'object' ||
            Object.keys(row).sort().join() !== keys.join() ||
            !['provider_id', 'credential_ref', 'base_url'].every(
                (key) => typeof row[key] === 'string' && row[key].length > 0,
            ) ||
            row.provider_id.length > 200 ||
            !row.provider_id.trim() ||
            !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}$/.test(row.credential_ref) ||
            /^(?:bearer(?:[ :_-]|$)|sk-)/i.test(row.credential_ref) ||
            !Number.isSafeInteger(row.provider_revision) ||
            row.provider_revision < 0
        )
            throw new Error('Invalid model provider bindings');
        let url: URL;
        try {
            url = new URL(row.base_url);
        } catch {
            throw new Error('Invalid model provider bindings');
        }
        if (
            row.base_url.length > 2000 ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            !(
                url.protocol === 'https:' ||
                (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
            )
        )
            throw new Error('Invalid model provider bindings');
        const key = JSON.stringify([row.provider_id, row.credential_ref]);
        if (seen.has(key)) throw new Error('Invalid model provider bindings');
        seen.add(key);
        return row as Binding;
    });
}
/** Fail closed while retaining the gateway's independent credential route. */
export async function resolveProviderBindings(
    snapshot: AdmissionSnapshot,
    providers: (ids: string[]) => Promise<LocalProvider[]>,
    open: (value: string) => string,
    path = process.env.MODEL_PROVIDER_BINDINGS_FILE,
): Promise<AdmissionSnapshot> {
    const builtin = (model: AdmissionSnapshot['models'][number]) =>
        model.id === gatewayModelRoute.id &&
        model.provider_id === gatewayModelRoute.provider_id &&
        model.upstream_model === gatewayModelRoute.upstream_model;
    const closed = () => ({ ...snapshot, models: snapshot.models.filter(builtin) });
    if (!path || !snapshot.models.some((model) => !builtin(model))) return closed();
    let bindings: Binding[];
    try {
        bindings = parseProviderBindings(JSON.parse(await readFile(path, 'utf8')));
    } catch {
        return closed();
    }
    const digest = (binding: Binding) =>
        createHash('sha256')
            .update(JSON.stringify([binding.provider_id, binding.credential_ref]))
            .digest('hex');
    const wanted = new Set(
        snapshot.models
            .filter((model) => !builtin(model))
            .map((model) => JSON.stringify([model.provider_id, model.binding_digest])),
    );
    const candidates = bindings.filter((binding) =>
        wanted.has(JSON.stringify([binding.provider_id, digest(binding)])),
    );
    if (!candidates.length) return closed();
    const local = await providers([...new Set(candidates.map((binding) => binding.provider_id))]);
    const byId = new Map(local.map((provider) => [provider.id, provider]));
    const valid = new Map<string, LocalProvider>();
    const decrypted = new Map<string, boolean>();
    for (const binding of candidates) {
        const provider = byId.get(binding.provider_id);
        if (
            !provider ||
            provider.revision !== binding.provider_revision ||
            provider.base_url !== binding.base_url
        )
            continue;
        if (!decrypted.has(provider.credential)) {
            try {
                decrypted.set(provider.credential, !!open(provider.credential));
            } catch {
                decrypted.set(provider.credential, false);
            }
        }
        if (decrypted.get(provider.credential))
            valid.set(JSON.stringify([binding.provider_id, digest(binding)]), provider);
    }
    return {
        ...snapshot,
        models: snapshot.models.flatMap((model) => {
            if (builtin(model)) return [model];
            const provider = valid.get(JSON.stringify([model.provider_id, model.binding_digest]));
            return provider
                ? [
                      {
                          ...model,
                          local_binding: {
                              provider_revision: provider.revision,
                              base_url: provider.base_url,
                          },
                      },
                  ]
                : [];
        }),
    };
}
