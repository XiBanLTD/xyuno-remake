import type { Database } from '../database.js';
import type { AuditRetentionBatch, AuditRetentionCursor, RetentionStore } from '../../business/ports/security-audit-retention.js';
// A record is held back while a pending risk review, or a review with an unclosed alert, points at it.
const openReview = (alias: string) => `EXISTS (SELECT 1 FROM business_archive.risk_reviews v
  WHERE v.audit_record_id = ${alias}.id AND (v.state = 'pending' OR EXISTS (
    SELECT 1 FROM business_archive.moderation_alerts a WHERE a.risk_review_id = v.id AND a.status <> 'closed')))`;
// Expired, not held back, and every record reconciled to it is also expired and not held back,
// because those referencers are deleted in the same statement as the target.
const eligible = `r.request_time < $1
  AND ($2::timestamptz IS NULL OR (r.request_time, r.id) > ($2::timestamptz, $3::text))
  AND NOT ${openReview('r')}
  AND NOT EXISTS (SELECT 1 FROM business_archive.security_audit_records x
    WHERE x.reconciled_to = r.id AND (x.request_time >= $1 OR ${openReview('x')}))`;
export class PgRetentionStore implements RetentionStore {
  constructor(private readonly db: Database) {}
  async deleteModerationRequests(cutoff: Date, limit: number) {
    const result = await this.db.query(`DELETE FROM business_archive.moderation_requests WHERE id IN (
      SELECT id FROM business_archive.moderation_requests WHERE created_at < $1 ORDER BY created_at LIMIT $2)`, [cutoff, limit]);
    return result.rowCount ?? 0;
  }
  async deleteBindings(cutoff: Date, limit: number) {
    const result = await this.db.query(`DELETE FROM business_archive.moderation_request_bindings
      WHERE (tenant_id, account_id, request_id) IN (
        SELECT tenant_id, account_id, request_id FROM business_archive.moderation_request_bindings
        WHERE created_at < $1 ORDER BY created_at LIMIT $2)`, [cutoff, limit]);
    return result.rowCount ?? 0;
  }
  /**
   * Only DELETE runs under xyuno.retention = 'on': the hourly rollup trigger is skipped for the whole transaction,
   * so an UPDATE of an audit record here would re-project its metric facts without the matching rollup adjustment.
   * The delete lists the ids first (batch plus its referencers, found through the partial index on reconciled_to)
   * because `id IN (...) OR reconciled_to IN (...)` forces a sequential scan of the whole table on every batch.
   */
  async deleteAuditBatch(cutoff: Date, limit: number, after: AuditRetentionCursor | null): Promise<AuditRetentionBatch> {
    return this.db.transaction(async client => {
      await client.query("SET LOCAL xyuno.retention = 'on'");
      const { rows: [row] } = await client.query<{ selected: number; records: number; linked: number }>(`WITH batch AS (
          SELECT r.id FROM business_archive.security_audit_records r
          WHERE ${eligible}
          ORDER BY r.request_time, r.id LIMIT $4
        ), deleted AS (
          DELETE FROM business_archive.security_audit_records
          WHERE id IN (SELECT id FROM batch UNION ALL SELECT x.id FROM business_archive.security_audit_records x
            WHERE x.reconciled_to IN (SELECT id FROM batch))
          RETURNING id
        )
        SELECT (SELECT count(*) FROM batch)::int AS selected,
          (count(*) FILTER (WHERE d.id IN (SELECT id FROM batch)))::int AS records,
          (count(*) FILTER (WHERE d.id NOT IN (SELECT id FROM batch)))::int AS linked
        FROM deleted d`, [cutoff, after?.request_time ?? null, after?.id ?? null, limit]);
      return row;
    });
  }
  async firstAuditCandidate(cutoff: Date, after: AuditRetentionCursor | null) {
    const { rows } = await this.db.query<AuditRetentionCursor>(`SELECT r.request_time::text AS request_time, r.id
      FROM business_archive.security_audit_records r WHERE ${eligible}
      ORDER BY r.request_time, r.id LIMIT 1`, [cutoff, after?.request_time ?? null, after?.id ?? null]);
    return rows[0] ?? null;
  }
}
