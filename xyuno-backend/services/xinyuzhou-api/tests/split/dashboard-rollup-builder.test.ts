import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgDashboardRollupStore} from '../../src/data/security-audit/dashboard-rollup-store.js';
import {DashboardRollup} from '../../src/business/security-audit/dashboard-rollup.js';
import {ROLLUP_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import {auditDataset, insertAuditRecords, type AuditDataset} from './generators/audit-records.js';
import {densify, enqueueRecords, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// Rollup_Builder (design C21): which hour is rebuilt, what it writes, what it leaves for later.
const tables = ['security_audit_records', 'moderation_metric_facts', 'moderation_metric_hourly', 'security_audit_dashboard_index', 'security_audit_dashboard_queue',
  'security_audit_dashboard_projection', 'security_audit_dashboard_rollup_hours', 'security_audit_dashboard_rollup_dirty', 'security_audit_dashboard_user_days'] as const;
/** A fixed dataset: the same rows on every run. */
export const fixedDataset = async (): Promise<AuditDataset> => densify((await fc.sample(auditDataset({minLength: 150, maxLength: 150}), {numRuns: 1, seed: 20261223}))[0]);
export async function loadProjected(db: Database, dataset: AuditDataset) {
  await truncate(db, tables);
  await insertAuditRecords(db, dataset.rows);
  await markProjectorCurrent(db);
  await projectAll(db);
}
const long = new Date('2027-06-01T00:00:00Z');
const hours = async (db: Database, table = 'security_audit_dashboard_rollup_hours') => (await db.query<{h: string}>(
  `SELECT to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS h FROM business_archive.${table} GROUP BY hour ORDER BY hour DESC`)).rows.map(row => row.h);
const dirtyHours = async (db: Database) => (await db.query<{h: string}>(
  `SELECT DISTINCT to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS h FROM business_archive.security_audit_dashboard_rollup_dirty ORDER BY h DESC`)).rows.map(row => row.h);
test('buildNext rebuilds the newest dirty hour first, writes marker, rows and users, and clears the change log it read', async () => {
  await withCaseDatabase(async db => {
    const dataset = await fixedDataset();
    await loadProjected(db, dataset);
    const dirty = await dirtyHours(db);
    assert.ok(dirty.length > 20, 'the dataset spans many hours');
    const store = new PgDashboardRollupStore(db);
    const built: string[] = [];
    for (let guard = 0; guard < 1000; guard++) {
      const result = await store.buildNext(long);
      if (result.outcome === 'none') break;
      assert.equal(result.outcome, 'built');
      built.push(result.hour);
    }
    assert.deepEqual(built, dirty, 'newest first, each dirty hour once');
    assert.deepEqual(await hours(db), dirty);
    assert.deepEqual(await dirtyHours(db), []);
    assert.deepEqual((await store.buildNext(long)).outcome, 'none');
    const marker = (await db.query<{rollup_version: number; projector_version: number}>('SELECT DISTINCT rollup_version,projector_version FROM business_archive.security_audit_dashboard_rollup_hours')).rows;
    assert.equal(marker.length, 1);
    assert.equal(marker[0].rollup_version, ROLLUP_VERSION);
    // Independent check: over all tenants, the "all" selection counts every visible indexed record exactly once (request stages, work detections and card reviews).
    const visible = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE visible')).rows[0].n);
    const counted = Number((await db.query<{n: string}>(
      `SELECT coalesce(sum((stats->'all'->>'n')::bigint),0) n FROM business_archive.security_audit_dashboard_rollup WHERE level='all'`)).rows[0].n);
    assert.ok(visible > 20);
    assert.equal(counted, visible);
    // The two levels hold the same rows: per tenant (non-null tenants), and over all of them.
    const perTenant = Number((await db.query<{n: string}>(
      `SELECT coalesce(sum((stats->'all'->>'n')::bigint),0) n FROM business_archive.security_audit_dashboard_rollup WHERE level='tenant'`)).rows[0].n);
    const withoutTenant = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE visible AND tenant_id IS NULL')).rows[0].n);
    assert.equal(perTenant, visible - withoutTenant);
    const users = Number((await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_users')).rows[0].n);
    assert.ok(users > 0);
  });
});
test('an hour ends two minutes before it is built, and hours with queued records wait while the others are built', async () => {
  await withCaseDatabase(async db => {
    await loadProjected(db, await fixedDataset());
    const store = new PgDashboardRollupStore(db);
    const dirty = await dirtyHours(db);
    const [newest, second] = dirty;
    const end = (hour: string) => Date.parse(hour) + 3600000;
    // One second short of two minutes after the end of the newest hour: it, and only it, is too young.
    const early = await store.buildNext(new Date(end(newest) + 119000));
    assert.deepEqual(early, {outcome: 'built', hour: second}, 'the newest hour is too young, the one before is built');
    const exact = await store.buildNext(new Date(end(newest) + 120000));
    assert.deepEqual(exact, {outcome: 'built', hour: newest});
    // A queued record of the next candidate's hour keeps that hour in the change log; the older hours are still built.
    const [third, fourth] = dirty.slice(2);
    const queued = (await db.query<{id: string}>(
      `SELECT id FROM business_archive.security_audit_records WHERE request_time>=$1::timestamptz AND request_time<$1::timestamptz+interval '1 hour' LIMIT 1`, [third])).rows[0].id;
    await enqueueRecords(db, [queued]);
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour: fourth});
    assert.ok((await dirtyHours(db)).includes(third));
    assert.ok(!(await hours(db)).includes(third));
    await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
    for (let guard = 0; guard < 1000 && (await store.buildNext(long)).outcome === 'built'; guard++);
    assert.ok((await hours(db)).includes(third));
    assert.deepEqual(await dirtyHours(db), []);
  });
});
test('an hour built with another rollup or projector version is rebuilt, and only the log rows read before the rebuild are deleted', async () => {
  await withCaseDatabase(async db => {
    await loadProjected(db, await fixedDataset());
    const store = new PgDashboardRollupStore(db);
    while ((await store.buildNext(long)).outcome === 'built');
    const [hour] = await hours(db);
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET rollup_version=0 WHERE hour=$1::timestamptz`, [hour]);
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour});
    assert.deepEqual(await store.buildNext(long), {outcome: 'none'});
    const before = (await db.query<{built_at: string}>('SELECT built_at::text FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz', [hour])).rows[0].built_at;
    // A mark made by a writer for this hour is rebuilt once and removed; a mark for another hour is left alone.
    await db.query('INSERT INTO business_archive.security_audit_dashboard_rollup_dirty(hour) VALUES($1::timestamptz),($1::timestamptz),($2::timestamptz)', [hour, '2020-01-01T00:00:00Z']);
    assert.deepEqual(await store.buildNext(long), {outcome: 'built', hour});
    assert.deepEqual(await dirtyHours(db), ['2020-01-01T00:00:00Z']);
    const after = (await db.query<{built_at: string}>('SELECT built_at::text FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz', [hour])).rows[0].built_at;
    assert.notEqual(after, before);
  });
});
test('while the projector backfill runs, only hours entirely later than covered_from are built', async () => {
  await withCaseDatabase(async db => {
    await loadProjected(db, await fixedDataset());
    const store = new PgDashboardRollupStore(db);
    const dirty = await dirtyHours(db);
    const covered = dirty[5];
    // Backfill of this version running: the covered range starts at the given hour. The hour itself may be partly scanned, so it is not built.
    await db.query(`UPDATE business_archive.security_audit_dashboard_state SET projector_version=0,backfill_target=1,covered_from=$1::timestamptz WHERE singleton`, [covered]);
    const built: string[] = [];
    for (let guard = 0; guard < 1000; guard++) {
      const result = await store.buildNext(long);
      if (result.outcome === 'none') break;
      built.push(result.hour);
    }
    assert.deepEqual(built, dirty.slice(0, 5));
    // No backfill for this version, or no covered_from yet: nothing is built.
    await db.query('UPDATE business_archive.security_audit_dashboard_state SET covered_from=NULL WHERE singleton');
    assert.deepEqual(await store.buildNext(long), {outcome: 'none'});
    await db.query('UPDATE business_archive.security_audit_dashboard_state SET backfill_target=0,covered_from=$1::timestamptz WHERE singleton', [covered]);
    assert.deepEqual(await store.buildNext(long), {outcome: 'none'});
  });
});
test('run builds at least one hour and starts no new hour after the time budget', async () => {
  await withCaseDatabase(async db => {
    await loadProjected(db, await fixedDataset());
    const store = new PgDashboardRollupStore(db);
    let clock = 0;
    // Every reading of the monotonic clock is 400 ms later than the one before.
    const rollup = new DashboardRollup(store, {now: () => long, elapsed: () => (clock += 400) - 400});
    assert.deepEqual(await rollup.run(1000), {built: 3}, 'readings 0, 400, 800 are within the budget, 1200 is not');
    clock = 0;
    assert.deepEqual(await rollup.run(0), {built: 1}, 'the first hour is built whatever the budget');
    clock = 0;
    const left = (await dirtyHours(db)).length;
    assert.ok(left > 10);
    const all = await rollup.run(Infinity);
    assert.equal(all.built, left);
    assert.deepEqual(await rollup.run(1000), {built: 0});
    assert.equal(await rollup.buildNext(), false);
  });
});
