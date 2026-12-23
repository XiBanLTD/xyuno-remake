/**
 * Tracks the audit dashboard requests (summary, detail and export) of this process, so the projector can tell whether anyone is
 * looking at the dashboard. The start of the process counts as the end of the latest request.
 */
export class DashboardActivity {
  private active = 0;
  private lastEnd: number;
  constructor(private readonly now: () => number = Date.now) {
    this.lastEnd = now();
  }
  /** Counts `run` as an in-flight request until it settles, whatever the outcome. */
  async track<T>(run: () => Promise<T>): Promise<T> {
    this.active++;
    try {
      return await run();
    } finally {
      this.active--;
      this.lastEnd = this.now();
    }
  }
  /** True when no request is in flight and the latest one ended more than `seconds` seconds ago. */
  idle(seconds: number): boolean {
    return this.active === 0 && this.now() - this.lastEnd > seconds * 1000;
  }
}
