import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {insertAuditRecords} from './generators/audit-records.js';
import {dashboardTables, markProjectorCurrent, projectAll} from './helpers/dashboard-projection.js';
import {buildHours, newCoverage, rollupTables, runScenario, sampleHourStates, scenario, scenarioRows, storedAndRecomputed, storedAndUnionOfHours, storedAndUnionOfUserHours, storedDayRows, usableDays, usableHours, type Coverage} from './helpers/dashboard-rollup-ops.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';
// Feature: capacity-remediation, Property 15: 预聚合不变量
// Validates: Requirements 17.1, 17.2, 17.5, 17.6, 17.8
// After any operation sequence (inserts, updates, retention cleanup, projection batches, builder runs, version expiry), every hour that
// is built with the current versions, has no change-log row and holds no queued record has exactly the rollup rows and user rows
// that deleting its pre-aggregation and recomputing it right away produces. A Beijing day whose 24 hours are all like that has exactly the
// day rows (security_audit_dashboard_user_days) that recomputing its 24 hours produces: the table the unique users of whole days are read from.
const seen = {checks: 0, checkedHours: 0, nonEmptyHours: 0, withUsers: 0, tenantRows: 0, checkedDays: 0, daysWithUsers: 0, userAuditDays: 0, userAuditDaysWithLabels: 0};
async function checkInvariant(db: Database, where: string) {
  for (const hour of await usableHours(db)) {
    const {stored, recomputed} = await storedAndRecomputed(db, hour);
    assert.deepStrictEqual(stored, recomputed, `${where}: hour ${hour}`);
    seen.checkedHours++;
    if (stored.rollup.length) seen.nonEmptyHours++;
    if (stored.users.length) seen.withUsers++;
    if (stored.rollup.some(row => row.includes('"level":"tenant"'))) seen.tenantRows++;
  }
  for (const day of await usableDays(db)) {
    const {stored, union} = await storedAndUnionOfHours(db, day);
    assert.deepStrictEqual(stored, union, `${where}: day ${day}`);
    seen.checkedDays++;
    if (stored.length) seen.daysWithUsers++;
    // The user audit's day tables, rewritten by the same transactions, against the union of the hour rows.
    const user = await storedAndUnionOfUserHours(db, day);
    assert.deepStrictEqual(user.stored, user.union, `${where}: user audit day ${day}`);
    if (user.stored.users.length) seen.userAuditDays++;
    if (user.stored.labels.length) seen.userAuditDaysWithLabels++;
  }
  seen.checks++;
}
test('a built hour without change log and queued records equals its recomputation', {timeout: 3_000_000}, async () => {
  await withCaseDatabase(async db => {
    const coverage = newCoverage();
    await fc.assert(fc.asyncProperty(scenario, async s => {
      const checkpoint = s.checkAt % (s.ops.length + 1) - 1;
      await runScenario(db, s, coverage, async index => {
        if (index === checkpoint) await checkInvariant(db, `after operation ${index} of ${JSON.stringify(s.ops)}`);
      });
      await checkInvariant(db, `at the end of ${JSON.stringify(s.ops)}`);
      await sampleHourStates(db, coverage);
    }), propertyRuns);
    assertCoverage(coverage);
  });
});
function assertCoverage(coverage: Coverage) {
  const report = JSON.stringify({coverage, seen});
  assert.ok(coverage.inserted > 0 && coverage.updated > 0 && coverage.deleted > 0 && coverage.projected > 0 && coverage.built > 0 && coverage.expired > 0, 'operations not exercised: ' + report);
  const {builtClean, builtDirty, unbuilt, outdated, queued} = coverage.hours;
  assert.ok(builtClean > 0 && builtDirty > 0 && unbuilt > 0 && outdated > 0 && queued > 0, 'hour states not all reached: ' + report);
  assert.ok(seen.checkedHours > 100 && seen.nonEmptyHours > 50 && seen.withUsers > 20 && seen.tenantRows > 20, 'invariant checked on too few hours: ' + report);
  assert.ok(coverage.days.usable > 20 && coverage.days.unusable > 5 && coverage.days.partial > 5, 'day states not all reached: ' + report);
  assert.ok(seen.checkedDays > 20 && seen.daysWithUsers > 10, 'invariant checked on too few days: ' + report);
  assert.ok(seen.userAuditDays > 10 && seen.userAuditDaysWithLabels > 2, 'user audit days checked on too little data: ' + report);
}
test('the invariant check notices a pre-aggregation that went stale without a change-log row', async () => {
  await withCaseDatabase(async db => {
    const [sample] = await fc.sample(scenario, {numRuns: 1, seed: 20261224});
    const rows = scenarioRows({...sample, fillDay: -1, startDay: 0, days: 30}).map(row => ({...row, reconciled_to: null, risk_level: 'R1', tenant_id: 'tenant-a', account_id: 'acct-1',
      raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected', modality: 'text'}}));
    await truncate(db, [...dashboardTables, ...rollupTables]);
    await insertAuditRecords(db, rows);
    await markProjectorCurrent(db);
    await projectAll(db);
    await buildHours(db, Infinity);
    const hours = await usableHours(db);
    assert.ok(hours.length > 3);
    for (const hour of hours) {
      const {stored, recomputed} = await storedAndRecomputed(db, hour);
      assert.deepStrictEqual(stored, recomputed);
    }
    // Without the triggers a re-projection after an update leaves the built hour unmarked: the check must see the difference.
    await db.query('ALTER TABLE business_archive.security_audit_dashboard_index DISABLE TRIGGER USER');
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R3' WHERE id=$1`, [rows[0].id]);
    await projectAll(db);
    const stale = await usableHours(db);
    assert.ok(stale.length > 0);
    let differing = 0;
    for (const hour of stale) {
      const {stored, recomputed} = await storedAndRecomputed(db, hour);
      if (JSON.stringify(stored) !== JSON.stringify(recomputed)) differing++;
    }
    assert.equal(differing, 1, 'exactly the hour of the updated record differs');
    await db.query('ALTER TABLE business_archive.security_audit_dashboard_index ENABLE TRIGGER USER');
  });
});
test('the day check notices day rows that went stale without a change-log row', async () => {
  await withCaseDatabase(async db => {
    const [sample] = await fc.sample(scenario, {numRuns: 1, seed: 20261224});
    const rows = scenarioRows({...sample, fillDay: 0, startDay: 0, days: 3}).filter(row => row.id.startsWith('fill-'));
    await truncate(db, [...dashboardTables, ...rollupTables]);
    await insertAuditRecords(db, rows);
    await markProjectorCurrent(db);
    await projectAll(db);
    await buildHours(db, Infinity);
    const [day, ...others] = await usableDays(db);
    assert.ok(day && !others.length, 'the fill day is the one usable day');
    const clean = await storedAndUnionOfHours(db, day);
    assert.ok(clean.stored.length > 5);
    assert.deepStrictEqual(clean.stored, clean.union);
    // The day rows lose a user while every hour stays clean: the check must differ. A changed bit differs too.
    await db.query(`DELETE FROM business_archive.security_audit_dashboard_user_days WHERE ctid=(SELECT min(ctid) FROM business_archive.security_audit_dashboard_user_days)`);
    const lost = await storedAndUnionOfHours(db, day);
    assert.notDeepStrictEqual(lost.stored, lost.union);
    await db.query(`UPDATE business_archive.security_audit_dashboard_user_days SET views=views|(1<<30) WHERE ctid=(SELECT min(ctid) FROM business_archive.security_audit_dashboard_user_days)`);
    const changed = await storedAndUnionOfHours(db, day);
    assert.notDeepStrictEqual(changed.stored, changed.union);
    assert.equal(changed.stored.length, clean.stored.length - 1);
  });
});
