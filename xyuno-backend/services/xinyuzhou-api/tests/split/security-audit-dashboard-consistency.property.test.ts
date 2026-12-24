import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import type {AuditDashboardFilter, AuditDashboardRecordFilter, AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDashboardQuery, auditDataset, auditRecordTables, defaultAuditPeriod, insertAuditRecords} from './generators/audit-records.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

const periodStart = Date.parse(defaultAuditPeriod.start_at);
const period: AuditPeriod = {
  days: defaultAuditPeriod.days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record',
  start_at: new Date(periodStart).toISOString(), end_at: new Date(periodStart + defaultAuditPeriod.days * 86400000).toISOString(),
};

/** Mirrors SecurityAudit.dashboardScope: the tenant filter narrows the scope, and a tenant-bound actor may not read another tenant (service answers permission_denied). */
function dashboardScope(scope: AuditScope, filter: AuditDashboardFilter): AuditScope | undefined {
  if (!filter.tenant_id) return {...scope};
  if (!scope.superadmin && scope.tenant_id !== filter.tenant_id) return undefined;
  return {...scope, tenant_id: filter.tenant_id, superadmin: false};
}

const baseFilter = (filter: AuditDashboardRecordFilter): AuditDashboardFilter => Object.fromEntries(
  (['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const)
    .filter(key => filter[key] !== undefined).map(key => [key, filter[key]]));

// Feature: capacity-remediation, Property 5: 汇总与明细一致
test('Property 5: dashboard summary counts equal the totals of the matching detail lists', {timeout: 600_000}, async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const seen = {runs: 0, queries: 0, total: 0, risk: 0, category: 0, card: 0};
    await fc.assert(fc.asyncProperty(auditDataset(), auditDashboardQuery, async (dataset, {scope, filter}) => {
      await truncate(db, auditRecordTables);
      await insertAuditRecords(db, dataset.rows);

      // The same dimension and scenario with and without the generated base filter; the second keeps many records in play.
      const queries: {scope: AuditScope; base: AuditDashboardFilter}[] = [{scope: {...scope}, base: {}}];
      const narrowed = dashboardScope(scope, filter);
      if (narrowed) queries.push({scope: narrowed, base: baseFilter(filter)});

      for (const {scope: queryScope, base} of queries) {
        const {dimension, scenario} = filter;
        const detail = (extra: Pick<AuditDashboardRecordFilter, 'metric'> & {risk_category?: string}) =>
          store.dashboardRecords(queryScope, period, {...base, dimension, scenario, page: 1, page_size: 1, ...extra});
        const summary = await store.dashboard(queryScope, period, dimension, scenario, base);

        const total = await detail({metric: 'total'});
        assert.equal(summary.total, total.total, 'total');
        seen.queries++;
        if (summary.total > 0) seen.total++;

        // The card scenario counts work detections in risk_count but its detail list does not, so risk is compared for the other scenarios.
        if (scenario === 'card') {
          seen.card++;
          continue;
        }
        const risk = await detail({metric: 'risk'});
        assert.equal(summary.risk_count, risk.total, 'risk_count');
        if (summary.risk_count > 0) seen.risk++;
        for (const category of summary.risk_categories ?? []) {
          const categorized = await detail({metric: 'risk', risk_category: category.id});
          assert.equal(category.count, categorized.total, 'risk_categories[' + category.id + '].count');
          if (category.count > 0) seen.category++;
        }
      }
      seen.runs++;
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass: non-empty totals, risks and categories must have been compared.
    assert.ok(seen.total > 0 && seen.risk > 0 && seen.category > 0, 'coverage too low: ' + JSON.stringify(seen));
  });
});
