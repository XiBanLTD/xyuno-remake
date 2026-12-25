import test from 'node:test';
import assert from 'node:assert/strict';
import { Database, databaseError } from '../../src/data/database.js';
import { mutation, fingerprint } from '../../src/runtime/transactions.js';
import { personaService, personaResult } from '../../src/runtime/persona-bridge.js';
import { accountService, accountResult } from '../../src/runtime/account-bridge.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('Drizzle repositories preserve connection, idempotency, commit-on-error and persona transactions', async t => {
  const pg = temporaryPostgres();
  const db = new Database(pg.config, 'migration_test');
  t.after(async () => { await db.close(); pg.close(); });
  await db.migrate();
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES ('alice','tenant','alice'),('bob','tenant','bob')");
  const account = { id: 'alice' };
  await t.test('concurrent duplicate mutation runs once and conflicting replay fails', async () => {
    let executed = 0;
    const run = () => mutation(db, account, 'request-0001', { b: 2, a: 1 }, async c => {
      executed++;
      await c.query("UPDATE accounts SET revision=revision+1 WHERE id='alice'");
      return { accepted: true };
    });
    const results = await Promise.all(Array.from({ length: 12 }, run));
    assert.equal(executed, 1);
    assert.ok(results.every(r => r.accepted));
    assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision, 1);
    await assert.rejects(mutation(db, account, 'request-0001', { a: 3 }, async () => null), { code: 'idempotency_conflict' });
    assert.equal(fingerprint({ b: 2, a: 1 }), fingerprint({ a: 1, b: 2 }));
  });
  await t.test('failure outcome commits, thrown failure rolls back both business and idempotency', async () => {
    const result = await mutation(db, account, 'request-0002', {}, async c => {
      await c.query("UPDATE accounts SET revision=revision+1 WHERE id='alice'");
      return { _error: { code: 'invalid_pin' } };
    });
    assert.equal(result._error.code, 'invalid_pin');
    await assert.rejects(mutation(db, account, 'request-0003', {}, async c => {
      await c.query("UPDATE accounts SET revision=revision+1 WHERE id='alice'");
      throw new Error('rollback');
    }), /rollback/);
    assert.equal((await db.query("SELECT revision FROM accounts WHERE id='alice'")).rows[0].revision, 2);
    assert.equal((await db.query("SELECT count(*)::int n FROM idempotency WHERE key='request-0003'")).rows[0].n, 0);
  });
  await t.test('personas retain defaults, ownership, optimistic revision, references and atomic rollback', async () => {
    const events = [];
    const assets = {
      requirePrivateAccess: async id => { events.push(['access', id]); },
      replaceReferences: async (id, ids) => { events.push(['references', id, ids]); },
    };
    const create = await mutation(db, account, 'persona-create', {}, c =>
      personaResult(() => personaService(c, assets).create('alice', { name: '原名' })));
    assert.equal(create.revision, 0); assert.equal(create.description, '');
    assert.equal(create.client_ref, null); assert.equal(create.avatar_asset_id, null);
    assert.ok(create.updated_at instanceof Date);
    await db.transaction(async c => {
      const service = personaService(c, assets);
      assert.equal((await service.list('alice', 1, '')).items[0].id, create.id);
      await assert.rejects(personaResult(() => service.get('bob', create.id)), { status: 404, code: 'not_found' });
      await assert.rejects(personaResult(() => service.change('alice', create.id, 'PATCH', { revision: 1, name: 'wrong' })), { status: 409 });
    });
    const updated = await mutation(db, account, 'persona-update', {}, c =>
      personaResult(() => personaService(c, assets).change('alice', create.id, 'PATCH', { revision: 0, name: '新名' })));
    assert.equal(updated.revision, 1); assert.equal(updated.name, '新名');
    await assert.rejects(mutation(db, account, 'persona-invalid', {}, async c => {
      await personaResult(() => personaService(c, assets).change('alice', create.id, 'PATCH', { revision: 1, name: '' }));
    }), { code: 'invalid_field' });
    assert.equal((await db.query('SELECT revision FROM personas WHERE id=$1', [create.id])).rows[0].revision, 1);
    assert.ok(events.some(e => e[0] === 'references'));
    await mutation(db, account, 'persona-delete', {}, c =>
      personaResult(() => personaService(c, assets).change('alice', create.id, 'DELETE', { revision: 1 })));
    assert.equal((await db.query('SELECT * FROM personas WHERE id=$1', [create.id])).rows.length, 0);
  });
  await t.test('account settings preserve validation order, JSON values, revision and fact ownership', async () => {
    const update = (key, body) => mutation(db, account, key, body, c => accountResult(() => accountService(c).preferences('alice', body)));
    await assert.rejects(update('prefs-invalid', { revision: 0, display: { unsupported: true } }), { code: 'revision_conflict' });
    await assert.rejects(update('prefs-invalid-player', { revision: 2, preferences: { player: { name: 123 } } }), { code: 'invalid_field' });
    const body = { revision: 2, preferences: { player: { name: '玩家', gender: 'other' }, custom: [1, null, { a: true }] }, display: { name: '名字' } };
    const updated = await update('prefs-update', body);
    assert.equal(updated.revision, 3);
    assert.deepEqual(updated.preferences, body.preferences);
    assert.deepEqual(await update('prefs-update', body), updated);
    const settings = await mutation(db, account, 'profile-settings', {}, c => accountResult(() => accountService(c).settings('alice', { revision: 3, extraction_enabled: false })));
    assert.deepEqual(settings, { settings: { extraction_enabled: false, injection_enabled: true }, revision: 4 });
    await db.query("INSERT INTO account_profiles(id,account_id,category,fact,status) VALUES ('fact-1','alice','general','原事实','inferred')");
    await db.transaction(async c => {
      const service = accountService(c);
      await assert.rejects(accountResult(() => service.changeFact('bob', 'fact-1', 'DELETE', { revision: 0 })), { code: 'not_found', status: 404 });
      const changed = await service.changeFact('alice', 'fact-1', 'PATCH', { revision: 0, fact: '确认事实' });
      assert.equal(changed.status, 'confirmed'); assert.equal(changed.revision, 1);
      assert.ok(changed.updated_at instanceof Date);
      assert.equal((await service.profile('alice', settings.settings, 4)).facts.length, 1);
      const removed = await service.changeFact('alice', 'fact-1', 'DELETE', { revision: 1 });
      assert.equal(removed.status, 'deleted'); assert.equal(removed.fact, '确认事实');
      assert.equal((await service.profile('alice', settings.settings, 4)).facts.length, 0);
    });
    assert.equal((await db.query("SELECT count(*)::int n FROM idempotency WHERE key LIKE 'prefs-invalid%'" )).rows[0].n, 0);
  });
  await t.test('Drizzle wrapped temporary errors retain the legacy classification', () => {
    const cause = Object.assign(new Error('fixture'), { code: '40P01' });
    const result = databaseError(new Error('query wrapper', { cause }), 'transaction');
    assert.equal(result.code, 'database_unavailable'); assert.equal(result.status, 503);
    const permanent = Object.assign(new Error('fixture'), { code: '23505' });
    assert.equal(databaseError(permanent, 'query'), permanent);
  });
  await t.test('separate schema instances and repeatable read snapshots remain isolated', async () => {
    const other = new Database(pg.config, 'other_test');
    try {
      await other.migrate();
      assert.equal((await other.query("SELECT count(*)::int n FROM accounts WHERE id='alice'")).rows[0].n, 0);
      await db.transaction(async c => {
        assert.equal((await c.query('SHOW transaction_isolation')).rows[0].transaction_isolation, 'repeatable read');
        assert.equal((await c.query('SHOW transaction_read_only')).rows[0].transaction_read_only, 'on');
      }, { readOnlySnapshot: true });
      assert.equal(await db.ping(), true);
    } finally { await other.close(); }
  });
});
