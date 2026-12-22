/** Position in the `(request_time, id)` order of audit records; `request_time` keeps the database's microsecond text. */
export interface AuditRetentionCursor {
  request_time: string;
  id: string;
}
export interface AuditRetentionBatch {
  /** Rows picked by the batch query; a value below the limit means no more eligible rows. */
  selected: number;
  /** Expired audit records deleted. */
  records: number;
  /** Other records deleted in the same statement because they `reconciled_to` a deleted record. */
  linked: number;
}
export interface RetentionStore {
  /** Deletes up to `limit` moderation requests created before `cutoff`; returns the deleted count. */
  deleteModerationRequests(cutoff: Date, limit: number): Promise<number>;
  /** Deletes up to `limit` moderation request bindings created before `cutoff`; returns the deleted count. */
  deleteBindings(cutoff: Date, limit: number): Promise<number>;
  /** One transaction: deletes up to `limit` expired, unreferenced audit records after `after`. A failure rolls the batch back. */
  deleteAuditBatch(cutoff: Date, limit: number, after: AuditRetentionCursor | null): Promise<AuditRetentionBatch>;
  /** First record the next batch would select, used to name and skip a failed batch. */
  firstAuditCandidate(cutoff: Date, after: AuditRetentionCursor | null): Promise<AuditRetentionCursor | null>;
}
