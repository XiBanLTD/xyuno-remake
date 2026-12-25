import type {Database} from '../database.js';
import type {DashboardMaintenanceStatus, DashboardMaintenanceStore} from '../../business/ports/dashboard-maintenance.js';
import {PROJECTOR_VERSION, ROLLUP_VERSION, USER_ROLLUP_VERSION} from './dashboard-index.js';
/** UTC ISO text with microseconds, so a cursor read here is exactly the value the backfill stored. */
const utcText = (column: string) => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Read-only view of the projector state, queue and hourly pre-aggregation for the offline backfill command. */
export class PgDashboardMaintenanceStore implements DashboardMaintenanceStore {
  constructor(private readonly db: Database) {}
  async status(): Promise<DashboardMaintenanceStatus> {
    return this.db.transaction(async client => {
      const state = (await client.query<{projector_version: number; backfill_target: number; cursor_time: string | null; cursor_id: string | null; covered_from: string | null}>(
        `SELECT projector_version,backfill_target,${utcText('backfill_cursor_time')} cursor_time,backfill_cursor_id cursor_id,${utcText('covered_from')} covered_from
         FROM business_archive.security_audit_dashboard_state WHERE singleton`)).rows[0];
      const counts = (await client.query<{queue: string; dirty: string; stale: string; built: string}>(
        `SELECT (SELECT count(*) FROM business_archive.security_audit_dashboard_queue) queue,
                (SELECT count(DISTINCT hour) FROM business_archive.security_audit_dashboard_rollup_dirty) dirty,
                (SELECT count(*) FROM business_archive.security_audit_dashboard_rollup_hours h
                  WHERE (h.rollup_version<>$1 OR h.projector_version<>$2 OR h.users_rollup_version<>$3)
                   AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_rollup_dirty d WHERE d.hour=h.hour)) stale,
                (SELECT count(*) FROM business_archive.security_audit_dashboard_rollup_hours) built`,
        [ROLLUP_VERSION, PROJECTOR_VERSION, USER_ROLLUP_VERSION])).rows[0];
      return {
        code_projector_version: PROJECTOR_VERSION, code_rollup_version: ROLLUP_VERSION, ...state,
        queue_length: Number(counts.queue), rollup_hours_dirty: Number(counts.dirty),
        rollup_hours_stale: Number(counts.stale), rollup_hours_built: Number(counts.built),
      };
    }, {readOnlySnapshot: true});
  }
  async queueEmpty(): Promise<boolean> {
    return !(await this.db.query<{queued: boolean}>(
      'SELECT EXISTS (SELECT 1 FROM business_archive.security_audit_dashboard_queue) queued')).rows[0].queued;
  }
}
