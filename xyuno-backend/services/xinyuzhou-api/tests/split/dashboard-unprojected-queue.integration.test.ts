import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import type {AuditDashboardRecordFilter, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDataset, insertAuditRecords, type AuditDataset} from './generators/audit-records.js';
import {applyMix, dashboardPeriod, densify, loadWithProjectionStates, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {withCaseDatabase} from './helpers/property.js';

// capacity-remediation 4.7: the unprojected set U is read from the pending queue, so its cost follows the queue length.
// These tests cover the state check, the merge with queued records and the queue invariant U relies on.
const scope: AuditScope = {superadmin: true, include_risk_profile: true};
const filter: AuditDashboardRecordFilter = {dimension: 'all', scenario: 'all', metric: 'total', page: 1, page_size: 20};
const sample = async (seed: number, length = 120): Promise<AuditDataset> =>
  densify((await fc.sample(auditDataset({minLength: length, maxLength: length}), {numRuns: 1, seed}))[0]);
const currentIndex = `i.revision=r.dashboard_revision AND i.projector_version=${PROJECTOR_VERSION}`;
/** Records that have no current index row and are not queued: the queue invariant says there are none while the state is current. */
const unqueuedGap = async (db: Database) => (await db.query<{id: string}>(
  `SELECT r.id FROM business_archive.security_audit_records r
   LEFT JOIN business_archive.security_audit_dashboard_index i ON i.record_id=r.id AND ${currentIndex}
   WHERE i.record_id IS NULL AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue q WHERE q.record_id=r.id)
   ORDER BY r.id`)).rows.map(row => row.id);
const queuedInScope = async (db: Database) => Number((await db.query<{n: string}>(
  `SELECT count(*) n FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
   WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
    AND COALESCE(r.raw->>'excluded_test_data','false')<>'true' AND r.request_time>=$1::timestamptz AND r.request_time<$2::timestamptz`,
  [dashboardPeriod.start_at, dashboardPeriod.end_at])).rows[0].n);
const queueIds = async (db: Database) => (await db.query<{record_id: string}>(
  'SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id')).rows.map(row => row.record_id);
const setState = (db: Database, version: number) => db.query(
  'UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_cursor=NULL WHERE singleton', [version]);

async function assertRecordsAndSummaryMatchLegacy(store: PgAuditStore, label: string) {
  const {unprojected_count: recordsCount, ...records} = await store.dashboardRecords(scope, dashboardPeriod, filter);
  assert.deepStrictEqual(records, await store.legacyDashboardRecords(scope, dashboardPeriod, filter), label + ' records');
  const {unprojected_count: summaryCount, ...summary} = await store.dashboard(scope, dashboardPeriod);
  assert.equal(JSON.stringify(summary), JSON.stringify(await store.legacyDashboard(scope, dashboardPeriod)), label + ' summary');
  return {recordsCount, summaryCount};
}

for (const version of [0, PROJECTOR_VERSION + 1]) {
  test(`state projector_version ${version} sends records, summary and export to the legacy path and logs reason projector_version`, async () => {
    await withCaseDatabase(async db => {
      await loadWithProjectionStates(db, applyMix(await sample(20261224), [3, 1, 1, 1], 7));
      await setState(db, version);
      const queued = await queuedInScope(db);
      assert.ok(queued > 0);
      const store = new PgAuditStore(db);
      const warn = mock.method(console, 'warn', () => undefined);
      try {
        const {recordsCount, summaryCount} = await assertRecordsAndSummaryMatchLegacy(store, `state ${version}`);
        const exported = await store.dashboardRecords(scope, dashboardPeriod, filter, 100000);
        assert.deepStrictEqual({...exported, unprojected_count: undefined}, {...(await store.legacyDashboardRecords(scope, dashboardPeriod, filter, 100000)), unprojected_count: undefined});
        // The count is the queued in-scope records: a lower bound while the backfill has not queued everything yet.
        assert.equal(recordsCount, queued);
        assert.equal(summaryCount, queued);
        const logs = warn.mock.calls.map(call => JSON.parse(call.arguments[0] as string));
        assert.deepStrictEqual(logs, Array(3).fill({event: 'dashboard_index_fallback', reason: 'projector_version', unprojected: queued}));
      } finally {
        warn.mock.restore();
      }
    });
  });
}

test('a current state with an empty queue matches legacy and counts no unprojected record', async () => {
  await withCaseDatabase(async db => {
    await loadWithProjectionStates(db, applyMix(await sample(20261225), [1, 0, 0, 0], 3));
    assert.deepStrictEqual(await queueIds(db), []);
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      const counts = await assertRecordsAndSummaryMatchLegacy(new PgAuditStore(db), 'projected');
      assert.deepStrictEqual(counts, {recordsCount: 0, summaryCount: 0});
      assert.equal(warn.mock.calls.length, 0);
    } finally {
      warn.mock.restore();
    }
  });
});

test('records inserted after the projection are merged from the queue and projected later without changing the result', async () => {
  await withCaseDatabase(async db => {
    const [first, second] = [await sample(20261226, 100), await sample(20261227, 60)];
    await loadWithProjectionStates(db, applyMix(first, [1, 0, 0, 0], 3));
    // Fresh ids so the second dataset is added, not overwritten; the insert trigger queues them.
    await insertAuditRecords(db, second.rows.map(row => ({...row, id: 'late-' + row.id})));
    const queued = await queuedInScope(db);
    assert.ok(queued > 0);
    assert.equal((await queueIds(db)).length, 60);
    const store = new PgAuditStore(db);
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      const before = await assertRecordsAndSummaryMatchLegacy(store, 'queued');
      assert.deepStrictEqual(before, {recordsCount: queued, summaryCount: queued});
      assert.equal(warn.mock.calls.length, 0);
      await projectAll(db);
      assert.deepStrictEqual(await assertRecordsAndSummaryMatchLegacy(store, 'drained'), {recordsCount: 0, summaryCount: 0});
    } finally {
      warn.mock.restore();
    }
  });
});

test('a record that is both queued and has a current index row is counted once', async () => {
  await withCaseDatabase(async db => {
    await loadWithProjectionStates(db, applyMix(await sample(20261228), [1, 0, 0, 0], 3));
    const ids = (await db.query<{id: string}>(
      `SELECT r.id FROM business_archive.security_audit_records r JOIN business_archive.security_audit_dashboard_index i ON i.record_id=r.id
       WHERE i.visible ORDER BY r.id LIMIT 6`)).rows.map(row => row.id);
    assert.equal(ids.length, 6);
    await db.query('INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT unnest($1::text[])', [ids]);
    const store = new PgAuditStore(db);
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      const queued = await queuedInScope(db);
      assert.ok(queued > 0);
      assert.deepStrictEqual(await assertRecordsAndSummaryMatchLegacy(store, 'transient'), {recordsCount: queued, summaryCount: queued});
    } finally {
      warn.mock.restore();
    }
  });
});

test('queue invariant: every record without a current index row stays queued across insert, partial batch, update, delete and a locked record', async () => {
  await withCaseDatabase(async db => {
    await markProjectorCurrent(db);
    const store = new PgDashboardIndexStore(db);
    const dataset = await sample(20261229, 80);
    await insertAuditRecords(db, dataset.rows);
    assert.deepStrictEqual(await unqueuedGap(db), []);
    assert.equal((await store.projectBatch(25)).claimed, 25);
    assert.deepStrictEqual(await unqueuedGap(db), []);
    await projectAll(db);
    assert.deepStrictEqual(await queueIds(db), []);
    assert.deepStrictEqual(await unqueuedGap(db), []);
    const [changed, removed, held] = dataset.rows.slice(0, 3).map(row => row.id);
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R3' WHERE id=$1`, [changed]);
    assert.deepStrictEqual(await queueIds(db), [changed]);
    assert.deepStrictEqual(await unqueuedGap(db), []);
    // A queue item whose record was deleted is dropped without an index row.
    await db.query('INSERT INTO business_archive.security_audit_dashboard_queue(record_id) VALUES($1)', [removed]);
    await db.query('DELETE FROM business_archive.security_audit_records WHERE id=$1', [removed]);
    // A queued record that another open transaction is updating is skipped by the batch and stays queued for its next revision.
    await db.query('INSERT INTO business_archive.security_audit_dashboard_queue(record_id) VALUES($1)', [held]);
    const gate = await db.pool.connect();
    try {
      await gate.query('BEGIN');
      await gate.query(`UPDATE business_archive.security_audit_records SET risk_level='R2' WHERE id=$1`, [held]);
      const batch = await store.projectBatch(10);
      assert.equal(batch.claimed, 3);
      assert.equal(batch.written, 1);
      await gate.query('COMMIT');
    } finally {
      gate.release();
    }
    assert.deepStrictEqual(await unqueuedGap(db), []);
    assert.deepStrictEqual(await queueIds(db), [held]);
    await projectAll(db);
    assert.deepStrictEqual(await queueIds(db), []);
    assert.deepStrictEqual(await unqueuedGap(db), []);
  });
});

test('queue invariant: a finished backfill leaves every missing or older-version record queued', async () => {
  await withCaseDatabase(async db => {
    await markProjectorCurrent(db);
    const store = new PgDashboardIndexStore(db);
    await insertAuditRecords(db, (await sample(20261230, 90)).rows);
    await projectAll(db);
    // An older code version left stale rows and some rows were never indexed.
    await db.query(`UPDATE business_archive.security_audit_dashboard_index SET projector_version=${PROJECTOR_VERSION - 1} WHERE record_id<'audit-3'`);
    await db.query(`DELETE FROM business_archive.security_audit_dashboard_index WHERE record_id>='audit-7'`);
    await setState(db, PROJECTOR_VERSION - 1);
    // The projector runs backfill and projectBatch alternately (the backfill pauses while the queue holds a full page).
    for (let step = 0; ; step++) {
      assert.ok(step < 50, 'backfill does not finish');
      if ((await store.backfill(25)).complete) break;
      await store.projectBatch(10);
    }
    const state = (await db.query<{projector_version: number}>('SELECT projector_version FROM business_archive.security_audit_dashboard_state')).rows[0];
    assert.equal(state.projector_version, PROJECTOR_VERSION);
    assert.deepStrictEqual(await unqueuedGap(db), []);
    // The queue then drains completely and no gap remains.
    await projectAll(db);
    assert.deepStrictEqual(await unqueuedGap(db), []);
    assert.deepStrictEqual(await queueIds(db), []);
  });
});
