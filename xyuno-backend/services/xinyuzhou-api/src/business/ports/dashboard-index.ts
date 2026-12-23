export interface DashboardBackfillResult {
  /** Records put on the queue by this step. */
  enqueued: number;
  /** True when the stored projector version is current, so there is nothing left to enqueue. */
  complete: boolean;
}
export interface DashboardBatchResult {
  /** Queue items taken for this batch. A value below the requested limit means the queue is drained. */
  claimed: number;
  /** Index rows inserted or replaced. */
  written: number;
}
/**
 * Storage behind the audit dashboard projector. The store owns the projection function and its version, so the
 * business layer never sees rows or SQL.
 */
export interface DashboardIndexStore {
  /**
   * Version check. When the stored projector version is older than the current one, scans one page of up to `limit` audit
   * records from the newest to the oldest, enqueues those that have no current index row and advances the stored cursor and
   * covered_from in the same transaction; the stored version becomes current after the last page. Restarts from the newest
   * record when the stored backfill target is older than the current version. Does nothing when the version is current
   * or the stored target is newer than this code, and pauses while the queue already holds `limit` items.
   */
  backfill(limit: number): Promise<DashboardBackfillResult>;
  /**
   * One transaction: claim up to `limit` queued records, read them, project them and write the index rows whose
   * revision still equals the revision that was read. Throws, with nothing committed, when a projection fails.
   */
  projectBatch(limit: number): Promise<DashboardBatchResult>;
}
