import { FrozenModeration, frozenScene, type FrozenDetector } from "../business/cases/frozen-moderation.js";
import type { FrozenMedia, FrozenPolicyReader, FrozenScene } from "../business/ports/frozen-moderation.js";
import type { CaseArchiveEvent } from "../shared/case-archive.js";
import type { Database } from "../data/database.js";
import { PgGuardrailPolicies } from "../data/security-audit/policies.js";
import { PgFrozenModeration } from "../data/cases/frozen-moderation.js";
import type { AliyunActiveGuard } from "../infrastructure/security-audit/aliyun-active.js";
import type { EnrichCases } from "../business/ports/case-archive.js";

export function frozenModerationRuntime(db: Database, enrich:EnrichCases, receive:(event:CaseArchiveEvent)=>Promise<void>,
  injected?:{ detector:FrozenDetector; policy:FrozenPolicyReader }, provider?: AliyunActiveGuard, observedRetry?:()=>void) {
  const ref = process.env.GUARDRAIL_WORK_POLICY_REF;
  if (!injected && (!ref || !provider)) return;
  const policies = new PgGuardrailPolicies(db);
  const key = (tenant_id:string,scene:FrozenScene) => ({
    tenant_id, scene, channel:scene==="public_work" ? "publication" as const : "delivery" as const,
    policy_ref:ref!,
  });
  const policy:FrozenPolicyReader = injected?.policy ?? (async(tenant,scene)=>{
    const rows=await policies.current(key(tenant,scene));
    const selected=rows?.find(row=>row.direction==="output");
    if (!selected || selected.mode==="off") return;
    return {
      version:ref+":"+selected.revision, mode:selected.mode, timeout_ms:selected.timeout_ms,
      requests_per_minute:selected.requests_per_minute,
    };
  });
  const reserve = async (job:Parameters<FrozenDetector["check"]>[1])=>{
    const identity = key(job.tenant_id,frozenScene(job.evidence));
    const active = await policy(job.tenant_id,identity.scene);
    return active?.version===job.policy.version && active.mode===job.policy.mode && policies.reserve(
      {...identity,direction:"output"},active.requests_per_minute,
    );
  };
  const unavailable={suggestion:"unconfirmed",request_id:null,labels:[],risk_level:null,failure_reason:"policy_changed_or_rate_limited"};
  const detector:FrozenDetector = injected?.detector ?? {
    async check(input,job) { return await reserve(job) ? provider!.check({...input, lane: "async_work"}) : unavailable; },
    async submitAudio(input,job) { return await reserve(job) ? provider!.submitAudio(input) : {taskId:null,result:unavailable}; },
    audioResult(input) { return provider!.audioResult(input); },
  };
  const worker = new FrozenModeration(new PgFrozenModeration(db,observedRetry),policy,detector,async(job,ids)=>{
    const [row] = await enrich({id:"system:frozen-review",role:"admin",tenant_id:job.tenant_id},"review",[job.case_id],true,job.account_id);
    const permitted:Record<string,FrozenMedia> = {};
    if (row?.id!==job.case_id) return permitted;
    for (const id of ids) {
      const asset = row.review_assets?.[id] as Partial<FrozenMedia> | undefined;
      if (typeof asset?.url==="string" && typeof asset.bytes==="number" && typeof asset.mime==="string")
        permitted[id] = {url:asset.url,bytes:asset.bytes,mime:asset.mime};
    }
    return permitted;
  },receive);
  return {policy,worker};
}
