import type {AuditDashboardFilter,AuditRecord} from '../../business/ports/security-audit.js';
export function dashboardWorkDetection(r:AuditRecord){return r.raw.source==='frozen_work_moderation';}
export function dashboardSource(r:AuditRecord){return dashboardWorkDetection(r)||r.service_code==='card_publication_review'?'card':r.raw.source==='realtime_guardrail'?'realtime':'cloud';}
export function dashboardMatches(r:AuditRecord,f:AuditDashboardFilter){return (!f.tenant_id||r.tenant_id===f.tenant_id)&&(!f.audit_source||f.audit_source==='all'||dashboardSource(r)===f.audit_source)&&(['model_id','model_version','policy_ref','policy_version'] as const).every(k=>!f[k]||String(r.raw[k]??'')===f[k]);}
export function dashboardRisk(r:AuditRecord){return (r.raw.source==='realtime_guardrail'||dashboardWorkDetection(r))?['R1','R2','R3','R4'].includes(r.risk_level??''):['high','medium','low'].includes(r.risk_level??'');}

export function dashboardStage(r:AuditRecord){return r.raw.source==='realtime_guardrail'&&(r.raw.direction==='input'||r.raw.direction==='output')?r.raw.direction:null;}

// Structured labels contribute explicit label values only, never serialized JSON.
// This supplies overall labels without certifying any detection dimension.
export function dashboardLabels(r:AuditRecord,evidenceLabels:string[]){
 const labels=new Set<string>();
 const add=(value:unknown)=>{
  if(typeof value!=='string')return;
  const label=value.trim();
  if(label&&!/[\[\]{}"]/.test(label)&&!['nonlabel','none','normal'].includes(label.toLowerCase()))labels.add(label);
 };
 for(const label of evidenceLabels)add(label);
 if(!dashboardRisk(r)||!r.labels)return [...labels];
 const serialized=r.labels.trim();
 if(serialized.startsWith('[')||serialized.startsWith('{')){
  try {
   const parsed:unknown=JSON.parse(serialized);
   const values=Array.isArray(parsed)?parsed:[parsed];
   for(const value of values){
    if(typeof value==='string'){add(value);continue;}
    if(value&&typeof value==='object'&&!Array.isArray(value)){
     const entry=value as Record<string,unknown>;
     const level=entry.riskLevel??entry.RiskLevel??entry.level??entry.Level;
     if(['high','medium','low','R1','R2','R3','R4','S1','S2','S3','S4'].includes(String(level)))add(entry.label??entry.Label);
    }
   }
  }catch{/* Malformed structured data is not a display label. */}
 }else{
  for(const label of serialized.split(','))add(label);
 }
 return [...labels];
}

// Exact detector-label aliases only. Never classify source content or unknown labels.
export {dashboardRiskCategories} from '../../shared/security-audit-categories.js';
import {dashboardRiskCategories} from '../../shared/security-audit-categories.js';
export function dashboardCategories(labels:string[]){
 const categories=new Set<string>();
 for(const label of labels){
  const category=dashboardRiskCategories.find(item=>item.labels.includes(label.trim().toLowerCase()));
  categories.add(category?.id??'other');
 }
 return [...categories];
}

export function dashboardTechnicalState(row:AuditRecord):'confirmed'|'failed'|'unknown'{
 if(row.raw.source!=='realtime_guardrail'&&!dashboardWorkDetection(row))return 'unknown';
 if(row.raw.status==='not_checked'||row.raw.failure_reason==='policy_off')return 'unknown';
 if(typeof row.raw.failure_reason==='string'&&row.raw.failure_reason.trim())return 'failed';
 return row.raw.status==='detected'?'confirmed':'unknown';
}
