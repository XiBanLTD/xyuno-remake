import type {PoolClient} from 'pg';
import type {AuditRiskProfile} from '../../business/ports/security-audit.js';

export const realtimeRiskEligibility=` r.raw->>'source'='realtime_guardrail'
 AND r.risk_level IN ('R1','R2','R3','R4')
 AND (r.raw->>'related_account_id' IS NULL OR r.raw->>'related_account_id'=r.account_id)
 AND r.raw->'provenance'->>'kind' IS DISTINCT FROM 'synthetic'
 AND ((r.raw->>'direction'='input' AND r.raw->>'input_attribution'='current_user' AND r.raw->>'content_source'='current_user')
   OR (r.raw->>'direction'='output' AND r.raw->>'input_attribution'='model_output' AND r.raw->>'content_source'='model_output'))
 AND r.link_evidence->>'direction'=r.raw->>'direction'`;

export const realtimeRiskUnit=`jsonb_build_array(r.raw->>'direction',CASE
 WHEN r.conversation_id IS NOT NULL AND r.link_evidence->>'message_id' IS NOT NULL
 THEN jsonb_build_array('message',r.conversation_id,r.link_evidence->>'message_id')
 WHEN r.raw->>'request_id' IS NOT NULL THEN jsonb_build_array('request',r.raw->>'request_id')
 ELSE jsonb_build_array('record',r.id) END)`;

// Reuse date, identity and visibility predicates inside the caller snapshot.
export async function readUserRiskProfile(client:PoolClient,where:string,args:unknown[]):Promise<AuditRiskProfile>{
 return (await client.query<AuditRiskProfile>(`
 WITH eligible AS (SELECT r.id,r.tenant_id,r.account_id,r.request_time,r.raw->>'direction' direction,r.raw->>'input_attribution' input_attribution,
 ${realtimeRiskUnit} AS unit FROM business_archive.security_audit_records r ${where} AND ${realtimeRiskEligibility}),
 reviews AS (SELECT DISTINCT ON(a.unit) v.id,v.audit_record_id,v.direction,v.state,a.input_attribution,
 (v.state='confirmed' AND v.direction='input' AND a.input_attribution='current_user') counts_as_user_violation,
 a.request_time,v.decided_at FROM eligible a JOIN business_archive.risk_reviews v
 ON v.audit_record_id=a.id AND v.tenant_id=a.tenant_id AND v.account_id=a.account_id AND v.direction=a.direction
 ORDER BY a.unit,v.decided_at DESC NULLS LAST,a.request_time DESC,v.id DESC),
 counts AS (SELECT count(DISTINCT audit_record_id) FILTER(WHERE state='pending')::integer pending,
 count(DISTINCT audit_record_id) FILTER(WHERE state='dismissed')::integer dismissed,
 count(DISTINCT audit_record_id) FILTER(WHERE counts_as_user_violation)::integer confirmed_user_violations,
 count(DISTINCT audit_record_id) FILTER(WHERE state='confirmed' AND direction='output')::integer model_output_confirmed FROM reviews)
 SELECT counts.*,(SELECT count(DISTINCT unit)::integer FROM eligible) ai_hits,
 greatest(0,confirmed_user_violations-1) repeat_confirmations,
 COALESCE((SELECT jsonb_agg(to_jsonb(recent) ORDER BY request_time DESC,audit_record_id DESC,id DESC) FROM (SELECT * FROM reviews ORDER BY request_time DESC,audit_record_id DESC,id DESC LIMIT 10) recent),'[]'::jsonb) recent_reviews,
 (SELECT to_jsonb(latest) FROM (SELECT * FROM reviews WHERE counts_as_user_violation ORDER BY request_time DESC,audit_record_id DESC,id DESC LIMIT 1) latest) latest_user_violation
 FROM counts`,args)).rows[0];
}
