import * as fc from 'fast-check';
import type {Database} from '../../../src/data/database.js';
import {PgDashboardIndexStore} from '../../../src/data/security-audit/dashboard-index-store.js';
import {PROJECTOR_VERSION} from '../../../src/data/security-audit/dashboard-index.js';
import type {AuditDashboardFilter, AuditPeriod, AuditScope} from '../../../src/business/ports/security-audit.js';
import {auditRecordTables, defaultAuditPeriod, insertAuditRecords, projectionStates, type AuditDataset, type ProjectionState} from '../generators/audit-records.js';
import {truncate} from './property.js';

/** Shared by the generated dashboard properties (capacity-remediation Properties 2 and 3): projection-state mixing and the independent unprojected count. */
const periodStart = Date.parse(defaultAuditPeriod.start_at);
export const dashboardPeriod: AuditPeriod = {
  days: defaultAuditPeriod.days, time_zone: 'Asia/Shanghai', grain: 'day', counting_unit: 'scan_record',
  start_at: new Date(periodStart).toISOString(), end_at: new Date(periodStart + defaultAuditPeriod.days * 86400000).toISOString(),
};

/** Mirrors SecurityAudit.dashboardScope: a tenant filter narrows the scope, and a tenant-bound actor may not read another tenant (undefined = permission_denied). */
export function narrowScope(scope: AuditScope, filter: AuditDashboardFilter): AuditScope | undefined {
  if (!filter.tenant_id) return {...scope};
  if (!scope.superadmin && scope.tenant_id !== filter.tenant_id) return undefined;
  return {...scope, tenant_id: filter.tenant_id, superadmin: false};
}

/** The generator hides about seven in eight rows (reconciled_to set); keep one in six of the marks so enough rows stay visible. */
export const densify = (dataset: AuditDataset): AuditDataset => ({...dataset, rows: dataset.rows.map((row, index) => ({...row, reconciled_to: index % 6 === 0 ? row.reconciled_to : null}))});

/** Relative weights of the projection states, in `projectionStates` order. Zero weights give datasets without that state. */
export const projectionMix: fc.Arbitrary<number[]> = fc.tuple(...projectionStates.map(() => fc.constantFrom(0, 0, 1, 2, 5, 12)))
  .filter(weights => weights.some(weight => weight > 0));

/** Re-marks every row by a hash of its id and the salt, so the share of each state follows the weights. */
export function applyMix(dataset: AuditDataset, weights: readonly number[], salt: number): AuditDataset {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const projection_states = Object.fromEntries(dataset.rows.map(row => {
    let hash = 2166136261 ^ salt;
    for (let index = 0; index < row.id.length; index++) hash = Math.imul(hash ^ row.id.charCodeAt(index), 16777619) >>> 0;
    let roll = hash % total, state = 0;
    while (roll >= weights[state]) roll -= weights[state++];
    return [row.id, projectionStates[state]];
  })) as Record<string, ProjectionState>;
  return {...dataset, projection_states};
}

export const dashboardTables = [...auditRecordTables, 'risk_reviews', 'security_audit_dashboard_index', 'security_audit_dashboard_queue', 'security_audit_dashboard_projection'] as const;

export async function projectAll(db: Database) {
  const store = new PgDashboardIndexStore(db);
  for (let guard = 0; guard < 1000; guard++) if (!(await store.projectBatch(1000)).claimed) return;
  throw new Error('projection queue did not drain');
}

/** The state after a finished backfill: reads trust the queue invariant (every record without a current index row is queued). */
export async function markProjectorCurrent(db: Database) {
  await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_cursor=NULL WHERE singleton', [PROJECTOR_VERSION]);
}

/** Puts records back into the pending queue, as the trigger and the backfill do for every record whose index row is missing or out of date. */
export async function enqueueRecords(db: Database, ids: readonly string[]) {
  if (ids.length) await db.query('INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [ids]);
}

/** Stale rows get wrong values in other columns: if one were read as projected, the result would differ from the legacy path. */
const poison = `visible=NOT visible,r4=NOT r4,risk=NOT risk,tenant_id='stale-tenant',source=CASE source WHEN 'cloud' THEN 'card' ELSE 'cloud' END,request_time=request_time+interval '3 days'`;

/** Empties the tables, inserts the rows, projects all of them, then breaks the index rows according to the marks. */
export async function loadWithProjectionStates(db: Database, dataset: AuditDataset) {
  await truncate(db, dashboardTables);
  await insertAuditRecords(db, dataset.rows);
  await markProjectorCurrent(db);
  await projectAll(db);
  const ids = (mark: ProjectionState) => Object.entries(dataset.projection_states).filter(([, value]) => value === mark).map(([id]) => id);
  await db.query('DELETE FROM business_archive.security_audit_dashboard_index WHERE record_id=ANY($1::text[])', [ids('unprojected')]);
  await db.query(`UPDATE business_archive.security_audit_dashboard_index SET revision=revision-1,${poison} WHERE record_id=ANY($1::text[])`, [ids('stale_revision')]);
  await db.query(`UPDATE business_archive.security_audit_dashboard_index SET projector_version=${PROJECTOR_VERSION - 1},${poison} WHERE record_id=ANY($1::text[])`, [ids('stale_version')]);
  // In the running system a record without a current index row is always queued (trigger or backfill); the poisoned rows model that state.
  await enqueueRecords(db, [...ids('unprojected'), ...ids('stale_revision'), ...ids('stale_version')]);
  await markProjectorCurrent(db);
}

/** Independent of the implementation: LEFT JOIN instead of NOT EXISTS, no index-side filters. Counts records without a current index row in the period and scope. */
export async function expectedUnprojected(db: Database, scope: AuditScope, period: AuditPeriod = dashboardPeriod) {
  return Number((await db.query<{n: string}>(`
    SELECT count(*) n FROM business_archive.security_audit_records r
    LEFT JOIN business_archive.security_audit_dashboard_index i ON i.record_id=r.id AND i.revision=r.dashboard_revision AND i.projector_version=$6
    WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage')
     AND COALESCE(r.raw->>'excluded_test_data','false')<>'true'
     AND r.request_time>=$1::timestamptz AND r.request_time<$2::timestamptz AND ($3 OR r.tenant_id=$4) AND ($5 OR r.risk_level IS DISTINCT FROM 'R4')
     AND i.record_id IS NULL`,
    [period.start_at, period.end_at, scope.superadmin, scope.tenant_id ?? null, scope.include_risk_profile === true, PROJECTOR_VERSION])).rows[0].n);
}
