import type {Database} from '../database.js';
import type {DashboardBackfillResult, DashboardBatchResult, DashboardIndexStore} from '../../business/ports/dashboard-index.js';
import type {DashboardBackfillPage, DashboardIndexPages} from '../../business/ports/dashboard-maintenance.js';
import {PROJECTOR_VERSION, projectAuditRecord, type DashboardIndexRow, type DashboardIndexSource} from './dashboard-index.js';
const sourceColumns = `id,detection_request_id,service_code,bailian_request_id,data_id,provider_account_id,request_time::text,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id,card_id,conversation_id,link_evidence,dashboard_revision::text,reconciled_to`;
const indexColumns = [
  'record_id', 'revision', 'projector_version', 'request_time', 'tenant_id', 'account_id',
  'visible', 'r4', 'risk_level', 'source', 'manual', 'work', 'status_detected', 'stage', 'modality',
  'model_id', 'model_version', 'policy_ref', 'policy_version',
  'match_model_id', 'match_model_version', 'match_policy_ref', 'match_policy_version',
  'service_code', 'risk', 'technical', 'dims_present', 'dims_risk', 'labels', 'categories', 'dim_labels', 'dim_categories',
  'invalid_scan_result', 'linked', 'card_context', 'conversation', 'with_content',
] as const satisfies readonly (keyof DashboardIndexRow)[];
const updateSet = indexColumns.filter(column => column !== 'record_id').map(column => `${column}=EXCLUDED.${column}`).join(',');
/**
 * Writes the rows only when the audit record still has the revision the projection was computed from (requirement 1.5).
 * An existing row is replaced only by a newer (revision, projector_version).
 */
const upsertSql = `INSERT INTO business_archive.security_audit_dashboard_index AS i(${indexColumns.join(',')})
  SELECT ${indexColumns.map(column => 'c.' + column).join(',')}
  FROM jsonb_populate_recordset(NULL::business_archive.security_audit_dashboard_index,$1::jsonb) c
  JOIN business_archive.security_audit_records r ON r.id=c.record_id AND r.dashboard_revision=c.revision
  ON CONFLICT(record_id) DO UPDATE SET ${updateSet}
  WHERE (i.revision,i.projector_version)<(EXCLUDED.revision,EXCLUDED.projector_version)
  RETURNING i.record_id`;
export class PgDashboardIndexStore implements DashboardIndexStore, DashboardIndexPages {
  constructor(private readonly db: Database) {}
  /**
   * Scans the audit records newest to oldest, one page of `limit` records per call, and publishes the scanned range as covered_from.
   * Cursor and covered_from move in the transaction that queues the page, so covered_from is never visible before its records are queued.
   * A cursor (t, x) means every record with request_time > t is scanned, and those at t only up to id x.
   */
  async backfill(limit: number): Promise<DashboardBackfillResult> {
    const {enqueued, complete} = await this.backfillPage(limit);
    return {enqueued, complete};
  }
  /** The same step as backfill(), which also reports how many audit records the page scanned (the offline backfill's progress). */
  async backfillPage(limit: number): Promise<DashboardBackfillPage> {
    const current = (await this.db.query<{projector_version: number}>(
      'SELECT projector_version FROM business_archive.security_audit_dashboard_state WHERE singleton')).rows[0];
    if (current.projector_version >= PROJECTOR_VERSION) return {enqueued: 0, complete: true, scanned: 0};
    return this.db.transaction(async client => {
      const state = (await client.query<{projector_version: number; backfill_target: number; cursor_time: string | null; cursor_id: string | null}>(
        `SELECT projector_version,backfill_target,backfill_cursor_time::text cursor_time,backfill_cursor_id cursor_id
         FROM business_archive.security_audit_dashboard_state WHERE singleton FOR UPDATE`)).rows[0];
      if (state.projector_version >= PROJECTOR_VERSION) return {enqueued: 0, complete: true, scanned: 0};
      // The code is older than the backfill that is in progress (rollback): leave the state alone.
      if (state.backfill_target > PROJECTOR_VERSION) return {enqueued: 0, complete: false, scanned: 0};
      if (state.backfill_target < PROJECTOR_VERSION) {
        await client.query(
          `UPDATE business_archive.security_audit_dashboard_state
           SET backfill_target=$1,backfill_cursor_time=NULL,backfill_cursor_id=NULL,covered_from=NULL WHERE singleton`, [PROJECTOR_VERSION]);
        state.cursor_time = null;
        state.cursor_id = null;
      }
      // The queue is drained at most 2,000 per second; do not let a backfill pile up millions of items behind it.
      const depth = Number((await client.query<{count: string}>(
        'SELECT count(*) FROM (SELECT 1 FROM business_archive.security_audit_dashboard_queue LIMIT $1) q', [limit])).rows[0].count);
      if (depth >= limit) return {enqueued: 0, complete: false, scanned: 0};
      // Pages by (request_time DESC, id), the order of security_audit_records_time, so every step reads at most `limit` records.
      // Records inserted or changed behind the cursor are queued by the trigger, with the current revision, so they need no backfill.
      // The cursor time travels as text: a Date would cut the microseconds and move the page boundary.
      // The condition "after the cursor (t, x)" is request_time<t OR (request_time=t AND id>x). Written as one OR it is not an index range
      // (the scan starts at the newest entry and filters up to the cursor, so a page costs the depth of the cursor); as two branches, each
      // is a range of security_audit_records_time that starts at the cursor. The ties at t (id>x) come first in the page order, the older
      // records follow; each branch is cut at `limit`, so the page is the first `limit` rows of the two. A NULL cursor takes every record.
      const page = (await client.query<{scanned: number; last_time: string | null; last_id: string | null; enqueued: number}>(
        `WITH page AS (
           SELECT id,request_time,dashboard_revision FROM (
             (SELECT id,request_time,dashboard_revision FROM business_archive.security_audit_records
              WHERE request_time=$1::timestamptz AND id>$2::text ORDER BY id LIMIT $3)
             UNION ALL
             (SELECT id,request_time,dashboard_revision FROM business_archive.security_audit_records
              WHERE $1::timestamptz IS NULL OR request_time<$1::timestamptz ORDER BY request_time DESC,id LIMIT $3)
           ) p ORDER BY request_time DESC,id LIMIT $3
         ), queued AS (
           INSERT INTO business_archive.security_audit_dashboard_queue(record_id)
           SELECT p.id FROM page p LEFT JOIN business_archive.security_audit_dashboard_index i ON i.record_id=p.id
           WHERE i.record_id IS NULL OR i.projector_version<$4 OR i.revision<>p.dashboard_revision
           ORDER BY p.id ON CONFLICT DO NOTHING RETURNING 1
         ), tail AS (SELECT request_time::text t,id FROM page ORDER BY request_time,id DESC LIMIT 1)
         SELECT (SELECT count(*) FROM page)::int scanned,(SELECT t FROM tail) last_time,(SELECT id FROM tail) last_id,
                (SELECT count(*) FROM queued)::int enqueued`,
        [state.cursor_time, state.cursor_id, limit, PROJECTOR_VERSION])).rows[0];
      const complete = page.scanned < limit;
      await client.query(
        complete
          ? `UPDATE business_archive.security_audit_dashboard_state
             SET projector_version=$1,backfill_cursor_time=NULL,backfill_cursor_id=NULL,covered_from=NULL WHERE singleton`
          : `UPDATE business_archive.security_audit_dashboard_state
             SET backfill_cursor_time=$1::timestamptz,backfill_cursor_id=$2,covered_from=$1::timestamptz WHERE singleton`,
        complete ? [PROJECTOR_VERSION] : [page.last_time, page.last_id]);
      return {enqueued: page.enqueued, complete, scanned: page.scanned};
    });
  }
  async projectBatch(limit: number): Promise<DashboardBatchResult> {
    return this.db.transaction(async client => {
      const claimed = (await client.query<{record_id: string}>(
        `SELECT record_id FROM business_archive.security_audit_dashboard_queue
         ORDER BY enqueued_at,record_id LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit])).rows.map(row => row.record_id);
      if (!claimed.length) return {claimed: 0, written: 0};
      // FOR SHARE SKIP LOCKED: a record being updated by an open transaction is left queued for the next trigger,
      // and a later update waits until this transaction ends, so its trigger queues the new revision after our dequeue.
      const sources = (await client.query<DashboardIndexSource>(
        `SELECT ${sourceColumns} FROM business_archive.security_audit_records WHERE id=ANY($1::text[]) FOR SHARE SKIP LOCKED`, [claimed])).rows;
      const read = new Set(sources.map(row => row.id));
      const existing = (await client.query<{id: string}>(
        'SELECT id FROM business_archive.security_audit_records WHERE id=ANY($1::text[])', [claimed])).rows;
      const locked = new Set(existing.map(row => row.id).filter(id => !read.has(id)));
      // A projection error propagates: the whole batch rolls back and every item stays queued.
      const rows = sources.map(projectAuditRecord);
      const written = rows.length ? (await client.query(upsertSql, [JSON.stringify(rows)])).rowCount ?? 0 : 0;
      // Dequeue only what no longer has an index gap: the record is gone, or its index row is current for the record's present revision.
      // Locked records stay queued. Queue membership of every record without a current index row is what the dashboard reads rely on
      // (queryUnprojected), so an item the revision join of the write dropped must not be deleted with the rest.
      await client.query(
        `DELETE FROM business_archive.security_audit_dashboard_queue q
         WHERE q.record_id=ANY($1::text[]) AND NOT EXISTS (
           SELECT 1 FROM business_archive.security_audit_records r
           WHERE r.id=q.record_id AND NOT EXISTS (
             SELECT 1 FROM business_archive.security_audit_dashboard_index i
             WHERE i.record_id=r.id AND i.revision=r.dashboard_revision AND i.projector_version>=$2))`,
        [claimed.filter(id => !locked.has(id)), PROJECTOR_VERSION]);
      return {claimed: claimed.length, written};
    });
  }
}
