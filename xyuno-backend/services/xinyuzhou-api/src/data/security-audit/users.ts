import {readUserRiskProfile,realtimeRiskEligibility,realtimeRiskUnit} from './user-risk-profile.js';
import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {AuditScope,AuditPeriod,AuditUserFilter,AuditUserStats,AuditUsers,AuditUserDetail,AuditRecord,AuditUserActivity,AuditMetricComparison,AuditSummaryComparison,AuditSummaryPoint,AuditUserExport,AuditRecentRecord} from '../../business/ports/security-audit.js';
import {auditResultEvidence,auditRequestStage,auditInputServices,auditOutputServices} from '../../shared/security-audit-results.js';
export const publication="r.service_code = 'card_publication_review'";
export const cloud=`NOT(${publication})`;
export const risk=`${cloud} AND r.risk_level IN ('high','medium','low')`;
export const sourceStats=`count(*) FILTER(WHERE ${cloud})::integer cloud_record_count,
 count(*) FILTER(WHERE ${publication})::integer publication_review_count,
 count(*) FILTER(WHERE ${publication} AND r.raw->>'status'='rejected')::integer publication_rejected_count`;
export const linked='r.account_id IS NOT NULL AND r.tenant_id IS NOT NULL';
export const input=`r.service_code IN (${auditInputServices.map(code=>`'${code}'`).join(',')})`;
export const output=`r.service_code IN (${auditOutputServices.map(code=>`'${code}'`).join(',')})`;
export function scopeQuery(scope:AuditScope,period:AuditPeriod){
 return {args:[period.start_at,period.end_at,scope.superadmin,scope.tenant_id??null] as unknown[],where:`WHERE r.reconciled_to IS NULL AND coalesce(r.raw->>'source','') NOT IN ('case_moderation_routing','frozen_work_coverage') AND r.raw->>'excluded_test_data' IS DISTINCT FROM 'true' AND r.request_time >= $1::timestamptz AND r.request_time < $2::timestamptz AND ($3 OR (r.tenant_id=$4 AND ${linked}))${scope.superadmin||scope.include_risk_profile?"":" AND r.risk_level IS DISTINCT FROM 'R4'"}`};
}
export const stats=`r.account_id,r.tenant_id,${sourceStats},count(*)::integer record_count,count(*) FILTER(WHERE ${risk})::integer risk_count,
 count(DISTINCT (r.request_time AT TIME ZONE 'Asia/Shanghai')::date)::integer active_days,max(r.request_time)::text last_detected_at,
 count(*) FILTER(WHERE ${input})::integer input_count,count(*) FILTER(WHERE ${output})::integer output_count,
 count(*) FILTER(WHERE ${cloud} AND NOT(${input}) AND NOT(${output}))::integer unknown_count`;
export type StatsRow=Omit<AuditUserStats,'risk_rate'|'top_labels'>;
export const identity=(tenant:string,account:string)=>JSON.stringify([tenant,account]);
export const top=(labels:Map<string,number>)=>[...labels].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label)).slice(0,5);
export async function labelsFor(client:PoolClient,where:string,args:unknown[]){
 const grouped=new Map<string,Map<string,number>>();let cursor:string|null=null,id='';
 for(;;){
  const records:Pick<AuditRecord,'id'|'request_time'|'labels'|'scan_result'|'raw'|'risk_level'|'tenant_id'|'account_id'>[]=(await client.query(`SELECT r.id,r.request_time::text,r.labels,r.scan_result,r.raw,r.risk_level,r.tenant_id,r.account_id FROM business_archive.security_audit_records r ${where} AND (${risk}) AND ($${args.length+1}::timestamptz IS NULL OR (r.request_time,r.id)>($${args.length+1}::timestamptz,$${args.length+2}::text)) ORDER BY r.request_time,r.id LIMIT 1000`,[...args,cursor,id])).rows;
  for(const record of records){const key=identity(record.tenant_id!,record.account_id!),labels=grouped.get(key)??new Map<string,number>();for(const label of auditResultEvidence(record).labels)labels.set(label,(labels.get(label)??0)+1);grouped.set(key,labels);}
  if(records.length<1000)break;cursor=records.at(-1)!.request_time;id=records.at(-1)!.id;
 }
 return grouped;
}
async function activity(client:PoolClient,where:string,args:unknown[],period:AuditPeriod,allImported=false):Promise<AuditUserActivity>{
 const daily=(await client.query<{date:string;total:number;risk_count:number;cloud_count:number;active_users:number}>(`SELECT to_char(r.request_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') date,count(*)::integer total,count(*) FILTER(WHERE ${cloud})::integer cloud_count,count(*) FILTER(WHERE ${risk})::integer risk_count,count(DISTINCT (r.tenant_id,r.account_id)) FILTER(WHERE ${linked})::integer active_users FROM business_archive.security_audit_records r ${where} GROUP BY 1`,args)).rows;
 const hasCloud=daily.some(row=>row.cloud_count>0);
 const days=new Map(daily.map(row=>[row.date,row]));
 const range=(await client.query<{start_at:string;watermark:string|null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
 const start=Date.parse(range.start_at),end=range.watermark?Date.parse(range.watermark):NaN;
 const trend=Array.from({length:period.days},(_,index)=>{const stamp=Date.parse(period.start_at)+index*86400000,date=new Date(stamp+8*3600000).toISOString().slice(0,10),day=days.get(date),complete=start<=stamp&&end>=stamp+86400000,observed=!!day||complete;return {date,total:day?.total??0,risk_count:allImported&&hasCloud?day?.risk_count??0:day?.cloud_count?day.risk_count:null,active_users:day?.active_users??0,observed:true,complete};});
 const services=(await client.query<{service_code:string;total:number;risk_count:number}>(`SELECT r.service_code,count(*)::integer total,count(*) FILTER(WHERE ${risk})::integer risk_count FROM business_archive.security_audit_records r ${where} GROUP BY r.service_code`,args)).rows;
 const stages=[{id:'input',name:'输入检测',total:0,risk_count:0},{id:'output',name:'输出检测',total:0,risk_count:0},{id:'unknown',name:'其他检测阶段',total:0,risk_count:0},{id:'card',name:'卡片发布审核',total:0,risk_count:0}];
 for(const service of services){const stage=stages.find(item=>item.id===(service.service_code==='card_publication_review'?'card':auditRequestStage(service.service_code)))!;stage.total+=service.total;stage.risk_count+=service.risk_count;}
 return {trend,stages};
}
function compareActivity(current:number|null,previous:number|null):AuditMetricComparison {
 if(current===null||previous===null)return {current,previous,delta:null,ratio:null,state:'unavailable'};
 const delta=current-previous;
 return {current,previous,delta,ratio:previous?delta/previous:null,state:delta===0?'same':previous===0?'new':delta>0?'up':'down'};
}
async function summaryActivity(client:PoolClient,where:string,args:unknown[],period:AuditPeriod):Promise<{summary_trend:AuditSummaryPoint[];summary_comparison:AuditSummaryComparison}>{
 const columns=`count(*)::integer record_count,count(*) FILTER(WHERE ${linked})::integer linked_count,count(*) FILTER(WHERE NOT(${linked}))::integer unlinked_count,count(DISTINCT (r.tenant_id,r.account_id)) FILTER(WHERE ${linked})::integer participant_count`;
 const daily=(await client.query<{date:string;record_count:number;linked_count:number;unlinked_count:number;participant_count:number}>(`SELECT to_char(r.request_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') date,${columns} FROM business_archive.security_audit_records r ${where} GROUP BY 1`,args)).rows;
 const days=new Map(daily.map(row=>[row.date,row]));
 const range=(await client.query<{start_at:string;watermark:string|null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
 const coveredStart=Date.parse(range.start_at),coveredEnd=range.watermark?Date.parse(range.watermark):NaN;
 const summary_trend=Array.from({length:period.days},(_,index)=>{const stamp=Date.parse(period.start_at)+index*86400000,date=new Date(stamp+8*3600000).toISOString().slice(0,10),day=days.get(date),complete=coveredStart<=stamp&&coveredEnd>=stamp+86400000,observed=!!day||complete;return {date,record_count:observed?day?.record_count??0:null,linked_count:observed?day?.linked_count??0:null,unlinked_count:observed?day?.unlinked_count??0:null,participant_count:observed?day?.participant_count??0:null,observed,complete};});
 // Compare seven complete Beijing calendar days before the selected end date.
 const end=Date.parse(period.end_at)-86400000,currentStart=end-7*86400000,previousStart=end-14*86400000;
 const windows=(await client.query<{period_key:string;record_count:number;linked_count:number;unlinked_count:number;participant_count:number}>(`SELECT CASE WHEN r.request_time>=$5::timestamptz THEN 'current' ELSE 'previous' END AS period_key,${columns} FROM business_archive.security_audit_records r ${where} AND r.request_time>=$6::timestamptz AND r.request_time<$7::timestamptz GROUP BY 1`,[new Date(previousStart).toISOString(),new Date(end).toISOString(),...args.slice(2),new Date(currentStart).toISOString(),new Date(previousStart).toISOString(),new Date(end).toISOString()])).rows;
 const current=windows.find(row=>row.period_key==='current'),previous=windows.find(row=>row.period_key==='previous');
 const currentComplete=coveredStart<=currentStart&&coveredEnd>=end,previousComplete=coveredStart<=previousStart&&coveredEnd>=currentStart;
 const metric=(key:'record_count'|'linked_count'|'unlinked_count'|'participant_count')=>compareActivity(currentComplete?current?.[key]??0:null,previousComplete?previous?.[key]??0:null);
 return {summary_trend,summary_comparison:{period:{current_start:new Date(currentStart).toISOString(),current_end:new Date(end).toISOString(),previous_start:new Date(previousStart).toISOString(),previous_end:new Date(currentStart).toISOString(),time_zone:'Asia/Shanghai'},record_count:metric('record_count'),linked_count:metric('linked_count'),unlinked_count:metric('unlinked_count'),participant_count:metric('participant_count')}};
}
export function legacyReadAuditUsers(db:Database,scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,statementTimeoutMs?:number):Promise<AuditUsers>{
 return db.transaction(async client=>{
  const {where,args}=scopeQuery(scope,period);
  const summary=(await client.query<{record_count:number;linked_count:number;unlinked_count:number;participant_count:number;linked_risk_count:number;cloud_record_count:number;publication_review_count:number;publication_rejected_count:number;linked_cloud_record_count:number}>(`SELECT ${sourceStats},count(*) FILTER(WHERE ${linked} AND ${cloud})::integer linked_cloud_record_count,count(*)::integer record_count,count(*) FILTER(WHERE ${linked})::integer linked_count,count(*) FILTER(WHERE NOT(${linked}))::integer unlinked_count,count(DISTINCT (r.tenant_id,r.account_id)) FILTER(WHERE ${linked})::integer participant_count,count(*) FILTER(WHERE ${linked} AND ${risk})::integer linked_risk_count FROM business_archive.security_audit_records r ${where}`,args)).rows[0];
  const grouped=`SELECT ${stats}${scope.include_risk_profile?',count(DISTINCT '+realtimeRiskUnit+') FILTER(WHERE '+realtimeRiskEligibility+')::integer realtime_hit_count':''} FROM business_archive.security_audit_records r ${where} AND ${linked} AND ($5='' OR strpos(lower(r.account_id),lower($5))>0) GROUP BY r.account_id,r.tenant_id HAVING ($6='all' OR ($6='risk' AND count(*) FILTER(WHERE ${risk})>0) OR ($6='realtime' AND count(*) FILTER(WHERE ${realtimeRiskEligibility})>0))`;
  const filtered=[...args,filter.q,filter.risk];
  const total=Number((await client.query(`SELECT count(*)::integer total FROM (${grouped}) accounts`,filtered)).rows[0].total);
  const page=(await client.query<StatsRow>(`${grouped} ORDER BY record_count DESC,risk_count DESC,r.tenant_id,r.account_id LIMIT $7 OFFSET $8`,[...filtered,filter.page_size,(filter.page-1)*filter.page_size])).rows;
  const wanted=JSON.stringify(page.map(row=>({tenant_id:row.tenant_id,account_id:row.account_id})));
  const pageWhere=`${where} AND ${linked} AND EXISTS(SELECT FROM jsonb_to_recordset($5::jsonb) AS wanted(tenant_id text,account_id text) WHERE wanted.tenant_id=r.tenant_id AND wanted.account_id=r.account_id)`;
  const labels=page.length?await labelsFor(client,pageWhere,[...args,wanted]):new Map();
  const items=page.map(row=>({...row,risk_rate:row.cloud_record_count?row.risk_count/row.cloud_record_count:null,top_labels:top(labels.get(identity(row.tenant_id,row.account_id))??new Map())}));
  const unlinked_recent=scope.superadmin?(await client.query<Pick<AuditRecord,'id'|'request_time'|'service_code'|'risk_level'|'detection_request_id'>>(`SELECT r.id,r.request_time::text,r.service_code,r.risk_level,r.detection_request_id FROM business_archive.security_audit_records r ${where} AND NOT(${linked}) ORDER BY r.request_time DESC,r.id LIMIT 8`,args)).rows:[];
  const publication_status=(await client.query<{status:string;count:number}>(`SELECT COALESCE(r.raw->>'status','unknown') status,count(*)::integer count FROM business_archive.security_audit_records r ${where} AND ${publication} GROUP BY 1 ORDER BY 1`,args)).rows;
  const overall=await activity(client,where,args,period,true);
  const cloud_stages=overall.stages.filter(stage=>stage.id!=='card');
  return {overall_trend:overall.trend,cloud_stages,publication_status,unlinked_recent,...await summaryActivity(client,where,args,period),items,total,page:filter.page,page_size:filter.page_size,summary:{...summary,risk_rate:summary.linked_cloud_record_count?summary.linked_risk_count/summary.linked_cloud_record_count:null},...await activity(client,`${where} AND ${linked}`,args,period)};
 },{readOnlySnapshot:true,statementTimeoutMs});
}
export function readAuditUser(db:Database,scope:AuditScope,period:AuditPeriod,accountId:string,tenantId:string,statementTimeoutMs?:number):Promise<AuditUserDetail|undefined>{
 return db.transaction(async client=>{
  const query=scopeQuery(scope,period),where=`${query.where} AND ${linked} AND r.account_id=$5 AND r.tenant_id=$6`,args=[...query.args,accountId,tenantId];
  const row=(await client.query<StatsRow>(`SELECT ${stats} FROM business_archive.security_audit_records r ${where} GROUP BY r.account_id,r.tenant_id`,args)).rows[0];
  if(!row)return;
  const labels=await labelsFor(client,where,args),top_labels=top(labels.get(identity(tenantId,accountId))??new Map());
  const user={...row,risk_rate:row.cloud_record_count?row.risk_count/row.cloud_record_count:null,top_labels};
  const by_risk=(await client.query<{name:string;count:number}>(`SELECT COALESCE(r.risk_level,'unknown') name,count(*)::integer count FROM business_archive.security_audit_records r ${where} AND ${cloud} GROUP BY r.risk_level ORDER BY count DESC,name`,args)).rows;
  const recent_records=(await client.query<AuditRecentRecord>(`SELECT r.id,r.request_time::text,r.service_code,r.risk_level,r.conversation_id,NULL::text AS input_summary FROM business_archive.security_audit_records r ${where}
  AND ($7 OR r.risk_level IS DISTINCT FROM 'R4') ORDER BY r.request_time DESC,r.id LIMIT 8`,[...args,scope.include_risk_profile===true])).rows;
  return {user,top_labels,by_risk,recent_records,...(scope.include_risk_profile?{risk_profile:await readUserRiskProfile(client,where,args)}:{}),...await activity(client,where,args,period)};
 },{readOnlySnapshot:true,statementTimeoutMs});
}

export function legacyReadAuditUserExport(db:Database,scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,limit:number,statementTimeoutMs?:number):Promise<{items:AuditUserExport[];total:number}>{
 return db.transaction(async client=>{
  const {where,args}=scopeQuery(scope,period);
  const grouped=`SELECT ${stats}${scope.include_risk_profile?',count(DISTINCT '+realtimeRiskUnit+') FILTER(WHERE '+realtimeRiskEligibility+')::integer realtime_hit_count':''} FROM business_archive.security_audit_records r ${where} AND ${linked} AND ($5='' OR strpos(lower(r.account_id),lower($5))>0) GROUP BY r.account_id,r.tenant_id HAVING ($6='all' OR ($6='risk' AND count(*) FILTER(WHERE ${risk})>0) OR ($6='realtime' AND count(*) FILTER(WHERE ${realtimeRiskEligibility})>0))`;
  const values=[...args,filter.q,filter.risk];
  const total=Number((await client.query(`SELECT count(*)::integer total FROM (${grouped}) accounts`,values)).rows[0].total);
  if(total>limit)return {items:[],total};
  const rows=(await client.query<StatsRow>(`${grouped} ORDER BY record_count DESC,risk_count DESC,r.tenant_id,r.account_id`,values)).rows;
  return {items:rows.map(row=>({...row,risk_rate:row.cloud_record_count?row.risk_count/row.cloud_record_count:null})),total};
 },{readOnlySnapshot:true,statementTimeoutMs});
}
// The read paths; U5 and U6 of the PG9 audit aggregation design replace these two with the pre-aggregated reads, the legacy functions stay as reference.
export const readAuditUsers=legacyReadAuditUsers;
export const readAuditUserExport=legacyReadAuditUserExport;
