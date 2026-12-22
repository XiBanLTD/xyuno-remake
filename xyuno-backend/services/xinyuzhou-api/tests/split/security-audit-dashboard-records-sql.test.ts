import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import type {AuditDashboardFilter, AuditDashboardRecordFilter, AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDimensions} from '../../src/shared/security-audit-results.js';
import {auditDashboardQuery, auditDataset, auditRecordTables, auditRiskCategoryIds, defaultAuditPeriod, insertAuditRecords, type AuditDataset, type ProjectionState} from './generators/audit-records.js';
import {enqueueRecords, markProjectorCurrent} from './helpers/dashboard-projection.js';
import {truncate, withCaseDatabase} from './helpers/property.js';

// Task 7.8: dashboardRecords over the index SQL plus merged unprojected records, against legacyDashboardRecords.
// The generated property over this equivalence is task 7.10; these are seeded samples for the three projection states.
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
const record = (patch: Partial<AuditDashboardRecordFilter>): AuditDashboardRecordFilter => ({dimension: 'all', scenario: 'all', metric: 'total', page: 1, page_size: 10, ...patch});
/** Hand-written filters that touch every SQL branch; the sampled ones add random combinations. */
const fixedFilters: AuditDashboardRecordFilter[] = [
  record({}), record({page: 2, page_size: 7}), record({page: 3, page_size: 7}), record({page_size: 100}), record({metric: 'risk'}), record({metric: 'risk', page_size: 5, page: 2}),
  ...(['input', 'output', 'card'] as const).flatMap(scenario => [record({scenario}), record({scenario, metric: 'risk'})]),
  ...auditDimensions.flatMap(({id}) => [
    record({dimension: id}), record({dimension: id, metric: 'risk'}), record({dimension: id, scenario: 'card'}), record({dimension: id, scenario: 'input', metric: 'risk'}),
  ]),
  ...auditRiskCategoryIds.flatMap(risk_category => [
    record({metric: 'risk', risk_category}), record({metric: 'risk', risk_category, dimension: auditDimensions[0].id}), record({metric: 'risk', risk_category, scenario: 'card'}),
  ]),
  ...(['all', 'realtime', 'cloud', 'card'] as const).map(audit_source => record({audit_source, scenario: audit_source === 'card' ? 'card' : 'all'})),
  record({model_id: 'm-1'}), record({model_version: '1'}), record({policy_ref: '[object Object]'}), record({policy_version: 'true'}), record({tenant_id: 'tenant-a'}), record({tenant_id: ''}),
  record({page: 100000}),
];
const loadQueries = () => fc.sample(auditDashboardQuery, {numRuns: 25, seed: 20261222});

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
/** Same fields, values, key order and formatting as legacyDashboardRecords, apart from the new unprojected_count. */
async function assertSame(db: Database, store: PgAuditStore, scope: AuditScope, filter: AuditDashboardRecordFilter, label: string) {
  const expected = await store.legacyDashboardRecords(scope, period, filter);
  const {unprojected_count, ...actual} = await store.dashboardRecords(scope, period, filter);
  assert.deepStrictEqual(actual, expected, label);
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), label + ' (serialized)');
  assert.equal(unprojected_count, await expectedUnprojected(db, scope), label + ' unprojected_count');
  return expected;
}
const label = (state: string, scope: AuditScope, filter: AuditDashboardRecordFilter) => JSON.stringify({state, scope, filter});

const seeds = [20261222, 7, 424242];
/** The generator marks most rows as reconciled (hidden); keep one in six so enough rows stay visible to exercise the filters. */
const densify = (dataset: AuditDataset): AuditDataset => ({...dataset, rows: dataset.rows.map((row, index) => ({...row, reconciled_to: index % 6 === 0 ? row.reconciled_to : null}))});
const loadDatasets = async () => Promise.all(seeds.map(async seed => densify((await fc.sample(auditDataset({minLength: 150, maxLength: 200}), {numRuns: 1, seed}))[0])));
/** Same data with request_time collapsed to the hour, so ordering depends on the id tie-break. */
const tied = (dataset: AuditDataset): AuditDataset => ({...dataset, rows: dataset.rows.map(row => ({...row, request_time: row.request_time.slice(0, 13) + ':00:00.000Z'}))});

for (const state of ['all projected', 'all unprojected', 'mixed'] as const) {
  test(`dashboardRecords equals legacyDashboardRecords with ${state} records`, async () => {
    await withCaseDatabase(async db => {
      const store = new PgAuditStore(db);
      const datasets = await loadDatasets(), sampledQueries = await loadQueries();
      const seen = {queries: 0, matched: 0, empty: 0, reviews: 0, unprojected: 0};
      for (const dataset of [...datasets, tied(datasets[0])]) {
        await prepare(db, dataset, state);
        // Ambiguous associations (two reviews on one record) and single ones.
        const linked = dataset.rows.filter(row => row.tenant_id && row.account_id && row.reconciled_to === null).slice(0, 12);
        for (const [index, row] of linked.entries()) {
          await db.query(`INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction) VALUES($1,$2,$3,$4,'input')`, [`review-${index}`, row.id, row.tenant_id, row.account_id]);
          if (index % 4 === 0) await db.query(`INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction) VALUES($1,$2,$3,$4,'output')`, [`review-extra-${index}`, row.id, row.tenant_id, row.account_id]);
        }
        const queries = [
          ...scopes.flatMap(scope => fixedFilters.map(filter => ({scope, filter}))),
          ...sampledQueries.flatMap(({scope, filter}) => {
            const narrowed = narrow(scope, filter);
            return narrowed ? [{scope: narrowed, filter}] : [];
          }),
        ];
        for (const {scope, filter} of queries) {
          const result = await assertSame(db, store, scope, filter, label(state, scope, filter));
          seen.queries++;
          if (result.total > 0) seen.matched++; else seen.empty++;
          seen.reviews += result.items.filter(item => item.review_state !== null).length;
        }
        seen.unprojected += await expectedUnprojected(db, {superadmin: true, include_risk_profile: true});
      }
      assert.ok(seen.matched > 100 && seen.empty > 10, 'coverage too low: ' + JSON.stringify(seen));
      assert.ok(seen.reviews > 0, 'risk review association was never exercised');
      if (state === 'all projected') assert.equal(seen.unprojected, 0);
      else assert.ok(seen.unprojected > 0);
    });
  });
}

test('with the total cap enabled only the total changes: total_capped, has_next and a complete page walk', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    const cap = 7;
    const store = new PgAuditStore(db, db, undefined, cap);
    const plain = new PgAuditStore(db);
    for (const state of ['all projected', 'all unprojected', 'mixed'] as const) {
      await prepare(db, datasets[0], state);
      const scope: AuditScope = {superadmin: true, include_risk_profile: true};
      let capped = 0, notCapped = 0;
      for (const base of [record({}), record({metric: 'risk'}), record({scenario: 'input'}), record({dimension: auditDimensions[0].id}), record({scenario: 'card'}), record({tenant_id: 'tenant-a', metric: 'risk'})]) {
        const full = await plain.legacyDashboardRecords(scope, period, {...base, page: 1, page_size: 100000});
        const all = full.items.map(item => item.id);
        for (const page_size of [1, 3, 10]) {
          const walked: string[] = [];
          for (let page = 1; ; page++) {
            const filter = {...base, page, page_size};
            const legacy = await plain.legacyDashboardRecords(scope, period, filter);
            const {unprojected_count, ...result} = await store.dashboardRecords(scope, period, filter);
            assert.ok(unprojected_count >= 0);
            assert.deepStrictEqual(result.items, legacy.items);
            assert.equal(result.total, Math.min(legacy.total, cap));
            assert.equal(result.total_capped, legacy.total > cap);
            assert.equal(result.has_next, page * page_size < legacy.total, JSON.stringify({state, base, page, page_size}));
            walked.push(...result.items.map(item => item.id));
            if (!result.has_next) break;
            assert.ok(page < 1000, 'page walk does not end');
          }
          assert.deepStrictEqual(walked, all, JSON.stringify({state, base, page_size}));
        }
        if (full.total > cap) capped++; else notCapped++;
      }
      assert.ok(capped > 0 && notCapped > 0, 'cap boundary not covered: ' + JSON.stringify({capped, notCapped}));
    }
  });
});

test('the cap boundary is exact: cap-1, cap and cap+1 matching records', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    const cap = 5;
    const store = new PgAuditStore(db, db, undefined, cap);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    const filter = record({page_size: 100});
    await prepare(db, datasets[0], 'all unprojected');
    const matched = (await store.legacyDashboardRecords(scope, period, filter)).items.map(item => item.id);
    assert.ok(matched.length > cap + 1);
    const marks = ['projected', 'unprojected', 'stale_revision', 'stale_version'] as const;
    for (const state of ['all projected', 'all unprojected', 'mixed'] as const) {
      for (const count of [cap - 1, cap, cap + 1]) {
        const keep = new Set(matched.slice(0, count));
        const rows = datasets[0].rows.filter(row => keep.has(row.id));
        await prepare(db, {rows, projection_states: Object.fromEntries(rows.map((row, index) => [row.id, marks[index % 4]]))}, state);
        const actual = await store.dashboardRecords(scope, period, filter);
        assert.equal(actual.total, Math.min(count, cap));
        assert.equal(actual.total_capped, count > cap);
        assert.equal(actual.has_next, false);
        assert.deepStrictEqual(actual.items.map(item => item.id), matched.slice(0, count));
        // A page past the cap still returns records: only the total is capped.
        const paged = await store.dashboardRecords(scope, period, record({page: 2, page_size: 2}));
        assert.deepStrictEqual(paged.items.map(item => item.id), matched.slice(2, 4));
        assert.equal(paged.has_next, count > 4);
      }
    }
  });
});

test('export: records within the limit equal legacy; above the limit no items and total limit+1', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    const store = new PgAuditStore(db, db, undefined, 7);
    for (const state of ['all projected', 'all unprojected', 'mixed'] as const) {
      await prepare(db, datasets[1], state);
      for (const scope of scopes) for (const filter of [record({}), record({metric: 'risk'}), record({scenario: 'input'}), record({scenario: 'card'}), record({page: 3, page_size: 2})]) {
        const all = await store.legacyDashboardRecords(scope, period, filter, 100000);
        for (const limit of [all.total + 1, all.total, Math.max(all.total - 1, 1), 3, 1]) {
          const legacy = await store.legacyDashboardRecords(scope, period, filter, limit);
          const {unprojected_count, ...actual} = await store.dashboardRecords(scope, period, filter, limit);
          assert.ok(unprojected_count >= 0);
          // Export is never capped or paged.
          assert.ok(!('total_capped' in actual) && !('has_next' in actual));
          if (legacy.total <= limit) assert.deepStrictEqual(actual, legacy, label(state, scope, filter) + ' limit ' + limit);
          else assert.deepStrictEqual(actual, {items: [], total: limit + 1, page: filter.page, page_size: filter.page_size});
        }
      }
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
      const filter = record({page_size: 25});
      assert.equal((await merged.dashboardRecords(scope, period, filter)).unprojected_count, total);
      assert.equal(warn.mock.calls.length, 0);

      const fallback = new PgAuditStore(db, db, undefined, 0, total - 1);
      const result = await fallback.dashboardRecords(scope, period, filter);
      assert.equal(warn.mock.calls.length, 1);
      assert.deepStrictEqual(JSON.parse(warn.mock.calls[0].arguments[0] as string), {event: 'dashboard_index_fallback', reason: 'unprojected_limit', unprojected: total});
      // The count is a lower bound: the scan stops one record past the limit.
      assert.equal(result.unprojected_count, total);
      const {unprojected_count: _count, ...rest} = result;
      assert.deepStrictEqual(rest, await probe.legacyDashboardRecords(scope, period, filter));

      // The cap still applies to the fallback result.
      const capped = new PgAuditStore(db, db, undefined, 4, 0);
      const cappedResult = await capped.dashboardRecords(scope, period, record({page_size: 3, page: 2}));
      const legacy = await probe.legacyDashboardRecords(scope, period, record({page_size: 3, page: 2}));
      assert.deepStrictEqual(cappedResult.items, legacy.items);
      assert.equal(cappedResult.total, Math.min(legacy.total, 4));
      assert.equal(cappedResult.total_capped, legacy.total > 4);
      assert.equal(cappedResult.has_next, 6 < legacy.total);
      // Export falls back too and keeps the legacy export contract.
      const exported = await fallback.dashboardRecords(scope, period, filter, 100000);
      assert.deepStrictEqual({...exported, unprojected_count: undefined}, {...(await probe.legacyDashboardRecords(scope, period, filter, 100000)), unprojected_count: undefined});
    } finally {
      warn.mock.restore();
    }
  });
});

test('records projected after the first read are served from the index with the same result', async () => {
  await withCaseDatabase(async db => {
    const datasets = await loadDatasets();
    const store = new PgAuditStore(db);
    const scope: AuditScope = {superadmin: true, include_risk_profile: true};
    await prepare(db, datasets[2], 'all unprojected');
    const filter = record({page_size: 30});
    const before = await store.dashboardRecords(scope, period, filter);
    assert.ok(before.unprojected_count > 0);
    await projectAll(db);
    const after = await store.dashboardRecords(scope, period, filter);
    assert.equal(after.unprojected_count, 0);
    assert.deepStrictEqual({...after, unprojected_count: before.unprojected_count}, before);
    // An update bumps the revision: the old index row no longer counts as projected until it is projected again.
    const target = before.items.find(item => item.risk_level !== 'R4')!;
    await db.query(`UPDATE business_archive.security_audit_records SET risk_level='R4' WHERE id=$1`, [target.id]);
    const stale = await store.dashboardRecords({superadmin: true, include_risk_profile: false}, period, filter);
    assert.equal(stale.unprojected_count, await expectedUnprojected(db, {superadmin: true, include_risk_profile: false}));
    assert.equal((await store.dashboardRecords(scope, period, filter)).unprojected_count, 1);
    assert.ok(!stale.items.some(item => item.id === target.id), 'R4 record must stay hidden from a scope without risk profile access');
    assert.deepStrictEqual(stale.items, (await store.legacyDashboardRecords({superadmin: true, include_risk_profile: false}, period, filter)).items);
  });
});
