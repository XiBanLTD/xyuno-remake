import type { Database } from '../database.js';
import type { AuditLink } from '../../business/ports/security-audit.js';
import type { LateAuditLinkCandidate,LateAuditLinkStore } from '../../business/ports/late-audit-links.js';

export class PgLateAuditLinks implements LateAuditLinkStore {
  constructor(private readonly db:Database) {}

  async claim(supplierAccounts:string[]) {
    return (await this.db.query<LateAuditLinkCandidate>(`WITH due AS (
      SELECT q.record_id FROM business_archive.late_audit_links q
      WHERE q.retry_at<=now() AND q.supplier_account_id=ANY($1::text[])
      ORDER BY q.retry_at,q.record_id LIMIT 100 FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE business_archive.late_audit_links q SET retry_at=now()+interval '5 minutes'
      FROM due WHERE q.record_id=due.record_id RETURNING q.record_id
    ) SELECT r.id,r.bailian_request_id,r.detection_request_id,r.provider_account_id,r.service_code
      FROM claimed JOIN business_archive.security_audit_records r ON r.id=claimed.record_id`,[supplierAccounts])).rows;
  }

  async apply(record:LateAuditLinkCandidate,link:AuditLink) {
    await this.db.query(`UPDATE business_archive.security_audit_records r SET
      account_id=$6,tenant_id=$7,card_id=$8,conversation_id=$9,link_evidence=$10
      WHERE r.id=$1 AND r.bailian_request_id=$2 AND r.detection_request_id=$3
        AND r.provider_account_id=$4 AND r.service_code=$5
        AND (r.card_id IS NULL OR r.card_id=$8)
        AND (r.conversation_id IS NULL OR r.conversation_id=$9)
        AND r.link_evidence IS NULL
        AND business_archive.can_retry_audit_link(r)`,[record.id,record.bailian_request_id,
          record.detection_request_id,record.provider_account_id,record.service_code,
          link.account_id,link.tenant_id,link.card_id,link.conversation_id,link.evidence]);
  }
}
