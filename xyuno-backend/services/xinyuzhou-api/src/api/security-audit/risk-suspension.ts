import {legacyAsync} from '../failures.js';
import {BusinessError} from '../errors.js';
import type {AdminRequest} from '../router.js';
import type {RiskReviews} from '../../business/security-audit/risk-reviews.js';
import type {SecurityAudit} from '../../business/security-audit/service.js';
import {forwardRiskSuspension,type AdminPeer} from '../review-http.js';

/** Validate Business-owned evidence before signing a Client-owned manual command. */
export async function riskSuspension(input:AdminRequest,reviews:Pick<RiskReviews,'detail'>,audit:Pick<SecurityAudit,'detail'>,peer:AdminPeer|undefined,secret:string|undefined,localAudit:boolean){
 return legacyAsync(async()=>{
 const invalid=()=>new BusinessError(403,'risk_source_invalid','风险来源与账号处置不匹配。');
 const body=input.body as Record<string,unknown>|null;
 const match=/^\/admin\/v1\/product\/accounts\/([^/]+)\/?$/.exec(input.path);
 if(localAudit||input.actor.role!=='superadmin'||input.method!=='PATCH'||!match||body?.status!=='suspended'||body?.expected_status!=='active')throw invalid();
 const source=body!.risk_source as Record<string,unknown>;
 if(!source||typeof source!=='object'||Array.isArray(source)||Object.keys(source).length!==3||!['risk_review_id','audit_record_id','tenant_id'].every(k=>typeof source[k]==='string'&&(source[k] as string).length>0&&(source[k] as string).length<=200&&!(source[k] as string).includes('\0')))throw invalid();
 let account:string;try{account=decodeURIComponent(match[1]);}catch{throw invalid();}
 const review=await reviews.detail(input.actor,source.risk_review_id as string);
 if(review.id!==source.risk_review_id||review.account_id!==account||review.tenant_id!==source.tenant_id||review.audit_record_id!==source.audit_record_id||review.direction!=='input'||review.state!=='confirmed'||!review.counts_as_user_violation||review.evidence?.input_attribution!=='current_user')throw invalid();
 const record=await audit.detail(input.actor,source.audit_record_id as string);
 if(record.id!==source.audit_record_id||record.account_id!==account||record.tenant_id!==source.tenant_id||record.raw.source!=='realtime_guardrail'||!['R1','R2','R3','R4'].includes(record.risk_level??'')||record.raw.input_attribution!=='current_user'||record.raw.content_source!=='current_user'||record.raw.direction!=='input'||record.link_evidence?.direction!=='input'||record.raw.excluded_test_data===true||record.raw.excluded_test_data==='true'||(record.raw.related_account_id!=null&&record.raw.related_account_id!==account)||(record.raw.provenance&&typeof record.raw.provenance==='object'&&(record.raw.provenance as Record<string,unknown>).kind==='synthetic'))throw invalid();
 return forwardRiskSuspension(peer,secret,input);
 });
}
