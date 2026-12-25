import {readUserRiskProfile,realtimeRiskEligibility,realtimeRiskUnit} from './user-risk-profile.js';
import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {AuditScope,AuditPeriod,AuditUserFilter,AuditUserStats,AuditUsers,AuditUserDetail,AuditRecord,AuditUserActivity,AuditMetricComparison,AuditSummaryComparison,AuditSummaryPoint,AuditUserExport,AuditRecentRecord} from '../../business/ports/security-audit.js';
import {auditResultEvidence,auditRequestStage,auditInputServices,auditOutputServices} from '../../shared/security-audit-results.js';
import {publication,cloud,risk,sourceStats,linked,input,output,visibility,scopeQuery,stats,identity,top,buildActivity,buildSummaryActivity,comparisonWindows,type StatsRow,type ActivityDay,type ActivityService,type SummaryDay,type SummaryWindow,type AuditSettingsRange} from './users-sql.js';
import {readAuditUsersPreAggregated,readAuditUserExportPreAggregated,preAggregatedPeriod} from './users-rollup.js';
// The fragments and the pure post-processing live in users-sql.ts, which the pre-aggregated read (users-rollup.ts) shares; the importers of this file keep their names.
export {publication,cloud,risk,sourceStats,linked,input,output,visibility,scopeQuery,stats,identity,top,type StatsRow};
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
 const daily=(await client.query<ActivityDay>(`SELECT to_char(r.request_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') date,count(*)::integer total,count(*) FILTER(WHERE ${cloud})::integer cloud_count,count(*) FILTER(WHERE ${risk})::integer risk_count,count(DISTINCT (r.tenant_id,r.account_id)) FILTER(WHERE ${linked})::integer active_users FROM business_archive.security_audit_records r ${where} GROUP BY 1`,args)).rows;
 const range=(await client.query<{start_at:string;watermark:string|null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
 const services=(await client.query<ActivityService>(`SELECT r.service_code,count(*)::integer total,count(*) FILTER(WHERE ${risk})::integer risk_count FROM business_archive.security_audit_records r ${where} GROUP BY r.service_code`,args)).rows;
 return buildActivity(daily,services,range,period,allImported);
}
async function summaryActivity(client:PoolClient,where:string,args:unknown[],period:AuditPeriod):Promise<{summary_trend:AuditSummaryPoint[];summary_comparison:AuditSummaryComparison}>{
 const columns=`count(*)::integer record_count,count(*) FILTER(WHERE ${linked})::integer linked_count,count(*) FILTER(WHERE NOT(${linked}))::integer unlinked_count,count(DISTINCT (r.tenant_id,r.account_id)) FILTER(WHERE ${linked})::integer participant_count`;
 const daily=(await client.query<SummaryDay>(`SELECT to_char(r.request_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') date,${columns} FROM business_archive.security_audit_records r ${where} GROUP BY 1`,args)).rows;
 const range=(await client.query<{start_at:string;watermark:string|null}>('SELECT start_at::text,watermark::text FROM business_archive.security_audit_settings WHERE singleton')).rows[0];
 const {end,currentStart,previousStart}=comparisonWindows(period);
 const windows=(await client.query<SummaryWindow>(`SELECT CASE WHEN r.request_time>=$5::timestamptz THEN 'current' ELSE 'previous' END AS period_key,${columns} FROM business_archive.security_audit_records r ${where} AND r.request_time>=$6::timestamptz AND r.request_time<$7::timestamptz GROUP BY 1`,[new Date(previousStart).toISOString(),new Date(end).toISOString(),...args.slice(2),new Date(currentStart).toISOString(),new Date(previousStart).toISOString(),new Date(end).toISOString()])).rows;
 return buildSummaryActivity(daily,windows,range,period);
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
/**
 * The read paths of the user list and its export (PG9 design, 3.4 and 3.8): over the pre-aggregation of the user audit (users-rollup.ts), the direct
 * read of the audit table (the legacy functions above) as the reference and the fallback. `forceLegacy` is AUDIT_USERS_FORCE_LEGACY; a period that is
 * not whole Beijing days (only tests and benchmarks pass one) is read directly as well.
 */
export function readAuditUsers(db:Database,scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,statementTimeoutMs?:number,forceLegacy=false):Promise<AuditUsers>{
 return forceLegacy||!preAggregatedPeriod(period)?legacyReadAuditUsers(db,scope,period,filter,statementTimeoutMs):readAuditUsersPreAggregated(db,scope,period,filter,statementTimeoutMs);
}
export function readAuditUserExport(db:Database,scope:AuditScope,period:AuditPeriod,filter:AuditUserFilter,limit:number,statementTimeoutMs?:number,forceLegacy=false):Promise<{items:AuditUserExport[];total:number}>{
 return forceLegacy||!preAggregatedPeriod(period)?legacyReadAuditUserExport(db,scope,period,filter,limit,statementTimeoutMs):readAuditUserExportPreAggregated(db,scope,period,filter,limit,statementTimeoutMs);
}
