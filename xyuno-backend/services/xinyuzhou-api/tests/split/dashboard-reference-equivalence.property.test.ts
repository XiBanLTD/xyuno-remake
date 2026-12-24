import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import type {AuditDashboardFilter, AuditDashboardRecordFilter, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDashboardQuery, auditDataset, projectionStates} from './generators/audit-records.js';
import {applyMix, dashboardPeriod as period, densify, expectedUnprojected, loadWithProjectionStates, narrowScope, projectionMix} from './helpers/dashboard-projection.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';

const baseKeys = ['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const;
const withoutBase = (filter: AuditDashboardRecordFilter): AuditDashboardRecordFilter => Object.fromEntries(Object.entries(filter).filter(([key]) => !(baseKeys as readonly string[]).includes(key))) as unknown as AuditDashboardRecordFilter;
const baseOf = (filter: AuditDashboardRecordFilter): AuditDashboardFilter => Object.fromEntries(baseKeys.filter(key => filter[key] !== undefined).map(key => [key, filter[key]]));

// Feature: capacity-remediation, Property 2: 看板结果与参照模型一致
test('Property 2: dashboard and dashboardRecords equal legacyDashboard and legacyDashboardRecords for any projection mix, filter and scope', {timeout: 600_000}, async t => {
  await withCaseDatabase(async db => {
    // totalCap=0: the detail response keeps the legacy structure, so every field is compared.
    const store = new PgAuditStore(db);
    const seen = {
      runs: 0, rows: 0, queries: 0, summaryTotal: 0, summaryRisk: 0, summaryEmpty: 0, detailMatched: 0, detailEmpty: 0, detailPaged: 0, detailRisk: 0,
      projected: 0, unprojected: 0, stale_revision: 0, stale_version: 0, mixedRuns: 0, withUnprojectedCount: 0, narrowed: 0, tenantBound: 0,
    };
    const arbitrary = fc.tuple(auditDataset().map(densify), projectionMix, fc.nat(), auditDashboardQuery);
    await fc.assert(fc.asyncProperty(arbitrary, async ([generated, mix, salt, {scope, filter}]) => {
      const dataset = applyMix(generated, mix, salt);
      await loadWithProjectionStates(db, dataset);
      const marks = Object.values(dataset.projection_states);
      for (const state of projectionStates) seen[state] += marks.filter(mark => mark === state).length;
      if (new Set(marks).size > 1) seen.mixedRuns++;

      // The generated filter without its base fields, the generated filter narrowed to its tenant, and two unfiltered pages (wide and small).
      const queries: {scope: AuditScope; filter: AuditDashboardRecordFilter}[] = [{scope: {...scope}, filter: withoutBase(filter)}];
      const narrowed = narrowScope(scope, baseOf(filter));
      if (narrowed) {
        queries.push({scope: narrowed, filter});
        seen.narrowed++;
      }
      queries.push(
        {scope: {...scope}, filter: {dimension: 'all', scenario: 'all', metric: 'total', page: 1, page_size: 50}},
        {scope: {...scope}, filter: {dimension: 'all', scenario: 'all', metric: 'total', page: 2, page_size: 7}},
      );

      for (const {scope: queryScope, filter: query} of queries) {
        const where = JSON.stringify({scope: queryScope, filter: query});
        const expectedCount = await expectedUnprojected(db, queryScope);

        const legacySummary = await store.legacyDashboard(queryScope, period, query.dimension, query.scenario, baseOf(query));
        const {unprojected_count: summaryUnprojected, ...summary} = await store.dashboard(queryScope, period, query.dimension, query.scenario, baseOf(query));
        assert.deepStrictEqual(summary, legacySummary, 'dashboard ' + where);
        assert.equal(JSON.stringify(summary), JSON.stringify(legacySummary), 'dashboard (serialized) ' + where);
        assert.equal(summaryUnprojected, expectedCount, 'dashboard unprojected_count ' + where);

        const legacyDetail = await store.legacyDashboardRecords(queryScope, period, query);
        const {unprojected_count: detailUnprojected, ...detail} = await store.dashboardRecords(queryScope, period, query);
        assert.deepStrictEqual(detail, legacyDetail, 'dashboardRecords ' + where);
        assert.equal(JSON.stringify(detail), JSON.stringify(legacyDetail), 'dashboardRecords (serialized) ' + where);
        assert.equal(detailUnprojected, expectedCount, 'dashboardRecords unprojected_count ' + where);

        seen.queries++;
        if (legacySummary.total > 0) seen.summaryTotal++; else seen.summaryEmpty++;
        if (legacySummary.risk_count > 0) seen.summaryRisk++;
        if (legacyDetail.total > 0) seen.detailMatched++; else seen.detailEmpty++;
        if (legacyDetail.total > query.page_size) seen.detailPaged++;
        if (query.metric === 'risk' && legacyDetail.total > 0) seen.detailRisk++;
        if (expectedCount > 0) seen.withUnprojectedCount++;
        if (!queryScope.superadmin) seen.tenantBound++;
      }
      seen.runs++;
      seen.rows += dataset.rows.length;
    }), propertyRuns);
    t.diagnostic(JSON.stringify(seen));
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass: every projection state, empty and non-empty results, risk results, several pages, tenant scopes.
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
  });
});
