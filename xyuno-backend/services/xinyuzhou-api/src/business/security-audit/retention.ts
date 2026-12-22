import type { AuditRetentionCursor, RetentionStore } from '../ports/security-audit-retention.js';
export interface RetentionOptions {
  auditDays: number;
  moderationRequestDays: number;
  /** Rows per batch, at most 5000. */
  batchSize?: number;
  /** Pause between batches, at least 200 ms in production. */
  pauseMs?: number;
  /** Stop starting new batches after this long; the rest waits for the next run. */
  maxRunMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: Record<string, unknown>) => void;
}
export interface RetentionDeleted {
  moderation_requests: number;
  bindings: number;
  audit_records: number;
  linked_children: number;
}
const day = 24 * 60 * 60 * 1000;
/**
 * Hourly cleanup of expired moderation de-duplication rows and audit records.
 * The audit cursor lives in memory: after a failed batch the next run starts after that batch's earliest record,
 * so one bad record cannot block the run forever. The cursor is dropped once a run reaches the end of the
 * eligible records, and on restart, so a skipped record is tried again then.
 */
export class RetentionJob {
  private readonly batchSize: number;
  private readonly pauseMs: number;
  private readonly maxRunMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (event: Record<string, unknown>) => void;
  private cursor: AuditRetentionCursor | null = null;
  constructor(private readonly store: RetentionStore, private readonly options: RetentionOptions) {
    this.batchSize = options.batchSize ?? 5000;
    this.pauseMs = options.pauseMs ?? 200;
    this.maxRunMs = options.maxRunMs ?? 10 * 60 * 1000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.log = options.log ?? (event => console.log(JSON.stringify(event)));
    if (!Number.isInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 5000)
      throw new Error('Retention batch size must be an integer from 1 to 5000');
    for (const days of [options.auditDays, options.moderationRequestDays])
      if (!Number.isInteger(days) || days < 1) throw new Error('Retention days must be a positive integer');
  }
  async run(): Promise<RetentionDeleted> {
    const started = this.now();
    const cutoff = (days: number) => new Date(started - days * day);
    const deleted: RetentionDeleted = { moderation_requests: 0, bindings: 0, audit_records: 0, linked_children: 0 };
    let batches = 0;
    // True when another batch may start: pauses between batches and honors the run time limit.
    const next = async () => {
      if (this.now() - started >= this.maxRunMs) return false;
      if (batches) {
        await this.sleep(this.pauseMs);
        if (this.now() - started >= this.maxRunMs) return false;
      }
      batches++;
      return true;
    };
    try {
      const requestCutoff = cutoff(this.options.moderationRequestDays);
      for (let more = true; more && await next();) {
        const count = await this.store.deleteModerationRequests(requestCutoff, this.batchSize);
        deleted.moderation_requests += count;
        more = count === this.batchSize;
      }
      for (let more = true; more && await next();) {
        const count = await this.store.deleteBindings(requestCutoff, this.batchSize);
        deleted.bindings += count;
        more = count === this.batchSize;
      }
      const auditCutoff = cutoff(this.options.auditDays);
      while (await next()) {
        let batch;
        try {
          batch = await this.store.deleteAuditBatch(auditCutoff, this.batchSize, this.cursor);
        } catch (error) {
          const first = await this.store.firstAuditCandidate(auditCutoff, this.cursor);
          this.log({ event: 'audit_retention_batch_failed', first_id: first?.id ?? null,
            error: (error as { code?: unknown }).code ?? (error as Error).name });
          if (first) this.cursor = first;
          break;
        }
        deleted.audit_records += batch.records;
        deleted.linked_children += batch.linked;
        if (batch.selected < this.batchSize) { this.cursor = null; break; }
      }
    } finally {
      this.log({ event: 'audit_retention', deleted, duration_ms: this.now() - started });
    }
    return deleted;
  }
}
