import { randomUUID } from "node:crypto";
import type { Database } from "../database.js";
import type { AuditRecord } from "../../business/ports/security-audit.js";
import type { ModerationStore } from "../../business/moderation/service.js";
export class PgModerationStore implements ModerationStore {
  constructor(private db: Database) {}
  async claim(id: string, digest: string) {
    const inserted = await this.db.query(
      "INSERT INTO business_archive.moderation_requests(id,content_digest) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id",
      [id, digest],
    );
    if (inserted.rowCount) return { fresh: true, allowed: false, digest };
    const row = (
      await this.db.query<{ content_digest: string; allowed: boolean }>(
        "SELECT content_digest,allowed FROM business_archive.moderation_requests WHERE id=$1",
        [id],
      )
    ).rows[0];
    return { fresh: false, allowed: row.allowed, digest: row.content_digest };
  }
  async save(r: AuditRecord) {
    await this.db.transaction(async (c) => {
      await c.query(
        `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,data_id,request_time,risk_level,labels,suggestion,raw,account_id,tenant_id,link_evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO NOTHING`,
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
        ],
      );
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
