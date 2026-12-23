import type {DashboardRollupStore} from '../ports/dashboard-rollup.js';
import type {DashboardActivity} from './dashboard-activity.js';
/** Time budget of one rollup run while someone is using the dashboard, and the default. */
export const ROLLUP_BUSY_BUDGET_MS = 1000;
/** Time budget of one rollup run while nobody has used the dashboard for the idle period (Idle_Boost). */
export const ROLLUP_IDLE_BUDGET_MS = 10000;
/** Budget of one trigger: ten seconds when the dashboard is idle (same test as the projector's idle boost), one second otherwise. */
export function rollupBudgetMs(activity: DashboardActivity, idleSeconds: number): number {
  return activity.idle(idleSeconds) ? ROLLUP_IDLE_BUDGET_MS : ROLLUP_BUSY_BUDGET_MS;
}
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
  async run(budgetMs: number = ROLLUP_BUSY_BUDGET_MS): Promise<DashboardRollupRun> {
    const started = this.elapsed();
    const run: DashboardRollupRun = {built: 0};
    do {
      if (!await this.buildNext()) break;
      run.built++;
    } while (this.elapsed() - started <= budgetMs);
    return run;
  }
}
