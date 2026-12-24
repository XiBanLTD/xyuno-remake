import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import * as fc from 'fast-check';
import type {Database} from '../../src/data/database.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {PgDashboardIndexStore} from '../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION} from '../../src/data/security-audit/dashboard-index.js';
import type {AuditDashboardFilter, AuditDashboardRecordFilter, AuditPeriod, AuditScope} from '../../src/business/ports/security-audit.js';
import {auditDashboardQuery, auditDataset, insertAuditRecords, type AuditDataset} from './generators/audit-records.js';
import {applyMix, dashboardPeriod, densify, expectedUnprojected, loadWithProjectionStates, narrowScope, projectionMix} from './helpers/dashboard-projection.js';
import {propertyRuns, withCaseDatabase} from './helpers/property.js';
const baseKeys = ['tenant_id', 'audit_source', 'model_id', 'model_version', 'policy_ref', 'policy_version'] as const;
const withoutBase = (filter: AuditDashboardRecordFilter): AuditDashboardRecordFilter => Object.fromEntries(Object.entries(filter).filter(([key]) => !(baseKeys as readonly string[]).includes(key))) as unknown as AuditDashboardRecordFilter;
const baseOf = (filter: AuditDashboardRecordFilter): AuditDashboardFilter => Object.fromEntries(baseKeys.filter(key => filter[key] !== undefined).map(key => [key, filter[key]]));
type Op = {kind: 'backfill'} | {kind: 'project'; count: number} | {kind: 'insert'} | {kind: 'update'; pick: number; risk: string};
const ops: fc.Arbitrary<Op> = fc.oneof(
  {weight: 6, arbitrary: fc.constant<Op>({kind: 'backfill'})},
  {weight: 3, arbitrary: fc.constantFrom(1, 3, 10, 1000).map((count): Op => ({kind: 'project', count}))},
  {weight: 2, arbitrary: fc.constant<Op>({kind: 'insert'})},
  {weight: 2, arbitrary: fc.record({pick: fc.nat(), risk: fc.constantFrom('R0', 'R1', 'R3', 'R4', 'high', 'none')}).map(({pick, risk}): Op => ({kind: 'update', pick, risk}))},
);
/** Where the period starts, relative to Coverage_Watermark: well before, just before, equal, just after, well after. */
const startShift = fc.constantFrom(-86400000, -1, 0, 1, 86400000);
interface State {projector_version: number; backfill_target: number; covered_ms: number | null}
const readState = async (db: Database) => {
  const row = (await db.query<{projector_version: number; backfill_target: number; covered_ms: string | null}>(
    `SELECT projector_version,backfill_target,(extract(epoch FROM covered_from)*1000)::text covered_ms FROM business_archive.security_audit_dashboard_state`)).rows[0];
  return {projector_version: row.projector_version, backfill_target: row.backfill_target, covered_ms: row.covered_ms === null ? null : Number(row.covered_ms)} satisfies State;
};
/**
 * Records outside the invariant: no current index row and not queued, among those the state claims to cover (completed: all of them;
 * backfill of this version running: request_time later than covered_from; otherwise nothing is claimed).
 */
async function uncoveredRecords(db: Database, state: State) {
  const completed = state.projector_version === PROJECTOR_VERSION;
  if (!completed && !(state.backfill_target === PROJECTOR_VERSION && state.covered_ms !== null)) return [];
  return (await db.query<{id: string}>(
    `SELECT r.id FROM business_archive.security_audit_records r
     LEFT JOIN business_archive.security_audit_dashboard_index i ON i.record_id=r.id AND i.revision=r.dashboard_revision AND i.projector_version=$1
     WHERE i.record_id IS NULL AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue q WHERE q.record_id=r.id)
      AND ($2::boolean OR r.request_time>to_timestamp($3::double precision/1000))
     ORDER BY r.id`, [PROJECTOR_VERSION, completed, state.covered_ms ?? 0])).rows.map(row => row.id);
}
/** What the legacy path reports as unprojected: the queued records in the period and scope (a lower bound while the backfill is running). */
const queuedInScope = async (db: Database, scope: AuditScope, period: AuditPeriod) => Number((await db.query<{n: string}>(
  `SELECT count(*) n FROM business_archive.security_audit_dashboard_queue q JOIN business_archive.security_audit_records r ON r.id=q.record_id
   WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
    AND COALESCE(r.raw->>'excluded_test_data','false')<>'true' AND r.request_time>=$1::timestamptz AND r.request_time<$2::timestamptz
    AND ($3 OR r.tenant_id=$4) AND ($5 OR r.risk_level IS DISTINCT FROM 'R4')`,
  [period.start_at, period.end_at, scope.superadmin, scope.tenant_id ?? null, scope.include_risk_profile === true])).rows[0].n);
/** A database that holds records from before the queue existed: some with current index rows, some without, none queued, nothing backfilled. */
async function loadBeforeBackfill(db: Database, dataset: AuditDataset) {
  await loadWithProjectionStates(db, dataset);
  await db.query('DELETE FROM business_archive.security_audit_dashboard_queue');
  await db.query(`UPDATE business_archive.security_audit_dashboard_state
    SET projector_version=0,backfill_target=0,backfill_cursor_time=NULL,backfill_cursor_id=NULL,covered_from=NULL WHERE singleton`);
}
// Feature: capacity-remediation, Property 16: 水位分段查询与旧路径等价
test('Property 16: reads split at Coverage_Watermark equal the legacy path, and records later than the watermark are never missing from the queue', {timeout: 600_000}, async t => {
  await withCaseDatabase(async db => {
    const store = new PgAuditStore(db);
    const indexStore = new PgDashboardIndexStore(db);
    const seen = {
      runs: 0, queries: 0, newPath: 0, legacyPath: 0, completed: 0, partial: 0, noWatermark: 0, before: 0, equal: 0, after: 0,
      invariantChecks: 0, newWithUnprojected: 0, newNonEmpty: 0, legacyNonEmpty: 0, tenantBound: 0,
    };
    const arbitrary = fc.tuple(
      auditDataset({minLength: 20, maxLength: 80}).map(densify), projectionMix, fc.nat(), auditDataset({minLength: 10, maxLength: 10, idPrefix: 'late-'}),
      fc.integer({min: 3, max: 30}), fc.array(ops, {maxLength: 40}), startShift, auditDashboardQuery,
    );
    await fc.assert(fc.asyncProperty(arbitrary, async ([generated, mix, salt, extra, pageSize, sequence, shift, {scope, filter}]) => {
      const dataset = applyMix(generated, mix, salt);
      await loadBeforeBackfill(db, dataset);
      const ids = dataset.rows.map(row => row.id);
      const later = extra.rows.map(row => ({...row, reconciled_to: null}));
      for (const op of sequence) {
        if (op.kind === 'backfill') await indexStore.backfill(pageSize);
        else if (op.kind === 'project') await indexStore.projectBatch(op.count);
        else if (op.kind === 'insert') {
          const row = later.shift();
          if (row) {
            await insertAuditRecords(db, [row]);
            ids.push(row.id);
          }
        } else await db.query('UPDATE business_archive.security_audit_records SET risk_level=$2 WHERE id=$1', [ids[op.pick % ids.length], op.risk]);
        // At any moment: the records the state claims to cover are either projected at the current revision or queued.
        assert.deepStrictEqual(await uncoveredRecords(db, await readState(db)), [], `queue invariant after ${JSON.stringify(op)}`);
        seen.invariantChecks++;
      }
      const state = await readState(db);
      const completed = state.projector_version === PROJECTOR_VERSION;
      // Period starts at the watermark shifted by the generated amount; without a watermark it is the default period.
      const startMs = state.covered_ms !== null ? state.covered_ms + shift : Date.parse(dashboardPeriod.start_at);
      const period: AuditPeriod = {
        ...dashboardPeriod, start_at: new Date(startMs).toISOString(), end_at: new Date(startMs + dashboardPeriod.days * 86400000).toISOString(),
      };
      const servedByIndex = completed || (state.backfill_target === PROJECTOR_VERSION && state.covered_ms !== null && startMs > state.covered_ms);
      if (completed) seen.completed++;
      else if (state.covered_ms === null) seen.noWatermark++;
      else {
        seen.partial++;
        if (shift < 0 || startMs === state.covered_ms) seen[shift === 0 ? 'equal' : 'before']++;
        else seen.after++;
      }

      const queries: {scope: AuditScope; filter: AuditDashboardRecordFilter}[] = [{scope: {...scope}, filter: withoutBase(filter)}];
      const narrowed = narrowScope(scope, baseOf(filter));
      if (narrowed) queries.push({scope: narrowed, filter});
      queries.push({scope: {...scope}, filter: {dimension: 'all', scenario: 'all', metric: 'total', page: 1, page_size: 50}});
      const warn = mock.method(console, 'warn', () => undefined);
      try {
        for (const {scope: queryScope, filter: query} of queries) {
          const where = JSON.stringify({scope: queryScope, filter: query, state, period, shift});
          warn.mock.resetCalls();
          const legacySummary = await store.legacyDashboard(queryScope, period, query.dimension, query.scenario, baseOf(query));
          const {unprojected_count: summaryUnprojected, ...summary} = await store.dashboard(queryScope, period, query.dimension, query.scenario, baseOf(query));
          const legacyDetail = await store.legacyDashboardRecords(queryScope, period, query);
          const {unprojected_count: detailUnprojected, ...detail} = await store.dashboardRecords(queryScope, period, query);
          const legacyExport = await store.legacyDashboardRecords(queryScope, period, query, 100000);
          const {unprojected_count: _exportUnprojected, ...exported} = await store.dashboardRecords(queryScope, period, query, 100000);
          assert.deepStrictEqual(summary, legacySummary, 'dashboard ' + where);
          assert.equal(JSON.stringify(summary), JSON.stringify(legacySummary), 'dashboard (serialized) ' + where);
          assert.deepStrictEqual(detail, legacyDetail, 'dashboardRecords ' + where);
          assert.equal(JSON.stringify(detail), JSON.stringify(legacyDetail), 'dashboardRecords (serialized) ' + where);
          const {unprojected_count: _legacyExportCount, ...legacyExported} = legacyExport as typeof legacyExport & {unprojected_count?: number};
          assert.deepStrictEqual(exported, legacyExported, 'export ' + where);
          assert.equal(JSON.stringify(exported), JSON.stringify(legacyExported), 'export (serialized) ' + where);
          const logs = warn.mock.calls.map(call => JSON.parse(call.arguments[0] as string));
          if (servedByIndex) {
            // The index path reports every in-period record that has no current projection (all of them are queued, by the invariant).
            const expected = await expectedUnprojected(db, queryScope, period);
            assert.equal(summaryUnprojected, expected, 'dashboard unprojected_count ' + where);
            assert.equal(detailUnprojected, expected, 'dashboardRecords unprojected_count ' + where);
            assert.deepStrictEqual(logs, [], 'no fallback log ' + where);
            seen.newPath++;
            if (expected > 0) seen.newWithUnprojected++;
            if (legacyDetail.total > 0) seen.newNonEmpty++;
          } else {
            // The legacy path reports the queued records in scope: a lower bound while the backfill has not reached the period.
            const queued = await queuedInScope(db, queryScope, period);
            assert.equal(summaryUnprojected, queued, 'dashboard unprojected_count ' + where);
            assert.equal(detailUnprojected, queued, 'dashboardRecords unprojected_count ' + where);
            assert.deepStrictEqual(logs, Array(3).fill({event: 'dashboard_index_fallback', reason: 'projector_version', unprojected: queued}), 'fallback logs ' + where);
            seen.legacyPath++;
            if (legacyDetail.total > 0) seen.legacyNonEmpty++;
          }
          seen.queries++;
          if (!queryScope.superadmin) seen.tenantBound++;
        }
      } finally {
        warn.mock.restore();
      }
      seen.runs++;
    }), propertyRuns);
    t.diagnostic(JSON.stringify(seen));
    assert.equal(seen.runs, propertyRuns.numRuns);
    // Guards against a vacuous pass: finished and running backfills, a period before, at and after the watermark, both paths with results.
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `no ${name} in the generated data: ${JSON.stringify(seen)}`);
  });
});
