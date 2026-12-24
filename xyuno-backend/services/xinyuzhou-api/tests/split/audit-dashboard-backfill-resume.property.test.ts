import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PgDashboardMaintenanceStore} from '../../src/data/security-audit/dashboard-maintenance-store.js';
import {PgDashboardRollupStore} from '../../src/data/security-audit/dashboard-rollup-store.js';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import {DashboardOfflineBackfill, OfflineBackfillInterrupted} from '../../src/business/security-audit/dashboard-offline-backfill.js';
import {DashboardProjector} from '../../src/business/security-audit/dashboard-projector.js';
import {DashboardRollup} from '../../src/business/security-audit/dashboard-rollup.js';
import {auditDataset, type AuditDataset} from './generators/audit-records.js';
import {applyMix, densify, loadWithProjectionStates, projectionMix} from './helpers/dashboard-projection.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';
/**
 * The state of a database that has records from before the projection existed: some with current index rows, some with stale or missing ones,
 * nothing queued, nothing backfilled, no hour of the pre-aggregation built.
 */
async function loadBeforeBackfill(db: Database, dataset: AuditDataset) {
  await db.query('TRUNCATE business_archive.security_audit_dashboard_rollup_hours,business_archive.security_audit_dashboard_rollup_dirty,business_archive.security_audit_dashboard_user_days RESTART IDENTITY CASCADE');
  await loadWithProjectionStates(db, dataset);
  await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
  await db.query(`UPDATE business_archive.security_audit_dashboard_state
    SET projector_version=0,backfill_target=0,backfill_cursor_time=NULL,backfill_cursor_id=NULL,covered_from=NULL WHERE singleton`);
}
const cellKey = 'r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version';
/** Every row the projection and the pre-aggregation hold, in key order, without the build timestamps. */
async function snapshot(db: Database) {
  const rows = async (sql: string) => (await db.query(sql)).rows;
  return {
    index: await rows('SELECT * FROM business_archive.security_audit_dashboard_index ORDER BY record_id'),
    state: await rows('SELECT * FROM business_archive.security_audit_dashboard_state'),
    queue: await rows('SELECT record_id FROM business_archive.security_audit_dashboard_queue ORDER BY record_id'),
    hours: await rows('SELECT hour,rollup_version,projector_version FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour'),
    rollup: await rows(`SELECT * FROM business_archive.security_audit_dashboard_rollup ORDER BY hour,level,tenant_id NULLS FIRST,${cellKey},segment`),
    users: await rows(`SELECT * FROM business_archive.security_audit_dashboard_rollup_users ORDER BY hour,tenant_id,account_id,${cellKey}`),
    days: await rows(`SELECT * FROM business_archive.security_audit_dashboard_user_days ORDER BY day,tenant_id,account_id,${cellKey}`),
    dirty: (await rows('SELECT DISTINCT hour FROM business_archive.security_audit_dashboard_rollup_dirty ORDER BY hour')),
  };
}
const complete = async (db: Database) => (await db.query<{projector_version: number}>(
  'SELECT projector_version FROM business_archive.security_audit_dashboard_state')).rows[0].projector_version === PROJECTOR_VERSION;
/** The online projector as business-admin runs it: one trigger after the other (2,000 records at most), then the Rollup_Builder until nothing is left. */
async function runOnline(db: Database) {
  const projector = new DashboardProjector(new PgDashboardIndexStore(db));
  const maintenance = new PgDashboardMaintenanceStore(db);
  for (let trigger = 0; ; trigger++) {
    assert.ok(trigger < 200, 'the online projector does not finish');
    const run = await projector.tick();
    if (run.claimed === 0 && await maintenance.queueEmpty() && await complete(db)) break;
  }
  await buildAll(db);
}
async function buildAll(db: Database) {
  const rollup = new DashboardRollup(new PgDashboardRollupStore(db));
  while (await rollup.buildNext());
}
/**
 * One offline process: stops (at a transaction boundary) once it has made `stopAfter` store calls; without a limit it runs to the end.
 * Returns the records its backfill pages scanned and whether it was stopped.
 */
async function offlineProcess(db: Database, sizes: {chunk: number; batchSize: number}, stopAfter?: number) {
  const index = new PgDashboardIndexStore(db);
  const maintenance = new PgDashboardMaintenanceStore(db);
  const rollup = new DashboardRollup(new PgDashboardRollupStore(db));
  let calls = 0;
  const counted = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A) => { const result = await call(...args); calls++; return result; };
  const job = new DashboardOfflineBackfill(
    {backfillPage: counted(limit => index.backfillPage(limit)), projectBatch: counted(limit => index.projectBatch(limit))},
    {status: () => maintenance.status(), queueEmpty: counted(() => maintenance.queueEmpty())},
    {buildNext: counted(() => rollup.buildNext())},
    {log: () => undefined, stopped: () => stopAfter !== undefined && calls >= stopAfter, ...sizes});
  try {
    return {scanned: (await job.run()).scanned, stopped: false};
  } catch (error) {
    if (error instanceof OfflineBackfillInterrupted) return {scanned: error.totals.scanned, stopped: true};
    throw error;
  }
}
// Feature: capacity-remediation, Property 17: 离线回填可断点续跑，结果与在线投影相同
test('Property 17: an offline backfill that is stopped and rerun, alone or next to the online projector, ends in the state the online projector alone reaches', {timeout: 600_000}, async t => {
  await withCaseDatabase(async db => {
    const seen = {runs: 0, stopped: 0, parallel: 0, hours: 0, indexRows: 0, rollupRows: 0};
    const arbitrary = fc.tuple(
      auditDataset({minLength: 10, maxLength: 40}).map(densify), projectionMix, fc.nat(),
      fc.integer({min: 2, max: 15}), fc.integer({min: 1, max: 12}),
      // The process is stopped after this many store calls; every process gets the next number, the last one runs to the end.
      fc.array(fc.integer({min: 1, max: 14}), {maxLength: 4}),
      fc.boolean(), fc.integer({min: 1, max: 4}),
    );
    await fc.assert(fc.asyncProperty(arbitrary, async ([generated, mix, salt, chunk, batchSize, stops, parallel, triggers]) => {
      const dataset = applyMix(generated, mix, salt);
      const where = JSON.stringify({chunk, batchSize, stops, parallel, triggers});
      await loadBeforeBackfill(db, dataset);
      await runOnline(db);
      const expected = await snapshot(db);
      assert.equal(expected.queue.length, 0, 'reference: queue is empty ' + where);
      assert.equal(expected.state[0].projector_version, PROJECTOR_VERSION, 'reference: completed ' + where);

      await loadBeforeBackfill(db, dataset);
      const sizes = {chunk, batchSize};
      if (parallel) {
        // The online projector triggers while the offline process runs; both claim queue items and read the same state.
        const projector = new DashboardProjector(new PgDashboardIndexStore(db));
        const online = (async () => { for (let trigger = 0; trigger < triggers; trigger++) await projector.tick(); })();
        const offline = offlineProcess(db, sizes);
        await Promise.all([online, offline]);
        await buildAll(db);
        seen.parallel++;
      } else {
        // Each process is stopped after its own number of store calls; the last one is not stopped. A rerun continues after the committed
        // cursor, so every record is read by exactly one backfill page, however often the processes were stopped.
        let scanned = 0, finished = false;
        for (const stopAfter of stops) {
          const outcome = await offlineProcess(db, sizes, stopAfter);
          scanned += outcome.scanned;
          if (outcome.stopped) seen.stopped++;
          else { finished = true; break; }
        }
        if (!finished) scanned += (await offlineProcess(db, sizes)).scanned;
        assert.equal(scanned, dataset.rows.length, 'every record is scanned once ' + where);
      }
      assert.ok(await complete(db), 'completed ' + where);
      const actual = await snapshot(db);
      assert.deepStrictEqual(actual.queue, [], 'queue is empty ' + where);
      assert.deepStrictEqual(actual.dirty, [], 'no hour is left in the change log ' + where);
      assert.deepStrictEqual(actual, expected, 'the same rows as the online projector ' + where);
      seen.runs++;
      seen.hours += actual.hours.length;
      seen.indexRows += actual.index.length;
      seen.rollupRows += actual.rollup.length;
    }), propertyRuns);
    t.diagnostic(JSON.stringify(seen));
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass: processes were stopped and resumed, both sequential and parallel runs happened, and hours were built.
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
  });
});
