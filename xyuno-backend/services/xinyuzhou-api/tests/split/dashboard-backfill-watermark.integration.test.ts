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
async function prepare(db: Database, group = 3) {
  const rows = (await fc.sample(auditDataset({minLength: 30, maxLength: 30}), {numRuns: 1, seed: 20261226}))[0].rows;
  await insertAuditRecords(db, rows);
  await db.query(`WITH n AS (SELECT id,row_number() OVER (ORDER BY id) k FROM business_archive.security_audit_records)
    UPDATE business_archive.security_audit_records r SET request_time=timestamptz '2026-01-10 00:00:00.123+00'+((n.k-1)/$1)*interval '1 microsecond'
    FROM n WHERE n.id=r.id`, [group]);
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
test('from every cursor position the page is the next `limit` records in (request_time DESC, id) order, with page boundaries inside a group of equal request_time', async () => {
  await withCaseDatabase(async db => {
    // Groups of 7 records share one request_time, so a group is longer than the smallest page and the boundary falls after every offset of it
    // (limit 3 and 8 cut the groups at all offsets over the run, limit 7 lands exactly on the group ends).
    const order = await prepare(db, 7);
    const sizes = new Map<string, number>();
    for (const row of order) sizes.set(row.request_time, (sizes.get(row.request_time) ?? 0) + 1);
    assert.deepEqual([...sizes.values()], [2, 7, 7, 7, 7]);
    const store = new PgDashboardIndexStore(db);
    for (const limit of [3, 7, 8]) {
      // position -1: no cursor yet; position p: the cursor is the record order[p], the last record of the previous page.
      for (let position = -1; position < order.length; position++) {
        await clearQueue(db);
        const cursor = position < 0 ? {cursor_time: null, cursor_id: null, covered_from: null}
          : {cursor_time: order[position].request_time, cursor_id: order[position].id, covered_from: order[position].request_time};
        await setState(db, {projector_version: 0, backfill_target: PROJECTOR_VERSION, ...cursor});
        const expected = order.slice(position + 1, position + 1 + limit);
        const label = `limit ${limit}, cursor position ${position}`;
        const page = await store.backfillPage(limit);
        assert.deepEqual(await queueIds(db), expected.map(row => row.id).sort(), label);
        assert.deepEqual(page, {enqueued: expected.length, complete: expected.length < limit, scanned: expected.length}, label);
        const state = await readState(db);
        if (expected.length < limit) assert.equal(state.projector_version, PROJECTOR_VERSION, label);
        else {
          const last = expected[expected.length - 1];
          assert.deepEqual([state.cursor_time, state.cursor_id, state.covered_from], [last.request_time, last.id, last.request_time], label);
        }
      }
    }
  });
});
test('a page deep in a large table is read as index ranges that start at the cursor, not by filtering from the newest record', async () => {
  await withCaseDatabase(async db => {
    await db.transaction(async client => {
      await client.query('SET LOCAL session_replication_role=replica');
      await client.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
        SELECT 'r'||g,'d'||g,'chat_detection',timestamptz '2026-01-01'+g*interval '36 seconds','R1',NULL,'pass','x','{}','{}'::jsonb,'a','t' FROM generate_series(0,99999) g`);
    });
    await db.query('ANALYZE business_archive.security_audit_records');
    const middle = (await db.query<{id: string; request_time: string}>(
      'SELECT id,request_time::text FROM business_archive.security_audit_records ORDER BY request_time DESC,id OFFSET 50000 LIMIT 1')).rows[0];
    await setState(db, {backfill_target: PROJECTOR_VERSION, cursor_time: middle.request_time, cursor_id: middle.id, covered_from: middle.request_time});
    // Run the page statement once more under EXPLAIN, with the same text and parameters.
    const plans: any[] = [];
    const transaction = db.transaction.bind(db) as (fn: (client: any) => Promise<unknown>, options?: object) => Promise<unknown>;
    (db as any).transaction = (fn: (client: any) => Promise<unknown>, options?: object) => transaction(client => fn(new Proxy(client, {
      get(target, property) {
        if (property === 'query') {
          return async (text: unknown, params?: unknown[]) => {
            if (typeof text === 'string' && text.trimStart().startsWith('WITH page AS')) plans.push((await target.query('EXPLAIN (FORMAT JSON) ' + text, params)).rows[0]['QUERY PLAN'][0].Plan);
            return target.query(text, params);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    })), options);
    try {
      assert.deepEqual(await new PgDashboardIndexStore(db).backfill(5000), {enqueued: 5000, complete: false});
    } finally {
      (db as any).transaction = transaction;
    }
    assert.equal(plans.length, 1);
    const nodes: any[] = [];
    const walk = (node: any) => { nodes.push(node); for (const child of node.Plans ?? []) walk(child); };
    walk(plans[0]);
    const onRecords = nodes.filter(node => node['Relation Name'] === 'security_audit_records');
    // Both branches of the page are index scans of security_audit_records_time. A condition that is only a Filter of such a scan (not an
    // Index Cond) means the scan starts at the newest record and discards everything down to the cursor.
    assert.ok(onRecords.length >= 2);
    for (const node of onRecords) {
      assert.equal(node['Node Type'], 'Index Scan');
      assert.equal(node['Index Name'], 'security_audit_records_time');
      assert.equal(node.Filter, undefined);
      assert.match(node['Index Cond'], /request_time/);
    }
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
