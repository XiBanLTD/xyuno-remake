import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardRollupStore} from '../../src/data/security-audit/dashboard-rollup-store.js';
import {planDashboardHours} from '../../src/data/security-audit/dashboard-rollup-summary.js';
import type {AuditDashboardFilter, AuditDimension, AuditScenario, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDimensions} from '../../src/shared/security-audit-results.js';
import {auditDashboardQuery, auditDataset, insertAuditRecords, type AuditDataset} from './generators/audit-records.js';
import {applyMix, dashboardPeriod as period, dashboardTables, densify, enqueueRecords, loadWithProjectionStates, markProjectorCurrent, narrowScope, projectAll} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';
// Task 21.4: dashboard() reads built Rollup_Hours from the pre-aggregation and the other hours from the index. Whatever mix of built,
// unbuilt, dirty, queued and outdated hours a request meets, the result equals legacyDashboard() field by field and as serialized text.
const longAfter = new Date('2027-06-01T00:00:00Z');
const rollupTables = ['security_audit_dashboard_rollup_hours', 'security_audit_dashboard_rollup_dirty', 'security_audit_dashboard_user_days'] as const;
const scopes: AuditScope[] = [
  {superadmin: true, include_risk_profile: true}, {superadmin: true, include_risk_profile: false},
  {superadmin: false, tenant_id: 'tenant-a', include_risk_profile: true}, {superadmin: false, tenant_id: 'tenant-b', include_risk_profile: false},
];
const dimensions: AuditDimension[] = ['all', ...auditDimensions.map(item => item.id)];
const scenarios: AuditScenario[] = ['all', 'input', 'output', 'card'];
const baseFilters: AuditDashboardFilter[] = [
  {}, {audit_source: 'realtime'}, {audit_source: 'cloud'}, {audit_source: 'card'}, {audit_source: 'all'}, {tenant_id: 'tenant-a'}, {model_id: 'm-1'},
  {model_version: '1'}, {policy_ref: '[object Object]'}, {policy_version: 'true', audit_source: 'realtime'},
];
const baseKeys = ['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const;
const seeds = [20261223, 7];
const loadDatasets = async () => Promise.all(seeds.map(async seed => densify((await fc.sample(auditDataset({minLength: 150, maxLength: 200}), {numRuns: 1, seed}))[0])));
const sampled = () => fc.sample(auditDashboardQuery, {numRuns: 20, seed: 20261223});
/** Records of the pending queue in the period and scope: what the summary reports as unprojected. */
const queuedInScope = async (db: Database, scope: AuditScope) => Number((await db.query<{n: string}>(
  `SELECT count(*) n FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
   WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
    AND COALESCE(r.raw->>'excluded_test_data','false')<>'true' AND r.request_time>=$1::timestamptz AND r.request_time<$2::timestamptz
    AND ($3 OR r.tenant_id=$4) AND ($5 OR r.risk_level IS DISTINCT FROM 'R4')`,
  [period.start_at, period.end_at, scope.superadmin, scope.tenant_id ?? null, scope.include_risk_profile === true])).rows[0].n);
async function load(db: Database, dataset: AuditDataset) {
  await truncate(db, [...dashboardTables, ...rollupTables]);
  await loadWithProjectionStates(db, dataset);
}
async function build(db: Database, hours = Infinity) {
  const store = new PgDashboardRollupStore(db);
  let built = 0;
  while (built < hours && (await store.buildNext(longAfter)).outcome === 'built') built++;
  return built;
}
const plan = (db: Database) => db.transaction(client => planDashboardHours(client, period), {readOnlySnapshot: true});
interface Check {queries: number; nonEmpty: number; users: number; labels: number; categories: number}
async function compare(db: Database, state: string, seen: Check, grid: boolean) {
  const store = new PgAuditStore(db);
  const queries: {scope: AuditScope; dimension: AuditDimension; scenario: AuditScenario; filter: AuditDashboardFilter}[] = [
    ...(grid ? scopes.flatMap(scope => dimensions.flatMap(dimension => scenarios.flatMap(scenario => {
      const filter = baseFilters[(dimensions.indexOf(dimension) * 4 + scenarios.indexOf(scenario)) % baseFilters.length];
      const narrowed = narrowScope(scope, filter);
      return narrowed ? [{scope: narrowed, dimension, scenario, filter}] : [];
    }))) : []),
    ...scopes.flatMap(scope => baseFilters.flatMap(filter => {
      const narrowed = narrowScope(scope, filter);
      return narrowed ? [{scope: narrowed, dimension: 'all' as const, scenario: 'all' as const, filter}] : [];
    })),
    ...(await sampled()).flatMap(({scope, filter}) => {
      const base = Object.fromEntries(baseKeys.filter(key => filter[key] !== undefined).map(key => [key, filter[key]])) as AuditDashboardFilter;
      const narrowed = narrowScope(scope, base);
      return narrowed ? [{scope: narrowed, dimension: filter.dimension, scenario: filter.scenario, filter: base}] : [];
    }),
  ];
  for (const {scope, dimension, scenario, filter} of queries) {
    const where = JSON.stringify({state, scope, dimension, scenario, filter});
    const expected = await store.legacyDashboard(scope, period, dimension, scenario, filter);
    const {unprojected_count, ...actual} = await store.dashboard(scope, period, dimension, scenario, filter);
    assert.deepStrictEqual(actual, expected, where);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), where + ' (serialized)');
    assert.equal(unprojected_count, await queuedInScope(db, scope), where + ' unprojected_count');
    seen.queries++;
    if (expected.total > 0) seen.nonEmpty++;
    if (expected.unique_user_count > 0) seen.users++;
    if (expected.top_labels.length > 0) seen.labels++;
    if (expected.categorized_risk_count > 0) seen.categories++;
  }
}
const newCheck = (): Check => ({queries: 0, nonEmpty: 0, users: 0, labels: 0, categories: 0});
const assertCoverage = (seen: Check) => assert.ok(seen.nonEmpty > 100 && seen.users > 60 && seen.labels > 30 && seen.categories > 20, 'coverage too low: ' + JSON.stringify(seen));
const states: {name: string; prepare: (db: Database, dataset: AuditDataset) => Promise<{available: boolean; live: boolean}>}[] = [
  // Nothing built: every hour is read from the index, as before the pre-aggregation existed.
  {name: 'no hour built', prepare: async db => ({available: false, live: true})},
  {name: 'all hours built', prepare: async db => { await build(db); return {available: true, live: true}; }},
  {name: 'some hours built', prepare: async db => { await build(db, 12); return {available: true, live: true}; }},
  // Records of built hours enter the pending queue: those hours are read live, the records come from the base table.
  {name: 'built hours with queued records', prepare: async db => {
    await build(db);
    const ids = (await db.query<{id: string}>('SELECT id FROM business_archive.security_audit_records ORDER BY id')).rows.map(row => row.id).filter((_, index) => index % 9 === 0);
    await enqueueRecords(db, ids);
    return {available: true, live: true};
  }},
  // Writes after the build mark their hours in the change log: a record update re-projected, records deleted by cleanup, a late insert.
  {name: 'built hours with change log', prepare: async db => {
    await build(db);
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R3' WHERE id IN (SELECT id FROM business_archive.security_audit_records ORDER BY id LIMIT 12)`);
    await projectAll(db);
    // Cleanup deletes records with xyuno.retention on; the cascade removes their index rows.
    await db.transaction(async client => {
      await client.query(`SELECT set_config('xyuno.retention','on',true)`);
      await client.query(`DELETE FROM business_archive.security_audit_records r WHERE r.id IN (SELECT i.record_id FROM business_archive.security_audit_dashboard_index i WHERE NOT EXISTS (SELECT 1 FROM business_archive.security_audit_records o WHERE o.reconciled_to=i.record_id) ORDER BY i.record_id DESC LIMIT 6)`);
    });
    return {available: true, live: true};
  }},
  // Built with an older rollup version, or an older projector version: not trusted.
  {name: 'outdated versions', prepare: async db => {
    await build(db);
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET rollup_version=0 WHERE hour IN (SELECT hour FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour LIMIT 8)`);
    await db.query(`UPDATE business_archive.security_audit_dashboard_rollup_hours SET projector_version=0 WHERE hour IN (SELECT hour FROM business_archive.security_audit_dashboard_rollup_hours ORDER BY hour DESC LIMIT 5)`);
    return {available: true, live: true};
  }},
];
for (const [index, state] of states.entries()) {
  test(`dashboard equals legacyDashboard with ${state.name}`, {timeout: 600_000}, async () => {
    await withCaseDatabase(async db => {
      const seen = newCheck();
      for (const dataset of await loadDatasets()) {
        // The projection states of the dataset (unprojected, stale) stay queued, so the hours holding them are live too.
        await load(db, applyMix(dataset, [6, 1, 1, 1], index));
        const expected = await state.prepare(db, dataset);
        const hours = await plan(db);
        assert.equal(hours.available.lo.length > 0, expected.available, JSON.stringify(hours));
        if (expected.available) assert.ok(hours.live.lo.length > 0);
        await compare(db, state.name, seen, true);
      }
      assertCoverage(seen);
    });
  });
}
test('dashboard equals legacyDashboard when every record is projected and every hour is built', {timeout: 600_000}, async () => {
  await withCaseDatabase(async db => {
    const seen = newCheck();
    for (const dataset of await loadDatasets()) {
      await load(db, applyMix(dataset, [1, 0, 0, 0], 0));
      await build(db);
      const hours = await plan(db);
      assert.ok(hours.available.lo.length > 0);
      const [{n}] = (await db.query<{n: string}>('SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours')).rows;
      assert.ok(Number(n) > 20);
      await compare(db, 'every record projected', seen, true);
    }
    assertCoverage(seen);
  });
});
test('hours that are not entirely inside the period, and hours that ended less than two minutes ago, are read live', async () => {
  await withCaseDatabase(async db => {
    const [dataset] = await loadDatasets();
    await load(db, applyMix(dataset, [1, 0, 0, 0], 0));
    await build(db);
    const all = await plan(db);
    assert.equal(all.live.lo.length > 0, true);
    // A period that starts 30 minutes into an hour: that hour is partly outside and cannot come from the pre-aggregation.
    const start = new Date(Date.parse(period.start_at) + 30 * 60000);
    const shifted = {...period, start_at: start.toISOString(), end_at: new Date(Date.parse(period.end_at) + 30 * 60000).toISOString()};
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    for (const [dimension, scenario] of [['all', 'all'], ['contentModeration', 'input'], ['all', 'card']] as const) {
      const expected = await store.legacyDashboard(scope, shifted, dimension, scenario);
      const {unprojected_count, ...actual} = await store.dashboard(scope, shifted, dimension, scenario);
      assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${dimension} ${scenario}`);
      assert.equal(unprojected_count, 0);
    }
    const inside = await db.transaction(client => planDashboardHours(client, shifted), {readOnlySnapshot: true});
    assert.ok(inside.live.lo.length > 0);
    assert.ok(Date.parse(inside.available.lo[0]) >= start.getTime(), 'no available hour starts before the period');
  });
});
test('an hour built early (clock ahead) is still read live until two minutes after it ended', async () => {
  await withCaseDatabase(async db => {
    const [dataset] = await loadDatasets();
    const now = Date.now(), hourMs = 3600000, current = Math.floor(now / hourMs) * hourMs;
    const row = {...dataset.rows[0], id: 'recent-1', request_time: new Date(now - 60000).toISOString(), reconciled_to: null};
    await truncate(db, [...dashboardTables, ...rollupTables]);
    await insertAuditRecords(db, [row]);
    await markProjectorCurrent(db);
    await projectAll(db);
    // The builder is told it is far in the future, so it builds the running hour.
    assert.equal(await build(db), 1);
    assert.equal(Number((await db.query<{n: string}>(`SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour=$1::timestamptz`, [new Date(current).toISOString()])).rows[0].n), 1);
    const running = {...period, start_at: new Date(current - 12 * hourMs).toISOString(), end_at: new Date(current + 12 * hourMs).toISOString()};
    const hours = await db.transaction(client => planDashboardHours(client, running), {readOnlySnapshot: true});
    for (const [index, lo] of hours.available.lo.entries()) assert.ok(!(Date.parse(lo) <= current && current < Date.parse(hours.available.hi[index])), 'the running hour is not available');
    assert.ok(hours.live.lo.some((lo, index) => Date.parse(lo) <= current && current < Date.parse(hours.live.hi[index])));
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const {unprojected_count, ...actual} = await store.dashboard(scope, running);
    assert.equal(unprojected_count, 0);
    assert.equal(JSON.stringify(actual), JSON.stringify(await store.legacyDashboard(scope, running)));
    assert.ok(actual.total >= 0);
  });
});
// ---- Insertion-order sensitive output across hours ----
// Strings that localeCompare as equal (zero-width space) make the first-occurrence order of labels, services, risk levels and
// by_risk keys visible. The first occurrence of each key lies in an available hour, a live hour or a queued record, in turn.
const zw = '\u200b';
const orderRow = fc.record({
  risk: fc.constantFrom('R1', 'R1' + zw, 'R2', 'R3', 'R3' + zw),
  labels: fc.subarray(['色情', '色情' + zw, '暴力', 'ads', 'ads' + zw], {minLength: 1, maxLength: 3}).chain(items => fc.shuffledSubarray(items)),
  service: fc.constantFrom('bl_query_guard', 'bl_query_guard' + zw, 'bl_query_guard_pro', 'qwen_query_check', 'qwen_query_check' + zw),
  minute: fc.integer({min: 0, max: 400}), tenant: fc.constantFrom('tenant-a', 'tenant-b'), account: fc.constantFrom('acct-1', 'acct-2', 'acct-3', ''),
  direction: fc.constantFrom('input', 'output'),
});
test('first-occurrence order of keys follows the legacy order when the first records lie in built hours, live hours or the queue', {timeout: 600_000}, async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const samples = await fc.sample(fc.array(orderRow, {minLength: 20, maxLength: 60}), {numRuns: 12, seed: 99});
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const seen = {runs: 0, multiSeverity: 0, tiedLabels: 0, built: 0};
    for (const [sampleIndex, items] of samples.entries()) {
      const start = Date.parse(period.start_at) + 86400000;
      const rows = items.map((item, index) => ({
        id: 'order-' + (index * 7 % 23) + '-' + index, detection_request_id: 'det-' + index, service_code: item.service, bailian_request_id: null, data_id: null, provider_account_id: null,
        request_time: new Date(start + item.minute * 60000).toISOString(), risk_level: item.risk, labels: item.labels.join(','), suggestion: null, content: index % 3 ? 'x' : null,
        scan_result: null, raw: {source: 'realtime_guardrail', direction: item.direction, status: 'detected', modality: 'text'},
        account_id: item.account || null, tenant_id: item.tenant, card_id: index % 4 ? null : 'card-1', conversation_id: null, link_evidence: null, reconciled_to: null,
      }));
      for (const variant of ['all built', 'half built', 'queued']) {
        await truncate(db, [...dashboardTables, ...rollupTables]);
        await insertAuditRecords(db, rows);
        await markProjectorCurrent(db);
        await projectAll(db);
        await build(db, variant === 'half built' ? 3 : Infinity);
        if (variant === 'queued') await enqueueRecords(db, rows.map(row => row.id).filter((_, index) => index % 3 === sampleIndex % 3));
        seen.built += (await plan(db)).available.lo.length > 0 ? 1 : 0;
        for (const [dimension, scenario] of [['all', 'all'], ['all', 'input'], ['contentModeration', 'all'], ['all', 'card']] as const) {
          const legacy = await store.legacyDashboard(scope, period, dimension, scenario);
          const {unprojected_count, ...actual} = await store.dashboard(scope, period, dimension, scenario);
          assert.equal(JSON.stringify(actual), JSON.stringify(legacy), JSON.stringify({sampleIndex, variant, dimension, scenario}));
          assert.equal(unprojected_count, await queuedInScope(db, scope));
          seen.runs++;
          if (legacy.risk_categories?.some(category => Object.keys(category.by_risk).length > 1)) seen.multiSeverity++;
          const top = legacy.top_labels;
          if (top.some((item, index) => index > 0 && item.count === top[index - 1].count && item.label.localeCompare(top[index - 1].label) === 0)) seen.tiedLabels++;
        }
      }
    }
    assert.ok(seen.built > 30 && seen.multiSeverity > 20 && seen.tiedLabels > 3, 'order sensitivity not exercised: ' + JSON.stringify(seen));
  });
});
