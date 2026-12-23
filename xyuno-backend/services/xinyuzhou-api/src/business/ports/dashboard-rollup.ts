export type DashboardRollupResult =
  /** One Rollup_Hour was recomputed; `hour` is its UTC start as ISO text. */
  | {outcome: 'built'; hour: string}
  /** The best candidate got queued records between selection and the build; its change log stays and nothing was written. */
  | {outcome: 'skipped'; hour: string}
  /** No hour needs a rebuild now. */
  | {outcome: 'none'};
/**
 * Storage behind the dashboard Rollup_Builder (design C21). The store owns the SQL and the versions; the business layer only decides
 * how many hours to rebuild per trigger.
 */
export interface DashboardRollupStore {
  /**
   * Recomputes the newest hour that needs it, in one transaction: a hour in the change log or built with other versions, ended at least
   * two minutes before `now`, without queued records, and (while a projector backfill is running) entirely later than covered_from.
   * Hours another builder holds are passed over. Deletes only the change-log rows read before the recomputation.
   */
  buildNext(now: Date): Promise<DashboardRollupResult>;
}
