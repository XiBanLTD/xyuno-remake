import type {DashboardBackfillResult, DashboardBatchResult} from './dashboard-index.js';
export interface DashboardBackfillPage extends DashboardBackfillResult {
  /** Audit records the page read (0 when the step did nothing). */
  scanned: number;
}
/** The projector steps the offline backfill repeats: DashboardIndexStore.backfill() with the scanned count, and projectBatch(). */
export interface DashboardIndexPages {
  backfillPage(limit: number): Promise<DashboardBackfillPage>;
  projectBatch(limit: number): Promise<DashboardBatchResult>;
}
export interface DashboardMaintenanceStatus {
  /** Versions this code projects and aggregates with. */
  code_projector_version: number;
  code_rollup_version: number;
  /** Stored Projector_State: completed version, backfill target, and the cursor and covered_from (UTC ISO text) of a running backfill. */
  projector_version: number;
  backfill_target: number;
  cursor_time: string | null;
  cursor_id: string | null;
  covered_from: string | null;
  /** Audit records waiting for projection. */
  queue_length: number;
  /** Rollup_Hours with a change-log entry (including hours never built), and built hours with other versions and no entry. */
  rollup_hours_dirty: number;
  rollup_hours_stale: number;
  rollup_hours_built: number;
}
/** Reads for the offline backfill command; nothing here writes. */
export interface DashboardMaintenanceStore {
  status(): Promise<DashboardMaintenanceStatus>;
  queueEmpty(): Promise<boolean>;
}
