import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import type {AuditDashboardFilter, AuditDimension, AuditPeriod, AuditScenario, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDimensions} from '../../src/shared/security-audit-results.js';
import {auditDashboardQuery, auditDataset, auditRecordTables, auditServiceCodes, defaultAuditPeriod, insertAuditRecords, projectionStates, type AuditDataset, type AuditRecordRow, type ProjectionState} from './generators/audit-records.js';
import {enqueueRecords, markProjectorCurrent} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';

// Task 7.9: dashboard() over the index SQL plus merged unprojected records, against legacyDashboard().
// The generated property over this equivalence is task 7.11; these are seeded samples for the three projection states.
const periodStart = Date.parse(defaultAuditPeriod.start_at);
const period: AuditPeriod = {
  days: defaultAuditPeriod.days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record',
  start_at: new Date(periodStart).toISOString(), end_at: new Date(periodStart + defaultAuditPeriod.days * 86400000).toISOString(),
};
/** Mirrors SecurityAudit.dashboardScope: a tenant filter narrows the scope. */
function narrow(scope: AuditScope, filter: AuditDashboardFilter): AuditScope | undefined {
  if (!filter.tenant_id) return {...scope};
  if (!scope.superadmin && scope.tenant_id !== filter.tenant_id) return undefined;
  return {...scope, tenant_id: filter.tenant_id, superadmin: false};
}
const scopes: AuditScope[] = [
  {superadmin: true, include_risk_profile: true}, {superadmin: true, include_risk_profile: false},
  {superadmin: false, tenant_id: 'tenant-a', include_risk_profile: true}, {superadmin: false, tenant_id: 'tenant-b', include_risk_profile: false},
];
const dimensions: AuditDimension[] = ['all', ...auditDimensions.map(item => item.id)];
const scenarios: AuditScenario[] = ['all', 'input', 'output', 'card'];
/** Filters that touch every WHERE branch of the summary; the sampled queries add random combinations. */
const baseFilters: AuditDashboardFilter[] = [
  {}, {audit_source: 'realtime'}, {audit_source: 'cloud'}, {audit_source: 'card'}, {audit_source: 'all'}, {tenant_id: 'tenant-a'}, {model_id: 'm-1'},
  {model_version: '1'}, {policy_ref: '[object Object]'}, {policy_version: 'true', audit_source: 'realtime'},
];
const loadQueries = () => fc.sample(auditDashboardQuery, {numRuns: 30, seed: 20261223});

async function projectAll(db: Database) {
  const store = new PgDashboardIndexStore(db);
  for (let guard = 0; guard < 1000; guard++) if (!(await store.projectBatch(1000)).claimed) return;
  throw new Error('projection queue did not drain');
}
type State = 'all projected' | 'all unprojected' | 'mixed';
/** Poisoned stale rows prove a row with an old revision or projector version is never read as projected. */
const poison = `visible=NOT visible,r4=NOT r4,risk=NOT risk,tenant_id='stale-tenant',source=CASE source WHEN 'cloud' THEN 'card' ELSE 'cloud' END,request_time=request_time+interval '3 days'`;
async function prepare(db: Database, dataset: AuditDataset, state: State) {
  await truncate(db, [...auditRecordTables, 'risk_reviews']);
  await insertAuditRecords(db, dataset.rows);
  await markProjectorCurrent(db);
  if (state === 'all unprojected') return;
  await projectAll(db);
  if (state === 'all projected') return;
  const ids = (marks: ProjectionState) => Object.entries(dataset.projection_states).filter(([, mark]) => mark === marks).map(([id]) => id);
  await db.query('DELETE FROM business_archive.security_audit_dashboard_index WHERE record_id=ANY($1::text[])', [ids('unprojected')]);
  await db.query(`UPDATE business_archive.security_audit_dashboard_index SET revision=revision-1,${poison} WHERE record_id=ANY($1::text[])`, [ids('stale_revision')]);
  await db.query(`UPDATE business_archive.security_audit_dashboard_index SET projector_version=${PROJECTOR_VERSION - 1},${poison} WHERE record_id=ANY($1::text[])`, [ids('stale_version')]);
  // In the running system a record without a current index row is always queued (trigger or backfill); the poisoned rows model that state.
  await enqueueRecords(db, [...ids('unprojected'), ...ids('stale_revision'), ...ids('stale_version')]);
}
/** Independent of the implementation: LEFT JOIN instead of NOT EXISTS, no index-side filters. */
async function expectedUnprojected(db: Database, scope: AuditScope) {
  return Number((await db.query<{n: string}>(`
    SELECT count(*) n FROM business_archive.security_audit_records r
    LEFT JOIN business_archive.security_audit_dashboard_index i ON i.record_id=r.id AND i.revision=r.dashboard_revision AND i.projector_version=$6
    WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
     AND COALESCE(r.raw->>'excluded_test_data','false')<>'true'
     AND r.request_time>=$1::timestamptz AND r.request_time<$2::timestamptz AND ($3 OR r.tenant_id=$4) AND ($5 OR r.risk_level IS DISTINCT FROM 'R4')
     AND i.record_id IS NULL`,
    [period.start_at, period.end_at, scope.superadmin, scope.tenant_id ?? null, scope.include_risk_profile === true, PROJECTOR_VERSION])).rows[0].n);
}
/** Same fields, values, key order and formatting as legacyDashboard, apart from the new unprojected_count. */
async function assertSame(db: Database, store: PgAuditStore, scope: AuditScope, dimension: AuditDimension, scenario: AuditScenario, filter: AuditDashboardFilter, label: string) {
  const expected = await store.legacyDashboard(scope, period, dimension, scenario, filter);
  const {unprojected_count, ...actual} = await store.dashboard(scope, period, dimension, scenario, filter);
  assert.deepStrictEqual(actual, expected, label);
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), label + ' (serialized)');
  assert.equal(unprojected_count, await expectedUnprojected(db, scope), label + ' unprojected_count');
  return expected;
}
const label = (state: string, scope: AuditScope, dimension: string, scenario: string, filter: AuditDashboardFilter) => JSON.stringify({state, scope, dimension, scenario, filter});

const seeds = [20261223, 7, 424242];
/** The generator marks most rows as reconciled (hidden); keep one in six so enough rows stay visible to exercise the statistics. */
const densify = (dataset: AuditDataset): AuditDataset => ({...dataset, rows: dataset.rows.map((row, index) => ({...row, reconciled_to: index % 6 === 0 ? row.reconciled_to : null}))});
const loadDatasets = async () => Promise.all(seeds.map(async seed => densify((await fc.sample(auditDataset({minLength: 150, maxLength: 200}), {numRuns: 1, seed}))[0])));
/** Same data with request_time collapsed to the hour, so ordering depends on the id tie-break. */
const tied = (dataset: AuditDataset): AuditDataset => ({...dataset, rows: dataset.rows.map(row => ({...row, request_time: row.request_time.slice(0, 13) + ':00:00.000Z'}))});

for (const state of ['all projected', 'all unprojected', 'mixed'] as const) {
  test(`dashboard equals legacyDashboard with ${state} records`, async () => {
    await withCaseDatabase(async db => {
      const store = new PgAuditStore(db);
      const datasets = await loadDatasets(), sampled = await loadQueries();
      const seen = {queries: 0, total: 0, risk: 0, empty: 0, users: 0, labels: 0, categories: 0, unprojected: 0};
      for (const [index, dataset] of [...datasets, tied(datasets[0])].entries()) {
        await prepare(db, dataset, state);
        const queries: {scope: AuditScope; dimension: AuditDimension; scenario: AuditScenario; filter: AuditDashboardFilter}[] = [
          // Full dimension x scenario grid for the first dataset; the others use the grid with a rotating filter.
          ...(index === 0 ? scopes.slice(0, 2) : [scopes[index % scopes.length]]).flatMap(scope => dimensions.flatMap(dimension => scenarios.flatMap(scenario => {
            const filter = baseFilters[(dimensions.indexOf(dimension) * 4 + scenarios.indexOf(scenario) + index) % baseFilters.length];
            const narrowed = narrow(scope, filter);
            return narrowed ? [{scope: narrowed, dimension, scenario, filter}] : [];
          }))),
          ...scopes.flatMap(scope => baseFilters.flatMap(filter => {
            const narrowed = narrow(scope, filter);
            return narrowed ? [{scope: narrowed, dimension: 'all' as const, scenario: 'all' as const, filter}] : [];
          })),
          ...sampled.flatMap(({scope, filter}) => {
            const base = Object.fromEntries((['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const).filter(key => filter[key] !== undefined).map(key => [key, filter[key]])) as AuditDashboardFilter;
            const narrowed = narrow(scope, base);
            return narrowed ? [{scope: narrowed, dimension: filter.dimension, scenario: filter.scenario, filter: base}] : [];
          }),
        ];
        for (const {scope, dimension, scenario, filter} of queries) {
          const result = await assertSame(db, store, scope, dimension, scenario, filter, label(state, scope, dimension, scenario, filter));
          seen.queries++;
          if (result.total > 0) seen.total++; else seen.empty++;
          if (result.risk_count > 0) seen.risk++;
          if (result.unique_user_count > 0) seen.users++;
          if (result.top_labels.length > 0) seen.labels++;
          if (result.categorized_risk_count > 0) seen.categories++;
        }
        seen.unprojected += await expectedUnprojected(db, {superadmin: true, include_risk_profile: true});
      }
      assert.ok(seen.total > 150 && seen.empty > 10 && seen.risk > 50 && seen.users > 50 && seen.labels > 30 && seen.categories > 20, 'coverage too low: ' + JSON.stringify(seen));
      if (state === 'all projected') assert.equal(seen.unprojected, 0);
      else assert.ok(seen.unprojected > 0);
    });
  });
}

// ---- Insertion-order sensitive output ----
// Legacy builds by_risk of each category, and the tie order of labels, services and risk levels, in first-occurrence order over
// (request_time, id). Distinct strings that localeCompare as equal (zero-width space) make that order observable in the output.
const zw = '\u200b';
const [inputA, inputB] = auditServiceCodes.input;
const [outputA] = auditServiceCodes.output;
const orderPool = {
  risk: ['R1', 'R1' + zw, 'R2', 'R3', 'R3' + zw],
  label: ['色情', '色情' + zw, '暴力', 'ads', 'ads' + zw],
  service: [inputA, inputA + zw, inputB, outputA, outputA + zw],
};
const orderRow = fc.record({
  risk: fc.constantFrom(...orderPool.risk), labels: fc.subarray(orderPool.label, {minLength: 1, maxLength: 3}).chain(items => fc.shuffledSubarray(items)),
  service: fc.constantFrom(...orderPool.service), minute: fc.integer({min: 0, max: 40}), tenant: fc.constantFrom('tenant-a', 'tenant-b'), account: fc.constantFrom('acct-1', 'acct-2', 'acct-3', ''),
  direction: fc.constantFrom('input', 'output'),
});
function orderDataset(items: fc.GetType<typeof orderRow>[], pattern: number): AuditDataset {
  // Ids sort differently as strings than as numbers; equal minutes force the id tie-break.
  const rows: AuditRecordRow[] = items.map((item, index) => ({
    id: 'order-' + (index * 7 % 23) + '-' + index, detection_request_id: 'det-' + index, service_code: item.service, bailian_request_id: null, data_id: null, provider_account_id: null,
    request_time: new Date(periodStart + 86400000 + item.minute * 60000).toISOString(), risk_level: item.risk, labels: item.labels.join(','), suggestion: null, content: index % 3 ? 'x' : null,
    scan_result: null, raw: {source: 'realtime_guardrail', direction: item.direction, status: 'detected', modality: 'text'},
    account_id: item.account || null, tenant_id: item.tenant, card_id: index % 4 ? null : 'card-1', conversation_id: null, link_evidence: null, reconciled_to: null,
  }));
  const ordered = [...rows].sort((a, b) => a.request_time < b.request_time ? -1 : a.request_time > b.request_time ? 1 : a.id < b.id ? -1 : 1);
  const mark = (index: number): ProjectionState => {
    switch (pattern) {
      case 0: return index % 2 ? 'unprojected' : 'projected';
      case 1: return index % 2 ? 'projected' : 'unprojected';
      case 2: return index < ordered.length / 2 ? 'unprojected' : 'projected';
      case 3: return index < ordered.length / 2 ? 'projected' : 'unprojected';
      default: return projectionStates[index % projectionStates.length];
    }
  };
  return {rows, projection_states: Object.fromEntries(ordered.map((row, index) => [row.id, mark(index)]))};
}

test('key order of by_risk, labels, services and risk levels matches the legacy first-occurrence order for every interleaving', async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const samples = await fc.sample(fc.array(orderRow, {minLength: 8, maxLength: 40}), {numRuns: 12, seed: 99});
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const seen = {runs: 0, multiSeverity: 0, tiedLabels: 0};
    for (const [sampleIndex, items] of samples.entries()) {
      for (const pattern of [0, 1, 2, 3, 4]) {
        await prepare(db, orderDataset(items, pattern), 'mixed');
        for (const [dimension, scenario] of [['all', 'all'], ['all', 'input'], ['text', 'all'], ['all', 'card']] as const) {
          const legacy = await store.legacyDashboard(scope, period, dimension, scenario);
          const {unprojected_count, ...actual} = await store.dashboard(scope, period, dimension, scenario);
          const where = JSON.stringify({sampleIndex, pattern, dimension, scenario});
          assert.equal(JSON.stringify(actual), JSON.stringify(legacy), where);
          assert.ok(unprojected_count >= 0);
          seen.runs++;
          if (legacy.risk_categories?.some(category => Object.keys(category.by_risk).length > 1)) seen.multiSeverity++;
          const top = legacy.top_labels;
          if (top.some((item, index) => index > 0 && item.count === top[index - 1].count && item.label.localeCompare(top[index - 1].label) === 0)) seen.tiedLabels++;
        }
      }
    }
    // The datasets really contain more than one severity per category and localeCompare-tied labels.
    assert.ok(seen.multiSeverity > 20 && seen.tiedLabels > 3, 'order sensitivity not exercised: ' + JSON.stringify(seen));
  });
});

test('a hand-built dataset where projected and unprojected first occurrences alternate keeps the legacy by_risk order', async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    // Risk levels in time order: R3 R1 R2 R1 R3 R2. Category 色情 sees them first in that order, 暴力 first sees R2.
    const sequence = [['R3', '色情'], ['R1', '色情'], ['R2', '色情'], ['R1', '暴力'], ['R3', '暴力'], ['R2', '暴力']] as const;
    const items = sequence.map(([risk, name], index) => ({risk, labels: [name], service: inputA, minute: index, tenant: 'tenant-a', account: 'acct-1', direction: 'input' as const}));
    const orders = new Set<string>();
    for (const pattern of [0, 1, 2, 3]) {
      await prepare(db, orderDataset(items, pattern), 'mixed');
      const legacy = await store.legacyDashboard(scope, period);
      const {unprojected_count, ...actual} = await store.dashboard(scope, period);
      assert.equal(JSON.stringify(actual), JSON.stringify(legacy), 'pattern ' + pattern);
      assert.ok(unprojected_count > 0 && unprojected_count < items.length);
      const sexual = legacy.risk_categories!.find(category => category.id === 'sexual')!;
      assert.deepStrictEqual(Object.keys(sexual.by_risk), ['R3', 'R1', 'R2']);
      orders.add(JSON.stringify(legacy.risk_categories!.map(category => Object.keys(category.by_risk))));
    }
    assert.equal(orders.size, 1);
  });
});

test('unique users already counted by the index are not counted again from the unprojected records', async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const items = [['tenant-a', 'acct-1'], ['tenant-a', 'acct-1'], ['tenant-a', 'acct-2'], ['tenant-b', 'acct-1'], ['tenant-b', ''], ['tenant-b', 'acct-3'], ['tenant-a', 'acct-3']]
      .map(([tenant, account], index) => ({risk: 'R2', labels: ['ads'], service: inputA, minute: index, tenant, account, direction: 'input' as const}));
    // Records 0, 2, 3, 5 are indexed; 1 (known user), 4 (no account), 6 (new user) are not.
    const dataset = orderDataset(items, 0);
    const byTime = [...dataset.rows].sort((a, b) => a.request_time < b.request_time ? -1 : 1);
    const projection_states = Object.fromEntries(byTime.map((row, index) => [row.id, [1, 4, 6].includes(index) ? 'unprojected' : 'projected'])) as Record<string, ProjectionState>;
    await prepare(db, {rows: dataset.rows, projection_states}, 'mixed');
    const {unprojected_count, ...actual} = await store.dashboard(scope, period);
    assert.equal(unprojected_count, 3);
    assert.equal(actual.unique_user_count, 5);
    assert.deepStrictEqual(actual, await store.legacyDashboard(scope, period));
  });
});

test('observed start and end, and the daily buckets, follow the legacy values for records in the same millisecond or around the Beijing day boundary', async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const at = ['2026-01-02T15:59:59.9999Z', '2026-01-02T16:00:00.0001Z', '2026-01-02T16:00:00.0004Z', '2026-01-03T00:00:00.0005Z'];
    const rows: AuditRecordRow[] = at.map((time, index) => ({
      id: 'sub-' + index, detection_request_id: 'det-sub-' + index, service_code: inputA, bailian_request_id: null, data_id: null, provider_account_id: null,
      request_time: time, risk_level: 'R2', labels: 'ads', suggestion: null, content: 'x', scan_result: null,
      raw: {source: 'realtime_guardrail', direction: 'input', status: 'detected'}, account_id: 'acct-1', tenant_id: 'tenant-a', card_id: null, conversation_id: null, link_evidence: null, reconciled_to: null,
    }));
    for (const projected of [[0, 1], [2, 3], [0, 3], [1, 2], [], [0, 1, 2, 3]]) {
      const projection_states = Object.fromEntries(rows.map((row, index) => [row.id, projected.includes(index) ? 'projected' : 'unprojected'])) as Record<string, ProjectionState>;
      await prepare(db, {rows, projection_states}, 'mixed');
      const legacy = await store.legacyDashboard(scope, period);
      const {unprojected_count, ...actual} = await store.dashboard(scope, period);
      assert.equal(JSON.stringify(actual), JSON.stringify(legacy), JSON.stringify(projected));
      assert.equal(unprojected_count, 4 - projected.length);
      assert.ok(legacy.observed_start && legacy.observed_end);
    }
  });
});

test('more unprojected records than the limit send the whole request to the legacy path and log dashboard_index_fallback', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const probe = new PgAuditStore(db);
    await prepare(db, datasets[0], 'all unprojected');
    const total = await expectedUnprojected(db, scope);
    assert.ok(total > 20);
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      // At the limit the records are merged; one above it the request falls back.
      const merged = new PgAuditStore(db, db, undefined, 0, total);
      assert.equal((await merged.dashboard(scope, period)).unprojected_count, total);
      assert.equal(warn.mock.calls.length, 0);

      const fallback = new PgAuditStore(db, db, undefined, 0, total - 1);
      const {unprojected_count, ...result} = await fallback.dashboard(scope, period, 'text', 'input', {audit_source: 'realtime'});
      assert.equal(warn.mock.calls.length, 1);
      assert.deepStrictEqual(JSON.parse(warn.mock.calls[0].arguments[0] as string), {event: 'dashboard_index_fallback', reason: 'unprojected_limit', unprojected: total});
      // The count is a lower bound: the scan stops one record past the limit.
      assert.equal(unprojected_count, total);
      assert.equal(JSON.stringify(result), JSON.stringify(await probe.legacyDashboard(scope, period, 'text', 'input', {audit_source: 'realtime'})));
    } finally {
      warn.mock.restore();
    }
  });
});

test('summary reads in one read-only snapshot with the configured statement timeout', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    await prepare(db, datasets[0], 'mixed');
    const transaction = mock.method(db, 'transaction');
    try {
      await new PgAuditStore(db, db, 8000).dashboard({superadmin: true, include_risk_profile: true}, period);
      const options = transaction.mock.calls.map(call => call.arguments[1]);
      assert.ok(options.length > 0);
      for (const option of options) assert.deepStrictEqual(option, {readOnlySnapshot: true, statementTimeoutMs: 8000});
    } finally {
      transaction.mock.restore();
    }
  });
});

test('records projected after the first read are served from the index with the same summary', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    await prepare(db, datasets[2], 'all unprojected');
    const before = await store.dashboard(scope, period);
    assert.ok(before.unprojected_count! > 0);
    await projectAll(db);
    const after = await store.dashboard(scope, period);
    assert.equal(after.unprojected_count, 0);
    assert.equal(JSON.stringify({...after, unprojected_count: before.unprojected_count}), JSON.stringify(before));
    // An update bumps the revision: the old index row no longer counts as projected until it is projected again.
    const target = (await db.query<{id: string}>(`SELECT id FROM business_archive.security_audit_records WHERE risk_level IS DISTINCT FROM 'R4' AND reconciled_to IS NULL
      AND coalesce(raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage') AND COALESCE(raw->>'excluded_test_data','false')<>'true'
      AND request_time>=$1::timestamptz AND request_time<$2::timestamptz ORDER BY id LIMIT 1`, [period.start_at, period.end_at])).rows[0];
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R4' WHERE id=$1`, [target.id]);
    const hidden: AuditScope = {superadmin: true, include_risk_profile: false};
    const stale = await store.dashboard(hidden, period);
    assert.equal(stale.unprojected_count, await expectedUnprojected(db, hidden));
    assert.equal((await store.dashboard(scope, period)).unprojected_count, 1);
    const {unprojected_count: _count, ...rest} = stale;
    assert.equal(JSON.stringify(rest), JSON.stringify(await store.legacyDashboard(hidden, period)));
  });
});
