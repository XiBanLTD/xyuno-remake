import type { AuditPeriod } from "./security-audit.js";
export type AlertStatus = "open"|"claimed"|"closed";
export type ModerationAlert = {
  id:string; tenant_id:string; kind:"r4_exposure"|"guardrail_bypass"|"guardrail_unavailable";
  level:"R3"|"R4"; status:AlertStatus; revision:number; count:number;
  first_at:string; last_at:string; claimed_by:string|null; closed_at:string|null; risk_review_id:string|null;
};
export type ReviewQualityRow = {
  queue:"standard"|"focused"|"priority"|"restricted"; pending:number; reviewed:number;
  confirmed:number; overturned:number; appeal_reversals:number; oldest_pending_seconds:number|null;
  review_p95_seconds:number|null; comparisons:number; agreed:number; approved:number; rejected:number;
};
export interface ModerationOperationsStore {
  alert(id:string,tenant:string|null):Promise<ModerationAlert|undefined>;
  alerts(tenant:string|null,status:AlertStatus|null,limit:number,offset:number):Promise<ModerationAlert[]>;
  changeAlert(id:string,tenant:string|null,revision:number,actor:string,action:"claim"|"close",reason:string|null):Promise<ModerationAlert|undefined>;
  quality(tenant:string|null,period:AuditPeriod):Promise<ReviewQualityRow[]>;
  samples(tenant:string|null,period:AuditPeriod):Promise<{sampled:number;found:number}>;
  spotcheck(tenant:string|null,actor:string,caseId:string,attemptId:string,conclusion:"cleared"|"confirmed"):Promise<boolean>;
}
