import assert from 'node:assert/strict';
import test from 'node:test';
import {PgRetentionSettingsStore} from '../../src/data/security-audit/retention-settings.js';
import {withCaseDatabase} from './helpers/property.js';
// Task 16.2: the store keeps one settings row and one revision record per change.
const revisions = (db: Parameters<Parameters<typeof withCaseDatabase>[0]>[0]) => db.query(
  'SELECT revision,audit_days,moderation_request_days,previous_audit_days,previous_moderation_request_days,actor_id FROM business_archive.security_audit_retention_revisions ORDER BY revision');
test('read is empty until initialize writes the defaults as revision 0', async () => {
  await withCaseDatabase(async db => {
    const store = new PgRetentionSettingsStore(db);
    assert.equal(await store.read(), undefined);
    await store.initialize({auditDays: 180, moderationRequestDays: 7});
    const settings = await store.read();
    assert.deepEqual({...settings, updated_at: typeof settings?.updated_at}, {audit_days: 180, moderation_request_days: 7, revision: 0, updated_by: 'system:initial', updated_at: 'string'});
    assert.deepEqual((await revisions(db)).rows, [{revision: 0, audit_days: 180, moderation_request_days: 7, previous_audit_days: null, previous_moderation_request_days: null, actor_id: 'system:initial'}]);
  });
});
test('initialize does nothing once initialized, also under concurrent calls', async () => {
  await withCaseDatabase(async db => {
    const store = new PgRetentionSettingsStore(db);
    await Promise.all([1, 2, 3, 4].map(n => store.initialize({auditDays: 10 * n, moderationRequestDays: n})));
    const first = await store.read();
    await store.initialize({auditDays: 999, moderationRequestDays: 99});
    assert.deepEqual(await store.read(), first);
    assert.equal((await revisions(db)).rowCount, 1);
  });
});
test('change compares the revision, bumps it and records previous and new values', async () => {
  await withCaseDatabase(async db => {
    const store = new PgRetentionSettingsStore(db);
    await store.initialize({auditDays: 180, moderationRequestDays: 7});
    const saved = await store.change({revision: 0, audit_days: 90, moderation_request_days: 3}, 'root-1');
    assert.deepEqual({...saved, updated_at: typeof saved?.updated_at}, {audit_days: 90, moderation_request_days: 3, revision: 1, updated_by: 'root-1', updated_at: 'string'});
    assert.equal(await store.change({revision: 0, audit_days: 30, moderation_request_days: 1}, 'root-2'), undefined);
    assert.deepEqual((await store.read())?.revision, 1);
    assert.deepEqual((await revisions(db)).rows[1], {revision: 1, audit_days: 90, moderation_request_days: 3, previous_audit_days: 180, previous_moderation_request_days: 7, actor_id: 'root-1'});
    assert.equal((await revisions(db)).rowCount, 2);
  });
});
test('two concurrent changes with the same revision: exactly one succeeds', async () => {
  await withCaseDatabase(async db => {
    const store = new PgRetentionSettingsStore(db);
    await store.initialize({auditDays: 180, moderationRequestDays: 7});
    const results = await Promise.all([
      store.change({revision: 0, audit_days: 10, moderation_request_days: 2}, 'a'),
      store.change({revision: 0, audit_days: 20, moderation_request_days: 3}, 'b'),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await revisions(db)).rowCount, 2);
  });
});
