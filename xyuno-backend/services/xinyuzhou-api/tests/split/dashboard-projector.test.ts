import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {DashboardProjector} from '../../src/business/security-audit/dashboard-projector.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION, projectAuditRecord, type DashboardIndexSource} from '../../src/data/security-audit/dashboard-index.js';
import {auditDataset, insertAuditRecords} from './generators/audit-records.js';
import {withCaseDatabase} from './helpers/property.js';
// Task 7.4 minimal proof; the full projector integration tests are task 7.6.
const sourceColumns = `id,detection_request_id,service_code,bailian_request_id,data_id,provider_account_id,request_time::text,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,card_id,conversation_id,link_evidence,dashboard_revision::text,reconciled_to`;
const indexColumns = `record_id,revision::text,projector_version,request_time::text,tenant_id,account_id,visible,r4,risk_level,source,manual,work,status_detected,stage,modality,model_id,model_version,policy_ref,policy_version,match_model_id,match_model_version,match_policy_ref,match_policy_version,service_code,risk,technical,dims_present,dims_risk,labels,categories,dim_labels,dim_categories,invalid_scan_result,linked,card_context,conversation,with_content`;
const sample = async () => (await fc.sample(auditDataset({minLength: 30, maxLength: 30}), {numRuns: 1, seed: 20261222}))[0].rows;
const queueIds = async (db: Database) => (await db.query<{record_id: string}>(
  'SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id')).rows.map(row => row.record_id);
const state = async (db: Database) => (await db.query<{projector_version: number; backfill_cursor: string | null}>(
  'SELECT projector_version,backfill_cursor FROM business_archive.security_audit_dashboard_state')).rows[0];
const indexRows = async (db: Database) => (await db.query(`SELECT ${indexColumns} FROM business_archive.security_audit_dashboard_index ORDER BY record_id`)).rows;
const sources = async (db: Database) => (await db.query<DashboardIndexSource>(
  `SELECT ${sourceColumns} FROM business_archive.security_audit_records ORDER BY id`)).rows;
// pg returns timestamps as Date and text[] as arrays; compare through the same SQL text form the store writes.
const expected = async (db: Database) => (await db.query(
  `SELECT ${indexColumns} FROM jsonb_populate_recordset(NULL::business_archive.security_audit_dashboard_index,$1::jsonb) ORDER BY record_id`,
  [JSON.stringify((await sources(db)).map(projectAuditRecord))])).rows;
const setVersion = (db: Database, version: number) => db.query(
  'UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_cursor=NULL', [version]);
const projectorFor = (db: Database) => new DashboardProjector(new PgDashboardIndexStore(db));
test('one tick projects inserted records and empties the queue', async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, await sample());
    assert.equal((await queueIds(db)).length, 30);
    const run = await projectorFor(db).tick();
    assert.deepEqual(run, {batches: 1, claimed: 30, written: 30});
    assert.deepEqual(await queueIds(db), []);
    const rows = await indexRows(db);
    assert.equal(rows.length, 30);
    assert.deepEqual(rows, await expected(db));
    assert.ok(rows.every(row => row.projector_version === PROJECTOR_VERSION));
    // Backfill had nothing to enqueue and left the state current.
    assert.deepEqual(await state(db), {projector_version: PROJECTOR_VERSION, backfill_cursor: null});
  });
});
test('version 0 database is backfilled on the first tick and the state becomes current', async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, await sample());
    // Records that existed before the queue trigger were never queued.
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
    assert.equal((await state(db)).projector_version, 0);
    const projector = projectorFor(db);
    const run = await projector.tick();
    assert.equal(run.written, 30);
    assert.deepEqual(await state(db), {projector_version: PROJECTOR_VERSION, backfill_cursor: null});
    assert.deepEqual(await queueIds(db), []);
    assert.deepEqual(await indexRows(db), await expected(db));
    // A second tick with a current version has no work.
    assert.deepEqual(await projector.tick(), {batches: 1, claimed: 0, written: 0});
  });
});
test('backfill pages by request time and re-queues rows with an older projector version', async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, await sample());
    const store = new PgDashboardIndexStore(db);
    await store.projectBatch(1000);
    // The 12 newest rows (the backfill scans newest first) carry an older projection: the first page of 10 queues 10, the second 2.
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET projector_version=0 WHERE record_id IN (
      SELECT id FROM business_archive.security_audit_records ORDER BY request_time DESC,id LIMIT 12)`);
    await setVersion(db, 0);
    const first = await store.backfill(10);
    assert.equal(first.complete, false);
    assert.equal(first.enqueued, 10);
    assert.notEqual((await db.query('SELECT backfill_cursor_time FROM business_archive.security_audit_dashboard_state')).rows[0].backfill_cursor_time, null);
    // The queue already holds `limit` items: the next step waits for it to drain.
    assert.deepEqual(await store.backfill(10), {enqueued: 0, complete: false});
    let steps = 0;
    for (;;) {
      await store.projectBatch(1000);
      if ((await store.backfill(10)).complete) break;
      if (++steps > 20) throw new Error('backfill does not finish');
    }
    assert.deepEqual(await state(db), {projector_version: PROJECTOR_VERSION, backfill_cursor: null});
    await store.projectBatch(1000);
    assert.deepEqual(await queueIds(db), []);
    const rows = await indexRows(db);
    assert.ok(rows.every(row => row.projector_version === PROJECTOR_VERSION));
    assert.deepEqual(rows, await expected(db));
  });
});
test('a record updated by an open transaction stays queued; the new revision is projected after it commits', async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, (await sample()).slice(0, 3));
    const writer = await db.pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(`UPDATE business_archive.security_audit_records SET risk_level='R3' WHERE id='audit-0'`);
      const projector = projectorFor(db);
      const run = await projector.tick();
      assert.equal(run.written, 2);
      assert.deepEqual(await queueIds(db), ['audit-0']);
      await writer.query('COMMIT');
    } finally {
      writer.release();
    }
    await projectorFor(db).tick();
    assert.deepEqual(await queueIds(db), []);
    assert.deepEqual(await indexRows(db), await expected(db));
  });
});
test('queued records that were deleted are dequeued without an index row', async () => {
  await withCaseDatabase(async db => {
    await insertAuditRecords(db, (await sample()).slice(0, 3));
    await db.query(`DELETE FROM business_archive.security_audit_records WHERE id='audit-1'`);
    await db.query(`INSERT INTO business_archive.security_audit_dashboard_queue(record_id) VALUES('gone')`);
    const run = await projectorFor(db).tick();
    assert.equal(run.written, 2);
    assert.deepEqual(await queueIds(db), []);
  });
});
