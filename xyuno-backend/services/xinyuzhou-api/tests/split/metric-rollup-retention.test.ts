import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {withCaseDatabase} from './helpers/property.js';

// Migration 0040: moderation_metric_rollup() skips the hourly subtraction inside transactions that SET LOCAL xyuno.retention = 'on'.
const tenants = ['t1', 't2'] as const;
const ids = {t1: ['a1', 'a2', 'a3'], t2: ['b1', 'b2', 'b3']} as const;

async function seed(db: Database) {
  for (const tenant of tenants) for (const id of ids[tenant]) {
    await db.query(
      `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,account_id,raw)
       VALUES($1,'req-'||$1,'svc','2026-01-01T10:30:00+08:00',$2,'acc','{"detector_called":true}'::jsonb)`, [id, tenant]);
  }
}
const hourly = async (db: Database) => (await db.query<{scope: {tenant_id: string}; records: string; called: string}>(
  `SELECT scope,records,called FROM business_archive.moderation_metric_hourly ORDER BY scope->>'tenant_id'`))
  .rows.map(row => ({tenant: row.scope.tenant_id, records: Number(row.records), called: Number(row.called)}));
const facts = async (db: Database) => (await db.query<{id: string}>(
  'SELECT id FROM business_archive.moderation_metric_facts ORDER BY id')).rows.map(row => row.id);
const remove = (db: Database, list: string[]) => db.query(
  'DELETE FROM business_archive.security_audit_records WHERE id = ANY($1)', [list]);

test('seeded records produce facts and hourly rows', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    assert.deepEqual(await facts(db), ['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
    assert.deepEqual(await hourly(db), [{tenant: 't1', records: 3, called: 3}, {tenant: 't2', records: 3, called: 3}]);
  });
});

test('deleting with xyuno.retention on removes facts and leaves the hourly rollup untouched', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    const before = await hourly(db);
    await db.transaction(async client => {
      await client.query("SET LOCAL xyuno.retention = 'on'");
      await client.query('DELETE FROM business_archive.security_audit_records WHERE id = ANY($1)', [['a1', 'a2', 'b1']]);
    });
    assert.deepEqual(await facts(db), ['a3', 'b2', 'b3']);
    assert.deepEqual(await hourly(db), before);
  });
});

test('deleting without the setting still subtracts from the hourly rollup', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    await remove(db, ['a1', 'b1', 'b2']);
    assert.deepEqual(await facts(db), ['a2', 'a3', 'b3']);
    assert.deepEqual(await hourly(db), [{tenant: 't1', records: 2, called: 2}, {tenant: 't2', records: 1, called: 1}]);
  });
});

test('SET LOCAL does not leak into the next transaction on the same connection', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL xyuno.retention = 'on'");
      await client.query("DELETE FROM business_archive.security_audit_records WHERE id='a1'");
      await client.query('COMMIT');
      assert.deepEqual(await hourly(db), [{tenant: 't1', records: 3, called: 3}, {tenant: 't2', records: 3, called: 3}]);

      assert.notEqual((await client.query("SELECT current_setting('xyuno.retention', true) AS v")).rows[0].v, 'on');
      await client.query('BEGIN');
      await client.query("DELETE FROM business_archive.security_audit_records WHERE id='a2'");
      await client.query('COMMIT');
      assert.deepEqual(await hourly(db), [{tenant: 't1', records: 2, called: 2}, {tenant: 't2', records: 3, called: 3}]);

      // A rolled-back retention transaction does not leak either.
      await client.query('BEGIN');
      await client.query("SET LOCAL xyuno.retention = 'on'");
      await client.query('ROLLBACK');
      await client.query("DELETE FROM business_archive.security_audit_records WHERE id='b1'");
      assert.deepEqual(await hourly(db), [{tenant: 't1', records: 2, called: 2}, {tenant: 't2', records: 2, called: 2}]);
    } finally {
      client.release();
    }
    assert.deepEqual(await facts(db), ['a3', 'b2', 'b3']);
  });
});

test('inserts after a retention transaction on the same connection are still counted', async () => {
  await withCaseDatabase(async db => {
    await seed(db);
    await db.transaction(async client => {
      await client.query("SET LOCAL xyuno.retention = 'on'");
      await client.query("DELETE FROM business_archive.security_audit_records WHERE id='a1'");
    });
    await db.query(
      `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,tenant_id,account_id,raw)
       VALUES('a9','req-a9','svc','2026-01-01T10:30:00+08:00','t1','acc','{"detector_called":true}'::jsonb)`);
    assert.deepEqual(await hourly(db), [{tenant: 't1', records: 4, called: 4}, {tenant: 't2', records: 3, called: 3}]);
  });
});
