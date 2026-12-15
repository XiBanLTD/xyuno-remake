import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { resolveProviderBindings, parseProviderBindings } from '../../src/runtime/model-provider-bindings.js';
import {
    ModelAdmission,
    gatewayModelRoute,
    type AdmissionSnapshot,
} from '../../src/business/inference/model-admission.js';
import type { InferenceAccount } from '../../src/business/ports/inference.js';
const binding = {
    provider_id: 'p',
    credential_ref: 'vault/local',
    provider_revision: 1,
    base_url: 'https://example.test/v1',
};
const route = { id: 'external', provider_id: 'p', upstream_model: 'model' };
const model = {
    ...route,
    binding_digest: createHash('sha256')
        .update(JSON.stringify(['p', 'vault/local']))
        .digest('hex'),
    permissions: [{ configuration_ids: [], capabilities: ['text'] }],
};
const snapshot: AdmissionSnapshot = {
    tenant_id: 't',
    models: [model, { ...gatewayModelRoute, permissions: model.permissions }],
};
const provider = { id: 'p', revision: 1, base_url: binding.base_url, credential: 'encrypted' };
test('strict bindings reject malformed, unknown, duplicate and secret references', () => {
    assert.equal(parseProviderBindings([{ ...binding, provider_revision: 0 }])[0].provider_revision, 0);
    for (const value of [
        {},
        [{ ...binding, secret: 'private' }],
        [binding, binding],
        [{ ...binding, credential_ref: 'sk-secret' }],
        [{ ...binding, credential_ref: ' ' }],
        [{ ...binding, provider_revision: -1 }],
    ])
        assert.throws(
            () => parseProviderBindings(value),
            (e) => e instanceof Error && e.message === 'Invalid model provider bindings',
        );
});
test('binding hot updates, credentials, route revisions and database failures', async () => {
    const dir = await mkdtemp(tmpdir() + '/bindings-'),
        path = dir + '/bindings.json';
    let calls = 0;
    const providers = async (ids: string[]) => {
        calls++;
        assert.deepEqual(ids, ['p']);
        return [provider];
    };
    const resolve = (s = snapshot, open = (_: string) => 'secret') =>
        resolveProviderBindings(s, providers, open, path);
    try {
        await writeFile(path, JSON.stringify([binding]));
        const accepted = await resolve();
        assert.equal(accepted.models.length, 2);
        const admission = new ModelAdmission(async () => accepted),
            account = { tenant_id: 't' } as InferenceAccount;
        assert.equal(
            await admission.allows(
                account,
                { ...route, provider_revision: 1, base_url: binding.base_url },
                'c',
            ),
            true,
        );
        for (const stale of [
            { provider_revision: 2, base_url: binding.base_url },
            { provider_revision: 1, base_url: 'https://other.test' },
        ])
            assert.equal(await admission.allows(account, { ...route, ...stale }, 'c'), false);
        for (const open of [
            () => '',
            () => {
                throw Error('private');
            },
        ])
            assert.deepEqual(
                (await resolve(snapshot, open)).models.map((m) => m.id),
                [gatewayModelRoute.id],
            );
        assert.equal(
            (await resolve({ ...snapshot, models: [{ ...model, binding_digest: undefined }] })).models.length,
            0,
        );
        for (const value of [
            '{',
            JSON.stringify([{ ...binding, provider_revision: 2 }]),
            JSON.stringify([{ ...binding, base_url: 'https://other.test' }]),
            JSON.stringify([binding, binding]),
        ]) {
            await writeFile(path, value);
            assert.deepEqual(
                (await resolve()).models.map((m) => m.id),
                [gatewayModelRoute.id],
            );
        }
        await writeFile(path, JSON.stringify([binding]));
        assert.equal((await resolve()).models.length, 2);
        await assert.rejects(
            () =>
                resolveProviderBindings(
                    snapshot,
                    async () => {
                        throw Error('database failed');
                    },
                    () => 'secret',
                    path,
                ),
            /database failed/,
        );
        calls = 0;
        await resolveProviderBindings(snapshot, providers, () => 'secret', '');
        await resolve({ ...snapshot, models: [snapshot.models[1]] });
        assert.equal(calls, 0);
        assert.equal(JSON.stringify(accepted).includes('encrypted'), false);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
