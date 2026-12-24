import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import type {Database} from '../../src/data/database.js';
import type {
  AuditDashboardFilter, AuditDashboardRecordFilter, AuditFilter, AuditPeriod, AuditScope,
} from '../../src/business/ports/security-audit.js';
import {
  auditDashboardQuery, auditDataset, auditRecordTables, defaultAuditPeriod, insertAuditRecords, type AuditRecordRow,
} from './generators/audit-records.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

const exportLimit = 5000;
const periodStart = Date.parse(defaultAuditPeriod.start_at);
const period: AuditPeriod = {
  days: defaultAuditPeriod.days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record',
  start_at: new Date(periodStart).toISOString(), end_at: new Date(periodStart + defaultAuditPeriod.days * 86400000).toISOString(),
};

/** Record-list and record-export parameters (src/api/security-audit/admin.ts recordFilter). */
const recordFilter: fc.Arbitrary<AuditFilter> = fc.record({
  kind: fc.constantFrom('all', 'card', 'card_context', 'conversation', 'conversation_content'),
  q: fc.constantFrom('', 'audit-1', 'acct-1', 'card-1', 'bl-1'),
  risk_level: fc.constantFrom('', '', 'R4', 'R3', 'high'),
  linked: fc.constantFrom('', 'true', 'false'),
  page: fc.constant(1),
  page_size: fc.constant(100),
});

/** Mirrors SecurityAudit.dashboardScope: the tenant filter narrows the scope, and a tenant-bound actor may not read another tenant (service answers permission_denied). */
function dashboardScope(scope: AuditScope, filter: AuditDashboardFilter): AuditScope | undefined {
  if (!filter.tenant_id) return {...scope};
  if (!scope.superadmin && scope.tenant_id !== filter.tenant_id) return undefined;
  return {...scope, tenant_id: filter.tenant_id, superadmin: false};
}

const baseFilter = (filter: AuditDashboardRecordFilter): AuditDashboardFilter => Object.fromEntries(
  (['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const)
    .filter(key => filter[key] !== undefined).map(key => [key, filter[key]]));

/** Keeps the rows `keep` accepts. A reconciled row (invisible to every query) whose target was dropped is dropped too, because of the foreign key. */
function subset(rows: readonly AuditRecordRow[], keep: (row: AuditRecordRow) => boolean) {
  const kept = new Set<string>();
  const result: AuditRecordRow[] = [];
  for (const row of rows) {
    if (!keep(row) || row.reconciled_to !== null && !kept.has(row.reconciled_to)) continue;
    kept.add(row.id);
    result.push(row);
  }
  return result;
}

interface Query {narrowed: AuditScope; filter: AuditDashboardRecordFilter; records: AuditFilter}

/** The same queries under one scope; `include_risk_profile` of the scope decides R4 visibility everywhere. */
async function observe(store: PgAuditStore, scope: AuditScope, queries: readonly Query[]) {
  const views = [];
  for (const {narrowed, filter, records} of queries) {
    const dashboardScope = {...narrowed, include_risk_profile: scope.include_risk_profile};
    views.push({
      dashboard: await store.dashboard(dashboardScope, period, filter.dimension, filter.scenario, baseFilter(filter)),
      detail: await store.dashboardRecords(dashboardScope, period, filter),
      detailExport: await store.dashboardRecords(dashboardScope, period, filter, exportLimit),
      list: await store.list(scope, records),
      recordExport: await store.exportRecords(scope, records, exportLimit),
    });
  }
  return views;
}
type View = Awaited<ReturnType<typeof observe>>[number];

const ids = (items: readonly {id: string}[]) => items.map(item => item.id).sort();
const idSets = (view: View) => ({detail: ids(view.detail.items), detailExport: ids(view.detailExport.items), list: ids(view.list.items), recordExport: ids(view.recordExport.items)});

async function load(db: Database, rows: readonly AuditRecordRow[]) {
  await truncate(db, auditRecordTables);
  await insertAuditRecords(db, rows);
}

/** Unfiltered detail and record queries. The generated filters are narrow, so this keeps R4 records reaching the assertions. */
const relaxed = {
  filter: {dimension: 'all', scenario: 'all', metric: 'total', page: 1, page_size: 100} as AuditDashboardRecordFilter,
  records: {kind: 'all', q: '', risk_level: '', linked: '', page: 1, page_size: 100} as AuditFilter,
};

// Feature: capacity-remediation, Property 4: R4 可见性
test('Property 4: R4 records are visible exactly to requesters inside the risk profile scope', {timeout: 600_000}, async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    let withR4 = 0, passedDashboard = 0, passedRecords = 0, compared = 0;
    await fc.assert(fc.asyncProperty(auditDataset(), auditDashboardQuery, recordFilter, async (dataset, {scope, filter}, records) => {
      // The service answers permission_denied for a tenant filter outside the actor's tenant; such combinations have no result to compare.
      const narrowed = dashboardScope(scope, filter);
      const queries: Query[] = [{narrowed: {...scope}, ...relaxed}];
      if (narrowed) queries.push({narrowed, filter, records});
      const outside = {...scope, include_risk_profile: false}, inside = {...scope, include_risk_profile: true};
      const r4Ids = new Set(dataset.rows.filter(row => row.risk_level === 'R4').map(row => row.id));
      if (r4Ids.size) withR4++;

      await load(db, dataset.rows);
      const fullOut = await observe(store, outside, queries);
      const fullIn = await observe(store, inside, queries);
      for (const view of fullOut) for (const [name, items] of Object.entries(idSets(view))) {
        assert.deepEqual(items.filter(id => r4Ids.has(id)), [], 'R4 id in ' + name + ' without risk profile scope');
      }

      await load(db, subset(dataset.rows, row => row.risk_level !== 'R4'));
      const strippedOut = await observe(store, outside, queries);
      const strippedIn = await observe(store, inside, queries);
      assert.deepEqual(fullOut, strippedOut, 'outside the scope the result differs from a data set without R4');
      assert.deepEqual(strippedIn, strippedOut, 'without R4 records the scope must not change anything');

      await load(db, subset(dataset.rows, row => row.risk_level === 'R4'));
      const onlyR4 = await observe(store, inside, queries);

      queries.forEach((_, index) => {
        const [full, stripped, r4] = [fullIn[index], strippedOut[index], onlyR4[index]];
        for (const [name, items] of Object.entries(idSets(r4))) assert.ok(items.every(id => r4Ids.has(id)), name + ' of the R4 data set holds a non-R4 id');
        // Inside the scope the result is the non-R4 result plus every R4 record that satisfies the filter.
        const merged = (name: keyof ReturnType<typeof idSets>) => [...idSets(stripped)[name], ...idSets(r4)[name]].sort();
        for (const name of ['detailExport', 'recordExport'] as const) assert.deepEqual(idSets(full)[name], merged(name), name + ' inside the scope');
        assert.equal(full.detail.total, stripped.detail.total + r4.detail.total, 'detail total inside the scope');
        assert.equal(full.detailExport.total, stripped.detailExport.total + r4.detailExport.total);
        assert.equal(full.list.total, stripped.list.total + r4.list.total, 'list total inside the scope');
        assert.equal(full.recordExport.total, stripped.recordExport.total + r4.recordExport.total);
        for (const key of ['total', 'risk_count', 'linked_count'] as const) {
          assert.equal(full.dashboard[key], stripped.dashboard[key] + r4.dashboard[key], 'dashboard ' + key + ' inside the scope');
        }
        if (r4.detailExport.total > 0) passedDashboard++;
        if (r4.recordExport.total > 0) passedRecords++;
      });
      compared++;
    }), propertyRuns);
    assert.equal(compared, propertyRuns.numRuns);
    // Guards against a vacuous pass: R4 records must reach both the dashboard detail and the record export.
    assert.ok(withR4 > 0 && passedDashboard > 0 && passedRecords > 0, `R4 coverage too low: data sets ${withR4}, dashboard ${passedDashboard}, records ${passedRecords}`);
  });
});
