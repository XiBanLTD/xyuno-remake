import assert from 'node:assert/strict';
import test from 'node:test';
import type {Database} from '../../src/data/database.js';
import {withCaseDatabase} from './helpers/property.js';

// Migration 0039: audit dashboard projection tables, queue trigger and extended revision bump.
const insertRecord = (db: Database, id: string) => db.query(
  `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw)
   VALUES($1,'req-'||$1,'svc',now(),'{}'::jsonb)`, [id]);
const queue = async (db: Database) => (await db.query<{record_id: string}>(
  'SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id')).rows.map(r => r.record_id);
const revision = async (db: Database, id: string) => Number((await db.query<{dashboard_revision: string}>(
  'SELECT dashboard_revision FROM business_archive.security_audit_records WHERE id=$1', [id])).rows[0].dashboard_revision);
const clearQueue = (db: Database) => db.query('DELETE FROM business_archive.security_audit_dashboard_queue');

test('migration 0039 creates tables, partial indexes and the singleton state row', async () => {
  await withCaseDatabase(async db => {
    const {rows: tables} = await db.query<{tablename: string}>(
      `SELECT tablename FROM pg_tables WHERE schemaname='business_archive' AND tablename = ANY($1) ORDER BY tablename`,
      [['security_audit_dashboard_index', 'security_audit_dashboard_queue', 'security_audit_dashboard_state']]);
    assert.equal(tables.length, 3);

    const {rows: indexes} = await db.query<{indexname: string; indexdef: string}>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='business_archive' AND tablename='security_audit_dashboard_index'`);
    const byName = new Map(indexes.map(row => [row.indexname, row.indexdef]));
    assert.match(byName.get('security_audit_dashboard_index_time')!, /\(request_time DESC, record_id DESC\)\s+WHERE \(?visible\)?/);
    assert.match(byName.get('security_audit_dashboard_index_tenant')!, /\(tenant_id, request_time DESC, record_id DESC\)\s+WHERE \(?visible\)?/);

    const {rows: state} = await db.query<Record<string, unknown>>(
      'SELECT * FROM business_archive.security_audit_dashboard_state');
    // Columns added by 0044 (time-descending backfill) start empty.
    assert.deepEqual(state, [{
      singleton: true, projector_version: 0, backfill_cursor: null,
      backfill_target: 0, backfill_cursor_time: null, backfill_cursor_id: null, covered_from: null,
    }]);
    await assert.rejects(db.query('INSERT INTO business_archive.security_audit_dashboard_state(singleton) VALUES(false)'));
    await assert.rejects(db.query('INSERT INTO business_archive.security_audit_dashboard_state DEFAULT VALUES'));
  });
});

test('inserting an audit record enqueues it once', async () => {
  await withCaseDatabase(async db => {
    assert.deepEqual(await queue(db), []);
    await insertRecord(db, 'a1');
    await insertRecord(db, 'a2');
    assert.deepEqual(await queue(db), ['a1', 'a2']);
  });
});

test('projection input changes bump dashboard_revision and enqueue again', async () => {
  await withCaseDatabase(async db => {
    await insertRecord(db, 'a1');
    await insertRecord(db, 'a2');
    const updates: [string, string, unknown[]][] = [
      ['raw', 'raw=$1::jsonb', ['{"status":"detected"}']],
      ['labels', 'labels=$1', ['abuse']],
      ['scan_result', 'scan_result=$1', ['{}']],
      ['risk_level', 'risk_level=$1', ['R2']],
      ['reconciled_to', 'reconciled_to=$1', ['a2']],
      ['tenant_id', 'tenant_id=$1', ['t1']],
      ['account_id', 'account_id=$1', ['acc1']],
      ['card_id', 'card_id=$1', ['card1']],
      ['conversation_id', 'conversation_id=$1', ['conv1']],
      ['content', 'content=$1', ['hello']],
    ];
    for (const [column, set, params] of updates) {
      await clearQueue(db);
      const before = await revision(db, 'a1');
      await db.query(`UPDATE business_archive.security_audit_records SET ${set} WHERE id='a1'`, params);
      assert.equal(await revision(db, 'a1'), before + 1, column);
      assert.deepEqual(await queue(db), ['a1'], column);
    }
  });
});

test('updating a non-projection column neither bumps the revision nor enqueues', async () => {
  await withCaseDatabase(async db => {
    await insertRecord(db, 'a1');
    await clearQueue(db);
    const before = await revision(db, 'a1');
    await db.query(`UPDATE business_archive.security_audit_records
      SET first_synced_at=now()-interval '1 day', last_synced_at=now(), bailian_request_id='b1', data_id='d1', suggestion='pass' WHERE id='a1'`);
    // A no-op rewrite of a projection column keeps the same value and must not count as a change either.
    await db.query(`UPDATE business_archive.security_audit_records SET raw='{}'::jsonb, content=NULL WHERE id='a1'`);
    assert.equal(await revision(db, 'a1'), before);
    assert.deepEqual(await queue(db), []);
  });
});

test('deleting an audit record cascades to its dashboard index row', async () => {
  await withCaseDatabase(async db => {
    await insertRecord(db, 'a1');
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_index(
        record_id,revision,projector_version,request_time,visible,r4,source,manual,work,status_detected,
        match_model_id,match_model_version,match_policy_ref,match_policy_version,service_code,risk,technical,
        dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content)
      VALUES('a1',1,1,now(),true,false,'cloud',false,false,false,'','','','','svc',false,'ok',
        '{}','{}','{}','{}','{}'::jsonb,'{}'::jsonb,false,false,false,false,false)`);
    const count = async () => Number((await db.query<{n: string}>(
      `SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE record_id='a1'`)).rows[0].n);
    assert.equal(await count(), 1);
    await db.query(`DELETE FROM business_archive.security_audit_records WHERE id='a1'`);
    assert.equal(await count(), 0);
  });
});
