import type {DashboardIndexStore} from '../ports/dashboard-index.js';
import type {DashboardActivity} from './dashboard-activity.js';
/** Queue items per batch. */
export const PROJECTOR_BATCH_SIZE = 1000;
/** Records per trigger while someone is using the dashboard (and the default when no budget is given). */
export const PROJECTOR_BUSY_MAX_RECORDS = 2000;
/** Records scanned per trigger while a projector version upgrade is being backfilled. */
export const PROJECTOR_BACKFILL_CHUNK = 5000;
export interface DashboardProjectorBudget {
  /** Upper bound on the records claimed by one trigger; the last batch is shortened to fit. */
  maxRecords: number;
  /** Asked before every batch except the first: false ends the trigger after the batch that is already done. */
  keepGoing: () => boolean;
}
export interface DashboardProjectorRun {
  batches: number;
  claimed: number;
  written: number;
}
/**
 * Budget of one trigger. With nobody on the dashboard for more than `idleSeconds`, the trigger may take `idleMax` records and
 * stops as soon as a dashboard request shows up; otherwise it takes 2,000 and never stops early.
 */
export function projectorBudget(activity: DashboardActivity, idleSeconds: number, idleMax: number): DashboardProjectorBudget {
  const idle = activity.idle(idleSeconds);
  return {
    maxRecords: idle ? idleMax : PROJECTOR_BUSY_MAX_RECORDS,
    keepGoing: () => !idle || activity.idle(idleSeconds),
  };
}
/** Keeps security_audit_dashboard_index current with the audit records. The caller schedules tick() and prevents re-entry. */
export class DashboardProjector {
  constructor(private readonly store: DashboardIndexStore) {}
  async tick(budget: DashboardProjectorBudget = {maxRecords: PROJECTOR_BUSY_MAX_RECORDS, keepGoing: () => true}): Promise<DashboardProjectorRun> {
    const run: DashboardProjectorRun = {batches: 0, claimed: 0, written: 0};
    // The first step of a trigger backfills as before; later steps backfill only after a batch that left the queue empty, and the
    // store adds nothing while the queue holds a full chunk, so a backfill never piles up behind the queue it is draining.
    let queueShort = true, backfillComplete = false;
    while (run.claimed < budget.maxRecords && (run.batches === 0 || budget.keepGoing())) {
      if (queueShort) backfillComplete = (await this.store.backfill(PROJECTOR_BACKFILL_CHUNK)).complete;
      const limit = Math.min(PROJECTOR_BATCH_SIZE, budget.maxRecords - run.claimed);
      const batch = await this.store.projectBatch(limit);
      run.batches++;
      run.claimed += batch.claimed;
      run.written += batch.written;
      queueShort = batch.claimed < limit;
      // Nothing claimed: one backfill page per trigger is all the scanning there is to do. Queue drained and nothing left to backfill: done.
      if (batch.claimed === 0 || (queueShort && backfillComplete)) break;
    }
    return run;
  }
}
