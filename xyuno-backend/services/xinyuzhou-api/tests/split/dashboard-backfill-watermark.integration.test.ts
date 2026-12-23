import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import type {AuditPeriod} from '../../src/business/ports/security-audit.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {dashboardIndexServes} from '../../src/data/security-audit/dashboard-records.js';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import {auditDataset, insertAuditRecords} from './generators/audit-records.js';
import {withCaseDatabase} from './helpers/property.js';
// capacity-remediation 18.4: the time-ordered backfill, its cursor and covered_from, the reset on a version bump,
// the queue depth limit, the completion and the rollback guard.
const LIMIT = 4;
const stateSql = `SELECT projector_version,backfill_target,backfill_cursor_time::text cursor_time,backfill_cursor_id cursor_id,covered_from::text covered_from
  FROM business_archive.security_audit_dashboard_state`;
interface State {projector_version: number; backfill_target: number; cursor_time: string | null; cursor_id: string | null; covered_from: string | null}
const readState = async (db: Database) => (await db.query<State>(stateSql)).rows[0];
const queueIds = async (db: Database) => (await db.query<{record_id: string}>(
  'SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id')).rows.map(row => row.record_id);
const clearQueue = (db: Database) => db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
/** The backfill order: (request_time DESC, id ASC), the order of the index security_audit_records_time. */
const scanOrder = async (db: Database) => (await db.query<{id: string; request_time: string}>(
  'SELECT id,request_time::text FROM business_archive.security_audit_records ORDER BY request_time DESC,id')).rows;
const setState = (db: Database, values: Partial<State>) => {
  const entries = Object.entries(values);
  return db.query(
    `UPDATE business_archive.security_audit_dashboard_state SET ${entries.map(([column], index) => `${column === 'cursor_time' ? 'backfill_cursor_time' : column === 'cursor_id' ? 'backfill_cursor_id' : column}=$${index + 1}`).join(',')} WHERE singleton`,
    entries.map(([, value]) => value));
};
/**
 * 30 records that all lie within one millisecond, in groups of three with the same microsecond: ties on request_time cross the
 * page boundaries, and a cursor that loses microseconds would skip or repeat records. No record has an index row, the queue is empty
 * and the state is the one of a database that has never been backfilled.
 */
async function prepare(db: Database) {
  const rows = (await fc.sample(auditDataset({minLength: 30, maxLength: 30}), {numRuns: 1, seed: 20261226}))[0].rows;
  await insertAuditRecords(db, rows);
  await db.query(`WITH n AS (SELECT id,row_number() OVER (ORDER BY id) k FROM business_archive.security_audit_records)
    UPDATE business_archive.security_audit_records r SET request_time=timestamptz '2026-01-10 00:00:00.123+00'+((n.k-1)/3)*interval '1 microsecond'
    FROM n WHERE n.id=r.id`);
  await clearQueue(db);
  return scanOrder(db);
}
const period = (start: string): AuditPeriod => ({
  days: 1, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record', start_at: start, end_at: '2027-01-01T00:00:00.000Z',
});
const serves = (db: Database, start: string) => db.transaction(client => dashboardIndexServes(client, period(start)), {readOnlySnapshot: true});
test('the cursor and covered_from advance one page at a time over records that tie on request_time', async () => {
  await withCaseDatabase(async db => {
    const order = await prepare(db);
    assert.ok(new Set(order.map(row => row.request_time)).size < order.length, 'the data must contain ties');
    const store = new PgDashboardIndexStore(db);
    let scanned = 0;
    let covered: string | null = null;
    for (let page = 1; page <= 7; page++) {
      assert.deepEqual(await store.backfill(LIMIT), {enqueued: LIMIT, complete: false});
      scanned += LIMIT;
      // Exactly the records of this page were queued: the cursor continues after the tie group it stopped in.
      assert.deepEqual(await queueIds(db), order.slice(scanned - LIMIT, scanned).map(row => row.id).sort());
      const last = order[scanned - 1];
      const state = await readState(db);
      assert.deepEqual(state, {
        projector_version: 0, backfill_target: PROJECTOR_VERSION, cursor_time: last.request_time, cursor_id: last.id, covered_from: last.request_time,
      });
      // covered_from never moves forward in time; it stays on a tie group while the group is split by a page boundary.
      if (covered !== null) assert.ok(Date.parse(state.covered_from as string) <= Date.parse(covered));
      covered = state.covered_from;
      await clearQueue(db);
    }
    // 28 records are scanned, the last page holds the remaining two: fewer than a page completes the backfill.
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: 2, complete: true});
    assert.deepEqual(await queueIds(db), order.slice(28).map(row => row.id).sort());
    assert.deepEqual(await readState(db), {projector_version: PROJECTOR_VERSION, backfill_target: PROJECTOR_VERSION, cursor_time: null, cursor_id: null, covered_from: null});
    // Nothing depends on the watermark any more.
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: 0, complete: true});
    assert.equal(await serves(db, '2000-01-01T00:00:00.000Z'), true);
  });
});
test('records that already have a current index row are scanned but not queued', async () => {
  await withCaseDatabase(async db => {
    const order = await prepare(db);
    const store = new PgDashboardIndexStore(db);
    await db.query('INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT id FROM business_archive.security_audit_records');
    await store.projectBatch(1000);
    assert.deepEqual(await queueIds(db), []);
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: 0, complete: false});
    // The page was scanned all the same: the cursor and covered_from moved.
    assert.equal((await readState(db)).cursor_id, order[LIMIT - 1].id);
    assert.equal((await readState(db)).covered_from, order[LIMIT - 1].request_time);
  });
});
test('a queue that already holds a page keeps the backfill waiting without moving the state', async () => {
  await withCaseDatabase(async db => {
    await prepare(db);
    const store = new PgDashboardIndexStore(db);
    assert.equal((await store.backfill(LIMIT)).enqueued, LIMIT);
    const before = await readState(db);
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: 0, complete: false});
    assert.deepEqual(await readState(db), before);
    assert.equal((await queueIds(db)).length, LIMIT);
    // One item below the limit lets the next page in.
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue WHERE record_id=(SELECT min(record_id) FROM business_archive.security_audit_dashboard_queue)');
    assert.equal((await store.backfill(LIMIT)).enqueued, LIMIT);
    assert.notDeepEqual(await readState(db), before);
  });
});
test('a backfill target below PROJECTOR_VERSION is reset: the cursor and covered_from are cleared and the scan starts from the newest record', async () => {
  await withCaseDatabase(async db => {
    const order = await prepare(db);
    const store = new PgDashboardIndexStore(db);
    // A backfill of an earlier version stopped in the middle (its own completed version is still 0).
    const stale = order[17];
    await setState(db, {backfill_target: PROJECTOR_VERSION - 1, cursor_time: stale.request_time, cursor_id: stale.id, covered_from: stale.request_time});
    assert.equal(await serves(db, '2026-01-10T00:00:00.123000Z'), false);
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: LIMIT, complete: false});
    assert.deepEqual(await queueIds(db), order.slice(0, LIMIT).map(row => row.id).sort());
    const first = order[LIMIT - 1];
    assert.deepEqual(await readState(db), {
      projector_version: 0, backfill_target: PROJECTOR_VERSION, cursor_time: first.request_time, cursor_id: first.id, covered_from: first.request_time,
    });
  });
});
test('a state ahead of this code is left alone', async () => {
  await withCaseDatabase(async db => {
    const order = await prepare(db);
    const store = new PgDashboardIndexStore(db);
    // A newer version started a backfill and stopped: this code must neither continue nor reset it.
    const mid = order[10];
    await setState(db, {backfill_target: PROJECTOR_VERSION + 1, cursor_time: mid.request_time, cursor_id: mid.id, covered_from: mid.request_time});
    const before = await readState(db);
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: 0, complete: false});
    assert.deepEqual(await readState(db), before);
    assert.deepEqual(await queueIds(db), []);
    assert.equal(await serves(db, '2030-01-01T00:00:00.000Z'), false);
    // A newer version completed: nothing to backfill, and the reads stay on the legacy path.
    await setState(db, {projector_version: PROJECTOR_VERSION + 1});
    const completed = await readState(db);
    assert.deepEqual(await store.backfill(LIMIT), {enqueued: 0, complete: true});
    assert.deepEqual(await readState(db), completed);
    assert.equal(await serves(db, '2030-01-01T00:00:00.000Z'), false);
  });
});
test('dashboardIndexServes: a period serves only when it starts strictly after covered_from of the running backfill', async () => {
  await withCaseDatabase(async db => {
    const covered = '2026-03-01T00:00:00.000Z';
    // No backfill has started.
    assert.equal(await serves(db, '2030-01-01T00:00:00.000Z'), false);
    await setState(db, {backfill_target: PROJECTOR_VERSION});
    // Started, but no page has been published yet.
    assert.equal(await serves(db, '2030-01-01T00:00:00.000Z'), false);
    await setState(db, {covered_from: covered});
    assert.equal(await serves(db, '2026-02-28T23:59:59.999Z'), false);
    assert.equal(await serves(db, covered), false);
    assert.equal(await serves(db, '2026-03-01T00:00:00.001Z'), true);
    assert.equal(await serves(db, '2026-03-02T00:00:00.000Z'), true);
    // The watermark belongs to another version: ignored.
    await setState(db, {backfill_target: PROJECTOR_VERSION - 1});
    assert.equal(await serves(db, '2026-03-02T00:00:00.000Z'), false);
    // A completed version serves every period.
    await setState(db, {projector_version: PROJECTOR_VERSION, covered_from: null});
    assert.equal(await serves(db, '2000-01-01T00:00:00.000Z'), true);
  });
});
