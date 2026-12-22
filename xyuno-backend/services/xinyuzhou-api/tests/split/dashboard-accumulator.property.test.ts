import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {DashboardAccumulator, matchesDashboardRecord} from '../../src/data/security-audit/dashboard-accumulator.js';
import {DashboardEvidenceProjection, dashboardProjectionColumns, dashboardProjectionJoin, type DashboardProjectionRow} from '../../src/data/security-audit/dashboard-projection.js';
import type {AuditDashboardFilter, AuditDashboardRecordFilter, AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDashboardQuery, auditDataset, auditRecordTables, defaultAuditPeriod, insertAuditRecords} from './generators/audit-records.js';
import {propertyRuns, truncate, withCaseDatabase} from './helpers/property.js';

const periodStart = Date.parse(defaultAuditPeriod.start_at);
const period: AuditPeriod = {
  days: defaultAuditPeriod.days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record',
  start_at: new Date(periodStart).toISOString(), end_at: new Date(periodStart + defaultAuditPeriod.days * 86400000).toISOString(),
};

/** Mirrors SecurityAudit.dashboardScope (the tenant filter narrows the scope; a tenant-bound actor may not read another tenant). */
function dashboardScope(scope: AuditScope, filter: AuditDashboardFilter): AuditScope | undefined {
  if (!filter.tenant_id) return {...scope};
  if (!scope.superadmin && scope.tenant_id !== filter.tenant_id) return undefined;
  return {...scope, tenant_id: filter.tenant_id, superadmin: false};
}
const baseFilter = (filter: AuditDashboardRecordFilter): AuditDashboardFilter => Object.fromEntries(
  (['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const)
    .filter(key => filter[key] !== undefined).map(key => [key, filter[key]]));

/** The rows both legacy loops read: same visibility, period, tenant and R4 conditions, same projection columns. */
async function legacyRows(db: Database, scope: AuditScope, direction: 'ASC' | 'DESC') {
  return (await db.query<DashboardProjectionRow>(`
    SELECT ${dashboardProjectionColumns} FROM business_archive.security_audit_records ${dashboardProjectionJoin}
    WHERE reconciled_to IS NULL AND coalesce(raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
     AND COALESCE(raw->>'excluded_test_data','false') <> 'true'
     AND request_time >= $1::timestamptz AND request_time < $2::timestamptz AND ($3 OR tenant_id=$4)
     AND ($5 OR risk_level IS DISTINCT FROM 'R4')
    ORDER BY security_audit_records.request_time ${direction},id ${direction}`,
    [period.start_at, period.end_at, scope.superadmin, scope.tenant_id ?? null, scope.include_risk_profile === true])).rows;
}

function accumulate(rows: readonly DashboardProjectionRow[], query: ConstructorParameters<typeof DashboardAccumulator>) {
  const accumulator = new DashboardAccumulator(...query);
  const projection = new DashboardEvidenceProjection();
  for (const row of rows) accumulator.add(row, projection);
  return accumulator;
}

const merged = (first: DashboardAccumulator, second: DashboardAccumulator) => (first.merge(second), first);

// Feature: capacity-remediation, Property 2 (accumulator part): merge of two partial accumulators equals one pass
test('DashboardAccumulator: any split merged equals the whole, and the whole equals legacyDashboard', async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const seen = {runs: 0, queries: 0, total: 0, risk: 0, observed: 0, users: 0};
    const arbitrary = fc.tuple(auditDataset(), auditDashboardQuery, fc.nat(), fc.array(fc.boolean(), {maxLength: 200}), fc.option(fc.integer({min: 0, max: 31}), {nil: null}));
    await fc.assert(fc.asyncProperty(arbitrary, async ([dataset, {scope, filter}, cutSeed, mask, watermarkDays]) => {
      await truncate(db, auditRecordTables);
      await insertAuditRecords(db, dataset.rows);
      await db.query('UPDATE business_archive.security_audit_settings SET start_at=$1,watermark=$2 WHERE singleton',
        [period.start_at, watermarkDays === null ? null : new Date(periodStart + watermarkDays * 86400000).toISOString()]);
      const settings = (await db.query<{start_at: string; watermark: string | null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
      const covered = {start: Date.parse(settings.start_at), end: settings.watermark ? Date.parse(settings.watermark) : NaN};

      const queries: {scope: AuditScope; base: AuditDashboardFilter}[] = [{scope: {...scope}, base: {}}];
      const narrowed = dashboardScope(scope, filter);
      if (narrowed) queries.push({scope: narrowed, base: baseFilter(filter)});

      for (const {scope: queryScope, base} of queries) {
        const {dimension, scenario} = filter;
        const query: ConstructorParameters<typeof DashboardAccumulator> = [dimension, scenario, base];
        const rows = await legacyRows(db, queryScope, 'ASC');
        const legacy = await store.legacyDashboard(queryScope, period, dimension, scenario, base);
        const whole = accumulate(rows, query).output(period, covered);

        // Same summary, same key and array order as the legacy loop.
        assert.deepStrictEqual(whole, legacy);
        assert.equal(JSON.stringify(whole), JSON.stringify(legacy));
        // The new path adds unprojected_count (checked by security-audit-dashboard-summary-sql.test.ts); everything else is identical.
        const {unprojected_count: _unprojected, ...current} = await store.dashboard(queryScope, period, dimension, scenario, base);
        assert.equal(JSON.stringify(current), JSON.stringify(legacy));

        // Contiguous split in (request_time, id) order: byte-identical, including the by_risk key order.
        const cut = cutSeed % (rows.length + 1);
        const head = accumulate(rows.slice(0, cut), query), tail = accumulate(rows.slice(cut), query);
        assert.equal(JSON.stringify(merged(head, tail).output(period, covered)), JSON.stringify(legacy), 'contiguous split at ' + cut);

        // Arbitrary partition (and the reverse merge direction): equal values; only the first-seen key order of by_risk may differ.
        const left = rows.filter((_, index) => mask[index % Math.max(mask.length, 1)] === true), right = rows.filter((_, index) => mask[index % Math.max(mask.length, 1)] !== true);
        assert.deepStrictEqual(merged(accumulate(left, query), accumulate(right, query)).output(period, covered), whole, 'mask split');
        assert.deepStrictEqual(merged(accumulate(right, query), accumulate(left, query)).output(period, covered), whole, 'reversed mask split');

        seen.queries++;
        if (whole.total > 0) seen.total++;
        if (whole.risk_count > 0) seen.risk++;
        if (whole.observed_start !== null) seen.observed++;
        if (whole.unique_user_count > 0) seen.users++;
      }
      seen.runs++;
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass.
    assert.ok(seen.total > 0 && seen.risk > 0 && seen.observed > 0 && seen.users > 0, 'coverage too low: ' + JSON.stringify(seen));
  });
});

test('matchesDashboardRecord keeps the ids that legacyDashboardRecords returns, in order', async () => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const seen = {runs: 0, queries: 0, matched: 0, empty: 0};
    await fc.assert(fc.asyncProperty(auditDataset(), auditDashboardQuery, async (dataset, {scope, filter}) => {
      await truncate(db, auditRecordTables);
      await insertAuditRecords(db, dataset.rows);

      const queries: {scope: AuditScope; filter: AuditDashboardRecordFilter}[] = [{scope: {...scope}, filter: {...filter, tenant_id: undefined, audit_source: undefined, model_id: undefined, model_version: undefined, policy_ref: undefined, policy_version: undefined}}];
      const narrowed = dashboardScope(scope, filter);
      if (narrowed) queries.push({scope: narrowed, filter});

      for (const query of queries) {
        const rows = await legacyRows(db, query.scope, 'DESC');
        const projection = new DashboardEvidenceProjection();
        const ids = rows.filter(row => matchesDashboardRecord(row, query.filter, projection)).map(row => row.id);
        const legacy = await store.legacyDashboardRecords(query.scope, period, query.filter, rows.length + 1);
        assert.deepStrictEqual(ids, legacy.items.map(item => item.id));
        assert.equal(ids.length, legacy.total);
        // The new path adds unprojected_count (checked by security-audit-dashboard-records-sql.test.ts); everything else is identical.
        const {unprojected_count: _unprojected, ...current} = await store.dashboardRecords(query.scope, period, query.filter);
        assert.deepStrictEqual(current, await store.legacyDashboardRecords(query.scope, period, query.filter));
        seen.queries++;
        if (ids.length > 0) seen.matched++; else seen.empty++;
      }
      seen.runs++;
    }), propertyRuns);
    assert.equal(seen.runs, propertyRuns.numRuns);
    assert.ok(seen.matched > 0 && seen.empty > 0, 'coverage too low: ' + JSON.stringify(seen));
  });
});
