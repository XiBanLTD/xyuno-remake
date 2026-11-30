import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaxonomyService } from '../../src/business/taxonomy/service.js';

const actor = { id: 'platform-owner', role: 'superadmin' };
const input = { kind: 'category', name: '仙侠古风', aliases: [], scope: 'character', create_visible: true, discover_visible: true, create_order: 2, discover_order: 1, enabled: true };
function fixture() {
    let rows = new Map(), operations = new Map(), audit = [];
    const repository = { async transaction(write, run) {
        const draft = new Map(structuredClone([...rows])), ops = new Map(structuredClone([...operations])), events = structuredClone(audit);
        const result = await run({
            list: async () => [...draft.values()], get: async id => draft.get(id), put: async row => draft.set(row.id, row),
            operation: async (actor, key) => ops.get(`${actor}:${key}`), saveOperation: async (actor, key, value) => ops.set(`${actor}:${key}`, value),
            audit: async (...args) => events.push(args),
        });
        if (write) { rows = draft; operations = ops; audit = events; }
        return result;
    } };
    let id = 0;
    return { service: new TaxonomyService(repository, () => '2026-11-30T00:00:00.000Z', () => `term-${++id}`), audits: () => audit };
}
test('rename preserves stable identity and old aliases; namespace includes disabled terms', async () => {
    const { service, audits } = fixture();
    const row = await service.save(actor, input, 'create-001');
    const renamed = await service.save(actor, { ...input, name: '古风仙侠', revision: row.revision, enabled: false }, 'rename-001', row.id);
    assert.equal(renamed.id, row.id);
    assert.deepEqual(renamed.aliases, ['仙侠古风']);
    assert.equal(renamed.revision, 2);
    assert.equal((await service.forClient({ scope: 'character' })).items.length, 0);
    assert.equal((await service.list({ include_disabled: true })).items.length, 1);
    await assert.rejects(service.save(actor, input, 'duplicate-001'), { code: 'taxonomy_name_conflict' });
    assert.equal(audits().length, 2);
});
test('idempotency replays once and revision conflict does not write', async () => {
    const { service, audits } = fixture();
    const row = await service.save(actor, input, 'create-001');
    assert.deepEqual(await service.save(actor, input, 'create-001'), row);
    await assert.rejects(service.save(actor, { ...input, name: '不同' }, 'create-001'), { code: 'idempotency_conflict' });
    await assert.rejects(service.save(actor, { ...input, revision: 0 }, 'update-001', row.id), { code: 'revision_conflict' });
    assert.equal(audits().length, 1);
});
test('surface flags, independent order, work scope and platform authorization', async () => {
    const { service } = fixture();
    await assert.rejects(service.save({ id: 'tenant-admin', role: 'admin', tenant_id: 't1' }, input, 'create-001'), { code: 'permission_denied' });
    await assert.rejects(service.save(actor, { ...input, scope: 'story' }, 'create-002'), { code: 'invalid_scope' });
    await service.save(actor, input, 'create-003');
    await service.save(actor, { ...input, kind: 'tag', name: '慢热', scope: 'all', create_order: 0, discover_visible: false }, 'create-004');
    await service.save(actor, { ...input, kind: 'tag', name: '纯爱', scope: 'story', create_order: 1, discover_order: 0 }, 'create-005');
    assert.deepEqual((await service.forClient({ scope: 'story', surface: 'create' })).items.map(row => row.name), ['慢热', '纯爱']);
    assert.deepEqual((await service.forClient({ scope: 'story', surface: 'discover' })).items.map(row => row.name), ['纯爱']);
    assert.deepEqual((await service.forClient({ scope: 'character', surface: 'discover' })).items.map(row => row.name), ['仙侠古风']);
});
test('historical scopes reserve old aliases after scope narrowing', async () => {
    const { service } = fixture();
    const content = { ...input, kind: 'tag', scope: 'all' };
    const term = await service.save(actor, content, 'create-001');
    const narrowed = await service.save(actor, { ...content, scope: 'story', name: '古风仙侠', revision: 1 }, 'narrow-001', term.id);
    assert.deepEqual(narrowed.scope_history, ['all', 'story']);
    await assert.rejects(service.save(actor, { ...content, scope: 'character' }, 'create-002'), { code: 'taxonomy_name_conflict' });
});
