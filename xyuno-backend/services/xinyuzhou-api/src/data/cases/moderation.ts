import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { caseEvidenceDigest, type CaseArchiveEvent } from "../../shared/case-archive.js";
import type { CaseModeration } from "../../business/ports/case-archive.js";

// Aliases are fixed at the repository call sites. Use the normalized envelope,
// never route on values inside a legacy evidence payload.
export const caseModerationRows = `FROM business_archive.received_events mr
    WHERE mr.domain='review' AND mr.ai_evidence ? 'routing'`;

export const ordinaryCase = (row: "o" | "case_files") =>
  `NOT EXISTS (SELECT 1 ${caseModerationRows} AND mr.domain=${row}.domain
    AND mr.case_id=${row}.case_id AND mr.attempt_id=${row}.attempt_id
    AND mr.ai_evidence#>>'{routing,level}'='R4')`;

export const orderReviewRoute = `(SELECT CASE
    WHEN bool_or(mr.ai_evidence#>>'{routing,review}'='priority') THEN 'priority'
    WHEN bool_or(mr.ai_evidence#>>'{routing,review}'='focused') THEN 'focused'
    WHEN bool_or(mr.ai_evidence#>>'{routing,coverage}'='complete') THEN 'standard'
    WHEN count(*)>0 THEN 'await_detection'
    END
    ${caseModerationRows} AND mr.domain=o.domain AND mr.case_id=o.case_id AND mr.attempt_id=o.attempt_id)`;

export async function saveRestrictedCase(
  client: PoolClient,
  event: CaseArchiveEvent,
  moderation: CaseModeration,
) {
  const id = "review-routing:" + caseEvidenceDigest([event.tenant_id, event.case_id, event.attempt_id]);
  const link = { direction: "card", case_id: event.case_id, attempt_id: event.attempt_id };
  const metadata = {
    ...link, source: "case_moderation_routing", content_source: "frozen_review",
    content_sha256: moderation.frozen_digest, policy_version: moderation.policy_version,
    routing_level: "R4", review_route: "restricted", coverage: moderation.route.coverage,
  };
  await client.query(`
    INSERT INTO business_archive.security_audit_records
      (id,detection_request_id,service_code,data_id,request_time,risk_level,labels,raw,account_id,tenant_id,link_evidence)
    VALUES ($1,$1,'case_moderation_routing',$2,$3,'R4',$4,$5,$6,$7,$8)
    ON CONFLICT (id) DO NOTHING`,
    [id,event.event_id,event.recorded_at,JSON.stringify(moderation.route.categories),metadata,event.account_id,event.tenant_id,link]);
  await client.query(`
    INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction)
    VALUES ($1,$2,$3,$4,'card') ON CONFLICT(tenant_id,audit_record_id,account_id,direction) DO NOTHING`,
    [randomUUID(),id,event.tenant_id,event.account_id]);
}
