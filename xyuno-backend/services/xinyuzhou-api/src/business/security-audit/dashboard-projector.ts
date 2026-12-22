import type {DashboardIndexStore} from '../ports/dashboard-index.js';
/** Queue items per batch and batches per trigger: at most 2,000 records per trigger, one trigger per second. */
export const PROJECTOR_BATCH_SIZE = 1000;
export const PROJECTOR_MAX_BATCHES = 2;
/** Records scanned per trigger while a projector version upgrade is being backfilled. */
export const PROJECTOR_BACKFILL_CHUNK = 5000;
export interface DashboardProjectorRun {
  batches: number;
  claimed: number;
  written: number;
}
/** Keeps security_audit_dashboard_index current with the audit records. The caller schedules tick() and prevents re-entry. */
export class DashboardProjector {
  constructor(private readonly store: DashboardIndexStore) {}
  async tick(): Promise<DashboardProjectorRun> {
    await this.store.backfill(PROJECTOR_BACKFILL_CHUNK);
    const run: DashboardProjectorRun = {batches: 0, claimed: 0, written: 0};
    while (run.batches < PROJECTOR_MAX_BATCHES) {
      const batch = await this.store.projectBatch(PROJECTOR_BATCH_SIZE);
      run.batches++;
      run.claimed += batch.claimed;
      run.written += batch.written;
      if (batch.claimed < PROJECTOR_BATCH_SIZE) break;
    }
    return run;
  }
}
