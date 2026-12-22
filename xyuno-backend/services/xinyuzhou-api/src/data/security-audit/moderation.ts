import { reconcileActiveAudit } from "./reconciliation.js";
import { randomUUID } from "node:crypto";
import type { Database } from "../database.js";
import type { AuditRecord } from "../../business/ports/security-audit.js";
import type { ModerationStore } from "../../business/ports/moderation.js";
export class PgModerationStore implements ModerationStore {
  constructor(private db: Database) {}
  async bindRequest(tenant: string, account: string, request: string, binding: string) {
    const inserted = await this.db.query(
      "INSERT INTO business_archive.moderation_request_bindings(tenant_id,account_id,request_id,binding) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING binding",
      [tenant, account, request, binding],
    );
    if (inserted.rowCount) return true;
    const row = (await this.db.query<{binding: string}>(
      "SELECT binding FROM business_archive.moderation_request_bindings WHERE tenant_id=$1 AND account_id=$2 AND request_id=$3",
      [tenant, account, request],
    )).rows[0];
    return row.binding === binding;
  }
  /** A new row, or an unfinished row older than `staleAfterSeconds`, is claimed atomically as fresh; the stale row's `created_at` restarts. */
  async claim(id: string, digest: string, staleAfterSeconds: number) {
    const claimed = await this.db.query<{reclaimed: boolean}>(
      `INSERT INTO business_archive.moderation_requests AS m(id,content_digest) VALUES($1,$2)
       ON CONFLICT(id) DO UPDATE SET created_at=clock_timestamp()
       WHERE m.completed_at IS NULL AND m.created_at < clock_timestamp() - make_interval(secs => $3::double precision)
       RETURNING (xmax <> 0) AS reclaimed`,
      [id, digest, staleAfterSeconds],
    );
    if (claimed.rowCount) return { fresh: true, reclaimed: claimed.rows[0].reclaimed, allowed: false, digest, completed: false };
    const row = (
      await this.db.query<{
        content_digest: string;
        allowed: boolean;
        completed_at: string | null;
        assessment: { suggestion: string | null; risk_level: string | null; labels: string[] } | null;
      }>(
        `SELECT m.content_digest,m.allowed,m.completed_at,
                CASE WHEN a.id IS NOT NULL AND NOT (a.raw ? 'routing_version')
                     THEN jsonb_build_object('suggestion',a.suggestion,'risk_level',a.risk_level,'labels',a.labels::jsonb)
                END AS assessment
         FROM business_archive.moderation_requests m
         LEFT JOIN business_archive.security_audit_records a ON a.id='guardrail:' || m.id
         WHERE m.id=$1`,
        [id],
      )
    ).rows[0];
    return {
      fresh: false, allowed: row.allowed, digest: row.content_digest, completed: row.completed_at !== null,
      ...(row.assessment && { previousAssessment: row.assessment }),
    };
  }
  async recordBlock(correlation: string, occurredAt: string) {
    await this.db.query(`INSERT INTO business_archive.moderation_gate_observations(correlation,observed_at)
      SELECT $1,$2 WHERE EXISTS(SELECT 1 FROM business_archive.security_audit_records
        WHERE raw->>'moderation_correlation'=$1 AND raw->>'routing_action' IN ('block','isolate','safe_response')
          AND raw->>'allowed'='false') ON CONFLICT(correlation) DO NOTHING`,[correlation,occurredAt]);
  }
  async save(r: AuditRecord) {
    await this.db.transaction(async (c) => {
      const correlation = r.raw.moderation_correlation;
      if (typeof correlation === "string")
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["moderation:" + correlation]);
      const reconcile = await reconcileActiveAudit(c, r);
      await c.query(
        `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,data_id,request_time,risk_level,labels,suggestion,raw,account_id,tenant_id,link_evidence,provider_account_id,conversation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(id) DO NOTHING`,
        [
          r.id,
          r.detection_request_id,
          r.service_code,
          r.data_id,
          r.request_time,
          r.risk_level,
          r.labels,
          r.suggestion,
          r.raw,
          r.account_id,
          r.tenant_id,
          r.link_evidence,
          r.provider_account_id,
          r.conversation_id,
        ],
      );
      await reconcile?.();
      if (typeof correlation === "string")
        await c.query(`UPDATE business_archive.security_audit_records SET reconciled_to=(
          SELECT id FROM business_archive.security_audit_records
          WHERE raw ? 'moderation_correlation' AND raw->>'moderation_correlation'=$1 AND id LIKE 'guardrail:%'
          ORDER BY request_time,id LIMIT 1
        ) WHERE id='guardrail-unavailable:' || $1`, [correlation]);
      if (!r.id.startsWith("guardrail:")) return;
      const direction = r.link_evidence?.direction;
      const relatedAccount =
        r.account_id ??
        (typeof r.raw.related_account_id === "string"
          ? r.raw.related_account_id
          : null);
      if (
        r.risk_level === "R4" &&
        r.tenant_id &&
        relatedAccount &&
        (direction === "input" || direction === "output")
      )
        await c.query(
          `INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,audit_record_id,account_id,direction) DO NOTHING`,
          [randomUUID(), r.id, r.tenant_id, relatedAccount, direction],
        );
      await c.query(
        "UPDATE business_archive.moderation_requests SET allowed=$2,completed_at=now() WHERE id=$1",
        [r.id.replace(/^guardrail:/, ""), r.raw.allowed === true],
      );
    });
  }
}
