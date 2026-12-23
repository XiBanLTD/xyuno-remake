import type {DashboardRollupStore} from '../ports/dashboard-rollup.js';
export interface DashboardRollupRun {
  /** Hours recomputed by this run. */
  built: number;
}
export interface DashboardRollupClocks {
  /** Wall clock, for the "ended at least two minutes ago" rule. */
  now?: () => Date;
  /** Monotonic milliseconds, for the time budget of run(). */
  elapsed?: () => number;
}
/** Keeps the hourly pre-aggregation of the dashboard summary current. The caller schedules run() and prevents re-entry. */
export class DashboardRollup {
  private readonly now: () => Date;
  private readonly elapsed: () => number;
  constructor(private readonly store: DashboardRollupStore, clocks: DashboardRollupClocks = {}) {
    this.now = clocks.now ?? (() => new Date());
    this.elapsed = clocks.elapsed ?? (() => performance.now());
  }
  /** Recomputes one hour; false when there was nothing to recompute (or the candidate was passed over). */
  async buildNext(): Promise<boolean> {
    return (await this.store.buildNext(this.now())).outcome === 'built';
  }
  /**
   * Recomputes hours from the newest, at least one when there is a candidate; no new hour is started once `budgetMs` milliseconds
   * have passed since the run began. `Infinity` runs until nothing is left (the offline backfill).
   */
  async run(budgetMs: number): Promise<DashboardRollupRun> {
    const started = this.elapsed();
    const run: DashboardRollupRun = {built: 0};
    do {
      if (!await this.buildNext()) break;
      run.built++;
    } while (this.elapsed() - started <= budgetMs);
    return run;
  }
}
