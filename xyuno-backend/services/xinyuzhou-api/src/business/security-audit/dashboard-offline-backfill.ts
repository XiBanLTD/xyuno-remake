import {setTimeout as delay} from 'node:timers/promises';
import type {DashboardIndexPages, DashboardMaintenanceStatus, DashboardMaintenanceStore} from '../ports/dashboard-maintenance.js';
import type {DashboardRollup} from './dashboard-rollup.js';
import {PROJECTOR_BACKFILL_CHUNK, PROJECTOR_BATCH_SIZE} from './dashboard-projector.js';
/** Projected records between two progress lines. */
export const OFFLINE_PROGRESS_EVERY = 50000;
/** Pause when a pass scanned nothing and wrote nothing (queue items held by an open transaction): the only wait in the loop. */
const IDLE_PAUSE_MS = 100;
export interface OfflineBackfillTotals {
  scanned: number;
  enqueued: number;
  projected: number;
}
export interface OfflineBackfillSummary extends OfflineBackfillTotals {
  rollup_hours: number;
  duration_ms: number;
}
/** The run stopped at a transaction boundary because the process was asked to stop; the stored cursor is where a rerun continues. */
export class OfflineBackfillInterrupted extends Error {
  constructor(readonly totals: OfflineBackfillTotals) { super('Offline backfill interrupted'); }
}
export interface OfflineBackfillOptions {
  /** One JSON line per call. */
  log: (line: Record<string, unknown>) => void;
  /** True once a stop was requested; checked after every store call. */
  stopped?: () => boolean;
  now?: () => number;
  /** Defaults to the online projector's page and batch sizes. */
  chunk?: number;
  batchSize?: number;
  progressEvery?: number;
}
/**
 * Runs the projector's backfill and projection steps back to back without a rate limit, then builds every Rollup_Hour that can be built
 * (requirement 14, design C19). It uses the same store calls as the online projector, so concurrent runs claim distinct queue items
 * and a rerun continues from the cursor committed with the last page.
 */
export class DashboardOfflineBackfill {
  private readonly now: () => number;
  private readonly chunk: number;
  private readonly batchSize: number;
  private readonly progressEvery: number;
  constructor(
    private readonly index: DashboardIndexPages,
    private readonly maintenance: DashboardMaintenanceStore,
    private readonly rollup: Pick<DashboardRollup, 'buildNext'>,
    private readonly options: OfflineBackfillOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.chunk = options.chunk ?? PROJECTOR_BACKFILL_CHUNK;
    this.batchSize = options.batchSize ?? PROJECTOR_BATCH_SIZE;
    this.progressEvery = options.progressEvery ?? OFFLINE_PROGRESS_EVERY;
  }
  status(): Promise<DashboardMaintenanceStatus> {
    return this.maintenance.status();
  }
  /** Throws, before anything is written, when the stored versions are newer than this code (requirement 14.6). */
  async run(): Promise<OfflineBackfillSummary> {
    const before = await this.maintenance.status();
    if (before.projector_version > before.code_projector_version || before.backfill_target > before.code_projector_version)
      throw new Error(`Dashboard projector state is newer than this code (completed ${before.projector_version}, target ${before.backfill_target}, code ${before.code_projector_version}); run the newer release`);
    const started = this.now();
    const totals: OfflineBackfillTotals = {scanned: 0, enqueued: 0, projected: 0};
    const mark = {at: started, projected: 0};
    // Checked after every store call, once its result is counted: the call that was running has committed, nothing else starts.
    const checkStop = () => {
      if (this.options.stopped?.()) throw new OfflineBackfillInterrupted({...totals});
    };
    for (;;) {
      const page = await this.index.backfillPage(this.chunk);
      totals.scanned += page.scanned;
      totals.enqueued += page.enqueued;
      checkStop();
      let wrote = 0;
      for (;;) {
        const batch = await this.index.projectBatch(this.batchSize);
        wrote += batch.written;
        totals.projected += batch.written;
        checkStop();
        await this.progress(totals, mark);
        if (batch.claimed < this.batchSize || batch.written === 0) break;
      }
      const queueEmpty = page.complete && await this.maintenance.queueEmpty();
      checkStop();
      if (queueEmpty) break;
      if (page.scanned === 0 && wrote === 0) {
        await delay(IDLE_PAUSE_MS);
        checkStop();
      }
    }
    let rollupHours = 0;
    while (await this.rollup.buildNext()) {
      rollupHours++;
      checkStop();
    }
    const summary = {...totals, rollup_hours: rollupHours, duration_ms: this.now() - started};
    this.options.log({event: 'audit_dashboard_backfill_done', ...summary});
    return summary;
  }
  private async progress(totals: OfflineBackfillTotals, mark: {at: number; projected: number}) {
    if (Math.floor(totals.projected / this.progressEvery) === Math.floor(mark.projected / this.progressEvery)) return;
    const at = this.now();
    const seconds = Math.max((at - mark.at) / 1000, 0.001);
    const {covered_from} = await this.maintenance.status();
    this.options.log({
      event: 'audit_dashboard_backfill_progress', scanned: totals.scanned, enqueued: totals.enqueued, projected: totals.projected,
      covered_from, rate_per_s: Math.round((totals.projected - mark.projected) / seconds),
    });
    mark.at = at;
    mark.projected = totals.projected;
  }
}
