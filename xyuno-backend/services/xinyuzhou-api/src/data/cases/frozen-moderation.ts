import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Database } from "../database.js";
import type { CaseArchiveEvent } from "../../shared/case-archive.js";
import { caseEvidenceDigest } from "../../shared/case-archive.js";
import type { FrozenPolicy, FrozenModerationStore, FrozenJob, FrozenCheck } from "../../business/ports/frozen-moderation.js";
import { reconcileActiveAudit } from "../security-audit/reconciliation.js";
import type { AuditRecord } from "../../business/ports/security-audit.js";

const table = "business_archive.frozen_moderation_jobs";
export async function enqueueFrozenModeration(client:PoolClient, event:CaseArchiveEvent, policy:FrozenPolicy) {
  const id = "frozen-scan:" + caseEvidenceDigest([event.tenant_id,event.case_id,event.attempt_id,caseEvidenceDigest(event.evidence),policy.version]);
  await client.query(`INSERT INTO ${table}(id,case_id,attempt_id,tenant_id,source_version,policy)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[id,event.case_id,event.attempt_id,event.tenant_id,event.version,policy]);
  const scene=event.evidence.source==="generation"?"external_delivery":"public_work";
  const link={direction:"card",case_id:event.case_id,attempt_id:event.attempt_id};
  const evidence={...link, source:"frozen_work_coverage", business_occurred_at:event.submitted_at, status:"unconfirmed", mode:policy.mode,
    policy_version:policy.version, scene, channel:scene==="public_work"?"publication":"delivery",
    ...(event.evidence.snapshot ? {role_card_version:caseEvidenceDigest(event.evidence.snapshot)} : {})};
  await client.query(`INSERT INTO business_archive.security_audit_records
    (id,detection_request_id,service_code,request_time,labels,raw,tenant_id,account_id,link_evidence)
    VALUES($1,$1,'frozen_work_unchecked',$2,'[]',$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,
    ["frozen-expected:"+id,event.recorded_at,evidence,event.tenant_id,event.account_id,link]);
}

export class PgFrozenModeration implements FrozenModerationStore {
  constructor(private readonly db:Database,private readonly observedRetry?:()=>void) {}
  async take() {
    const job = (await this.db.query<FrozenJob & { retried:boolean }>(`WITH eligible AS (
      SELECT id,state,claim_token FROM ${table} WHERE state='pending' OR
      (state IN ('claimed','recorded') AND lease_until<=clock_timestamp())
      ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ), taken AS (
      UPDATE ${table} j SET state=CASE WHEN j.state='recorded' THEN 'recorded' ELSE 'claimed' END,
        lease_until=clock_timestamp()+interval '120 seconds',claim_token=$1
      FROM eligible WHERE j.id=eligible.id RETURNING j.*,eligible.state='claimed' AS stale,eligible.claim_token IS NOT NULL AS retried
    )
    SELECT j.id,j.case_id,j.attempt_id,j.tenant_id,j.policy,j.claim_token,j.stale,j.retried,j.results,j.checked_at::text,j.audio_tasks,
      j.source_version::text,f.submitted_at::text,f.evidence,f.account_id,
      (f.status='pending' OR j.policy->>'mode'='observe' AND f.status IN ('approved','rejected')) AND NOT EXISTS (
        SELECT 1 FROM business_archive.case_files newer WHERE newer.domain='review'
        AND newer.case_id=f.case_id AND newer.source_version>f.source_version
      ) AS active
    FROM taken j JOIN business_archive.case_files f ON f.domain='review'
      AND f.case_id=j.case_id AND f.attempt_id=j.attempt_id AND f.tenant_id=j.tenant_id`,[randomUUID()])).rows[0];
    if (job?.retried) this.observedRetry?.();
    return job;
  }
  async record(job:FrozenJob, checks:FrozenCheck[]) {
    return (await this.db.query<{checked_at:string}>(`UPDATE ${table} SET
      state='recorded',checked_at=clock_timestamp(),results=$3
      WHERE id=$1 AND claim_token=$2 AND state='claimed' AND lease_until>clock_timestamp()
      RETURNING checked_at::text`,[job.id,job.claim_token,JSON.stringify(checks)])).rows[0]?.checked_at;
  }
  async saveAudioTask(job:FrozenJob,item:string,taskId:string) {
    await this.db.query(`UPDATE ${table} SET audio_tasks=audio_tasks || jsonb_build_object($3::text,$4::text)
      WHERE id=$1 AND claim_token=$2 AND state='claimed'`,[job.id,job.claim_token,item,taskId]);
  }
  async defer(job:FrozenJob,checks:FrozenCheck[]) {
    await this.db.query(`UPDATE ${table} SET results=$3,claim_token=NULL,lease_until=clock_timestamp()+interval '10 seconds'
      WHERE id=$1 AND claim_token=$2 AND state='recorded'`,[job.id,job.claim_token,JSON.stringify(checks)]);
  }
  async finalizeChecks(job:FrozenJob,checks:FrozenCheck[]) {
    return Boolean((await this.db.query(`UPDATE ${table} SET results=$3
      WHERE id=$1 AND claim_token=$2 AND state='recorded'`,[job.id,job.claim_token,JSON.stringify(checks)])).rowCount);
  }
  async finish(job:FrozenJob, event:CaseArchiveEvent|null, checks:FrozenCheck[]) {
    await this.db.transaction(async client=>{
      const changed=await client.query(`UPDATE ${table} SET state=$3,claim_token=NULL,lease_until=NULL
        WHERE id=$1 AND claim_token=$2 AND state IN ('claimed','recorded')`,
      [job.id,job.claim_token,event?"completed":"cancelled"]);
      if (!changed.rowCount || !event) return;
      let firstCheckId:string|undefined;
      for (const check of checks) {
        const id = "frozen-check:" + caseEvidenceDigest([job.id,check.item]);
        firstCheckId??=id;
        const result = check.result;
        const link = { direction:"card", case_id:job.case_id, attempt_id:job.attempt_id };
        const metadata = {
          ...link, source:"frozen_work_moderation", business_occurred_at:job.submitted_at, content_source:"frozen_review",
          scene:job.evidence.source==="generation"?"external_delivery":"public_work",
          channel:job.evidence.source==="generation"?"delivery":"publication",
          ...(job.evidence.snapshot ? {role_card_version:caseEvidenceDigest(job.evidence.snapshot)} : {}),
          policy_version:job.policy.version, mode:job.policy.mode, item:check.item,
          modality:check.modality, routing_level:check.assessment?.level ?? null,
          risk_categories:check.assessment?.categories ?? [], failure_reason:check.reason,
          status:check.assessment?.level ? "detected" : "unconfirmed",
          provider:result?.provider, provider_region:result?.region, provider_request_id:result?.request_id,
          content_sha256:caseEvidenceDigest(job.evidence),
        };
        const row:AuditRecord={
          id,detection_request_id:result?.request_id ?? id,service_code:check.service_code ?? "frozen_work_unchecked",
          bailian_request_id:null, data_id:caseEvidenceDigest([job.id,check.item]),request_time:event.recorded_at,
          risk_level:check.assessment?.level ?? null, labels:JSON.stringify(result?.labels ?? []),raw:metadata,
          account_id:job.account_id,tenant_id:job.tenant_id,link_evidence:link,provider_account_id:result?.provider_account_id ?? null,
          suggestion:result?.suggestion ?? "unconfirmed",content:null,scan_result:null,card_id:null,conversation_id:null,
        };
        const reconcile=await reconcileActiveAudit(client,row);
        await client.query(`INSERT INTO business_archive.security_audit_records
          (id,detection_request_id,service_code,data_id,request_time,risk_level,labels,raw,account_id,tenant_id,link_evidence,provider_account_id,suggestion)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(id) DO NOTHING`,[
          row.id,row.detection_request_id,row.service_code,row.data_id,row.request_time,row.risk_level,row.labels,row.raw,
          row.account_id,row.tenant_id,row.link_evidence,row.provider_account_id,row.suggestion,
        ]);
        await reconcile?.();
      }
      if(firstCheckId) await client.query(`UPDATE business_archive.security_audit_records
        SET reconciled_to=$1 WHERE id=$2`,[firstCheckId,"frozen-expected:"+job.id]);
    });
  }
}
