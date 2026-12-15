import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import { createManagementApp } from '../src/api/app.js';
import { createModelNodeGrantValidator } from '../src/business/model-delivery.js';
import { ModelCatalogService } from '../src/business/model-catalog.js';
import { PgModelCatalogStore } from '../src/data/model-catalog.js';
test('provider authority, atomic multi-model withdrawal and restart over loopback HTTP', async () => {
    const admin = new pg.Pool({ host: '127.0.0.1', database: 'postgres' });
    const database = 'provider_test_' + randomBytes(8).toString('hex');
    await admin.query('CREATE DATABASE ' + database);
    const pool = new pg.Pool({ host: '127.0.0.1', database });
    let server: ReturnType<ReturnType<typeof createManagementApp>['listen']> | undefined;
    try {
        const store = new PgModelCatalogStore(pool);
        await store.initialize();
        const service = new ModelCatalogService(store, createModelNodeGrantValidator(async () => [{ tenant_id: 't', node_id: 'n', token_sha256: 'a'.repeat(64), model_grants: ['a','b','c','d'].map(model_id => ({model_id,configuration_ids:[],capabilities:['text']})) }]), async () => {});
        const app = createManagementApp({ authenticate: async () => ({ id: 'synthetic', name: 'Synthetic', role: 'superadmin' }) } as any, { clean: (v: unknown) => v }, { modelCatalog: service });
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + (server.address() as any).port;
        const call = async (path: string, body?: unknown, role = 'superadmin') => {
            const r = await fetch(origin + '/api/model-catalog/' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'x-role': role }, body: body ? JSON.stringify(body) : undefined });
            return { status: r.status, body: await r.json() };
        };
        const ok = async (path: string, body?: unknown) => { const r = await call(path, path.endsWith('/draft') ? {reason:'synthetic draft', ...(body as object)} : body); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body as any; };
        const provider = (revision: number, enabled: boolean, affected_models: unknown[] = []) => ({ revision, display_name: 'Synthetic provider', credential_ref: 'vault/p', enabled, reason: 'synthetic change', affected_models });
        const model = (id: string, provider_id = 'p') => ({ id, display_name: id, provider_id, upstream_model: id, credential_ref: 'vault/p', provider_enabled: true, context_tokens: 4096, output_tokens: 256, capabilities: ['text'], thinking_levels: [], scopes: [{ tenant_id: 't', node_ids: ['n'], configuration_ids: [], capabilities: ['text'] }], pricing_ref: 'price', guardrail_policy_ref: 'guard' });
        for (const role of ['dealer', 'admin', 'operator'])
            await assert.rejects(service.handle({ id: 'synthetic', role } as any, 'GET', ['providers', 'list'], undefined), /超级管理员/);
        assert.equal((await call('a/draft', {revision:0,model:model('a')})).status,400);
        assert.equal((await call('a/draft', {revision:0,reason:'reject plaintext',model:{...model('a'),credential_ref:'sk-synthetic-plaintext'}})).status,400);
        await ok('a/draft', { revision: 0, model: model('a') });
        assert.notEqual((await call('a/publications', { revision: 1, action: 'publish', reason: 'forged true' })).status, 200);
        await ok('providers/p/changes', provider(0, true));
        await ok('a/draft', { revision: 1, model: { ...model('a'), credential_ref: 'vault/wrong' } });
        assert.notEqual((await call('a/publications', { revision: 2, action: 'publish', reason: 'wrong ref' })).status, 200);
        await ok('a/draft', { revision: 2, model: model('a') });
        await ok('a/publications', { revision: 3, action: 'publish', reason: 'publish' });
        for (const id of ['b', 'c']) {
            if (id === 'c')
                await ok('providers/q/changes', provider(0, true));
            await ok(id + '/draft', { revision: 0, model: model(id, id === 'c' ? 'q' : 'p') });
            await ok(id + '/publications', { revision: 1, action: 'publish', reason: 'publish' });
        }
        await ok('a/draft', { revision: 4, model: { ...model('a', 'q'), display_name: 'changed draft' } });
        const listed = (await ok('providers/list')).items.find((p: any) => p.id === 'p');
        assert.deepEqual(listed.affected_models, [{ id: 'a', version: 1, display_name: 'a' }, { id: 'b', version: 1, display_name: 'b' }]);
        const affected = listed.affected_models.map(({ id, version }: any) => ({ id, version }));
        assert.equal((await call('providers/p/changes', provider(0, false, affected))).status, 409);
        assert.equal((await call('providers/p/changes', provider(1, false, []))).status, 409);
        await pool.query('ALTER TABLE platform_model_outbox ADD CONSTRAINT reject_provider_stop CHECK (NOT emergency)');
        assert.notEqual((await call('providers/p/changes', provider(1, false, affected))).status, 200);
        assert.equal((await store.read('a'))!.item.status, 'published');
        assert.equal((await store.providerList()).find(p => p.id === 'p')!.revision, 1);
        assert.equal((await pool.query('SELECT * FROM platform_model_provider_audit WHERE id=$1', ['p'])).rowCount, 1);
        await pool.query('ALTER TABLE platform_model_outbox DROP CONSTRAINT reject_provider_stop');
        await ok('providers/p/changes', provider(1, false, affected));
        const stopAudit = (await pool.query('SELECT body FROM platform_model_provider_audit WHERE id=$1 AND revision=$2', ['p', 2])).rows;
        assert.equal(stopAudit.length, 1);
        assert.deepEqual(stopAudit[0].body.affected_models, [
            { id: 'a', version: 1 },
            { id: 'b', version: 1 },
        ]);
        assert.equal((await store.read('a'))!.item.draft.display_name, 'changed draft');
        assert.equal((await store.read('a'))!.versions.at(-1)!.model.provider_id, 'p');
        assert.equal((await store.read('b'))!.item.status, 'disabled');
        assert.equal((await store.read('c'))!.item.status, 'published');
        assert.notEqual((await call('b/rollback', { revision: 3, target_version: 1, reason: 'disabled provider' })).status, 200);
        await ok('providers/p/changes', provider(2, true));
        // Both operations contend on the same distribution lock. Either the stop wins
        // and blocks publication, or publication wins and invalidates the reviewed list.
        await ok('d/draft', { revision: 0, model: model('d') });
        const race = await Promise.all([
            call('d/publications', { revision: 1, action: 'publish', reason: 'race' }),
            call('providers/p/changes', provider(3, false, [])),
        ]);
        assert.equal(race.filter(r => r.status === 200).length, 1);
        const currentProvider = (await store.providerList()).find(p => p.id === 'p')!;
        const currentModel = (await store.read('d'))!.item;
        assert.equal(currentProvider.enabled, currentModel.status === 'published');
        const restarted = new PgModelCatalogStore(pool);
        await restarted.initialize();
        assert.equal((await restarted.read('b'))!.item.status, 'disabled');
        const payloads = (await pool.query('SELECT payload FROM platform_model_outbox WHERE emergency')).rows;
        assert.ok(payloads.length > 0);
        for (const { payload } of payloads) {
            assert.deepEqual(JSON.parse(payload).models.map((m: any) => m.id), ['c']);
            assert.doesNotMatch(payload, /credential_ref|vault\/|synthetic|changed draft/);
        }
    }
    finally {
        if (server)
            await new Promise<void>(resolve => server!.close(() => resolve()));
        await pool.end();
        await admin.query('DROP DATABASE ' + database);
        await admin.end();
    }
});
