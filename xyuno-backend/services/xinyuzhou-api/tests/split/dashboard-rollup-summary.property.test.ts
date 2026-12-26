import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {planDashboardHours} from '../../src/data/security-audit/dashboard-rollup-summary.js';
import type {AuditDashboardFilter, AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDashboardQuery} from './generators/audit-records.js';
import {narrowScope} from './helpers/dashboard-projection.js';
import {newCoverage, queuedInScope, runScenario, sampleHourStates, scenario, scenarioPeriod, type Coverage} from './helpers/dashboard-rollup-ops.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';
// Feature: capacity-remediation, Property 14: 预聚合汇总与旧路径等价
// Validates: Requirements 17.3, 17.4, 17.7
// After a random operation sequence has left the hours of the period built, dirty, unbuilt, outdated or holding queued records,
// dashboard() equals legacyDashboard() for random permissions, filters, dimensions and scenarios: deepStrictEqual and the same
// serialized text (object key order, tie order, unique users, observed range, daily trend). unprojected_count is checked on its own.
// The scenarios fill one Beijing day with a record per hour, so the unique users of the request come from the day table, the hour user table, the
// live hours and the queue in every combination (counted in `seen`: days only, days with hours, days with live hours, no day at all).
const baseKeys = ['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const;
const fixedQueries = [
  {scope: {superadmin: true, include_risk_profile: true} as AuditScope, filter: {} as AuditDashboardFilter, dimension: 'all' as const, scenario: 'all' as const},
  {scope: {superadmin: true, include_risk_profile: false} as AuditScope, filter: {} as AuditDashboardFilter, dimension: 'contentModeration' as const, scenario: 'input' as const},
  {scope: {superadmin: false, tenant_id: 'tenant-a', include_risk_profile: true} as AuditScope, filter: {} as AuditDashboardFilter, dimension: 'all' as const, scenario: 'card' as const},
];
const seen = {queries: 0, nonEmpty: 0, users: 0, labels: 0, categories: 0, tiedLabels: 0, tiedServices: 0, unprojected: 0, mixedPeriods: 0, availablePeriods: 0,
  multiDay: 0, observed: 0, multiAvailable: 0, multiHourly: 0, multiDays: 0, dayPeriods: 0, dayAndHourly: 0, dayAndLive: 0, dayUsers: 0, dayUsersMixed: 0, noDayUsers: 0};
let viaDay = false, viaMixed = false;
const ties = <T extends {label?: string; name?: string; count: number}>(items: T[]) => items.some((item, index) => index > 0 && item.count === items[index - 1].count
  && (item.label ?? item.name ?? '').localeCompare(items[index - 1].label ?? items[index - 1].name ?? '') === 0
  && (item.label ?? item.name) !== (items[index - 1].label ?? items[index - 1].name));
async function compare(db: Database, period: AuditPeriod, queries: {scope: AuditScope; filter: AuditDashboardFilter; dimension: any; scenario: any}[], where: string) {
  const store = new PgAuditStore(db);
  for (const {scope, filter, dimension, scenario: kind} of queries) {
    const base = Object.fromEntries(baseKeys.filter(key => filter[key] !== undefined).map(key => [key, filter[key]])) as AuditDashboardFilter;
    const narrowed = narrowScope(scope, base);
    if (!narrowed) continue;
    const label = where + JSON.stringify({scope: narrowed, dimension, scenario: kind, filter: base});
    const expected = await store.legacyDashboard(narrowed, period, dimension, kind, base);
    const {unprojected_count, ...actual} = await store.dashboard(narrowed, period, dimension, kind, base);
    assert.deepStrictEqual(actual, expected, label);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), label + ' (serialized)');
    assert.equal(unprojected_count, await queuedInScope(db, narrowed, period), label + ' unprojected_count');
    seen.queries++;
    if (expected.total > 0) seen.nonEmpty++;
    if (expected.unique_user_count > 0) seen.users++;
    if (expected.unique_user_count > 0 && viaDay) seen.dayUsers++;
    if (expected.unique_user_count > 0 && viaMixed) seen.dayUsersMixed++;
    if (expected.unique_user_count > 0 && !viaDay) seen.noDayUsers++;
    if (expected.top_labels.length > 0) seen.labels++;
    if (expected.categorized_risk_count > 0) seen.categories++;
    if (ties(expected.top_labels)) seen.tiedLabels++;
    if (ties(expected.by_service as any)) seen.tiedServices++;
    if (unprojected_count > 0) seen.unprojected++;
    if (expected.observed_start) seen.observed++;
    if (expected.trend.filter(day => (day.total ?? 0) > 0).length > 1) seen.multiDay++;
  }
}
test('dashboard equals legacyDashboard whatever mix of built, dirty, unbuilt, outdated and queued hours the request meets', {timeout: 3_000_000}, async () => {
  await withCaseDatabase(async db => {
    const coverage = newCoverage();
    await fc.assert(fc.asyncProperty(scenario, fc.array(auditDashboardQuery, {minLength: 3, maxLength: 5}), async (s, generated) => {
      await runScenario(db, s, coverage);
      await sampleHourStates(db, coverage);
      const period = scenarioPeriod(s.startDay, s.days);
      const plan = await db.transaction(client => planDashboardHours(client, period), {readOnlySnapshot: true});
      if (plan.available.lo.length) seen.availablePeriods++;
      if (plan.available.lo.length > 1) seen.multiAvailable++;
      if (plan.hourly.lo.length > 1) seen.multiHourly++;
      if (plan.days.lo.length > 1) seen.multiDays++;
      if (plan.available.lo.length && plan.live.lo.length) seen.mixedPeriods++;
      if (plan.days.lo.length) seen.dayPeriods++;
      if (plan.days.lo.length && plan.hourly.lo.length) seen.dayAndHourly++;
      if (plan.days.lo.length && plan.live.lo.length) seen.dayAndLive++;
      viaDay = plan.days.lo.length > 0;
      viaMixed = viaDay && (plan.hourly.lo.length > 0 || plan.live.lo.length > 0);
      const queries = [...fixedQueries, ...generated.map(({scope, filter}) => ({scope, filter, dimension: filter.dimension, scenario: filter.scenario}))];
      await compare(db, period, queries, `ops ${JSON.stringify(s.ops)} setup ${s.setup} days ${s.days}: `);
    }), propertyRuns);
    const report = JSON.stringify({coverage, seen});
    const {builtClean, builtDirty, unbuilt, outdated, queued} = coverage.hours;
    assert.ok(builtClean > 0 && builtDirty > 0 && unbuilt > 0 && outdated > 0 && queued > 0, 'hour states not all reached: ' + report);
    assert.ok(coverage.updated > 0 && coverage.deleted > 0 && coverage.projected > 0 && coverage.built > 0 && coverage.expired > 0, 'operations not exercised: ' + report);
    assert.ok(seen.availablePeriods > 20 && seen.mixedPeriods > 10, 'requests rarely mixed built and live hours: ' + report);
    assert.ok(seen.nonEmpty > 100 && seen.users > 60 && seen.labels > 60 && seen.categories > 30 && seen.unprojected > 20 && seen.multiDay > 20 && seen.observed > 100,
      'coverage too low: ' + report);
    assert.ok(seen.tiedLabels > 0, 'no tied labels were compared: ' + report);
    assert.ok(coverage.days.usable > 20 && coverage.days.unusable > 5 && coverage.days.partial > 5, 'day states not all reached: ' + report);
    assert.ok(seen.dayPeriods > 20 && seen.dayAndHourly > 5 && seen.dayAndLive > 5 && seen.dayUsers > 30 && seen.dayUsersMixed > 15 && seen.noDayUsers > 30,
      'requests rarely read users from the day table: ' + report);
    // The pre-aggregation tables are read one range scan per range (rangeFrom): requests with several available and hourly ranges are met. The scenarios fill
    // one Beijing day, so several day ranges (multiDays) are not reached here; the fixed example in dashboard-rollup-builder.examples.test.ts covers them.
    assert.ok(seen.multiAvailable > 0 && seen.multiHourly > 0, 'no request had several available or hourly ranges: ' + report);
  });
});
